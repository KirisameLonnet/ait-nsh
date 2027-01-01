//! Streaming dictation engine with 128-chunk backpressure window, replay on reconnect/retry,
//! and strict per-session ID isolation.

use std::cell::RefCell;
use std::pin::pin;
use std::rc::Rc;
use std::time::Duration;

use ait_wire::id;
use ait_wire::types::dictation::{
    self, DictationCancel, DictationChunk, DictationEvent, DictationFinish, DictationStart,
    DictationUpdate, MAX_DICTATION_BYTES, MAX_UNACKNOWLEDGED_CHUNKS,
};
use ait_wire::types::voice::{AudioData, CAPTURE_FORMAT};
use nsh_core::prelude::{AnimatedRef, Callback, Spawned, Stop, spawn, timer};

use crate::backend::{AudioBackend, CaptureHandle};
use crate::dsp::{
    CAPTURE_CHUNK_SAMPLES, CAPTURE_SAMPLE_RATE, LevelSmoother, StreamingResampler, f32_to_pcm16_le,
};
use crate::error::VoicePcmError;
use crate::transport::{
    BridgeVoiceTransport, DICTATION_EVENT_METHODS, Either, LocalSignal, LocalSignalFuture,
    TransportEvent, VoiceTransport, now_epoch_ms, select2,
};
use crate::{DictationPhase, DictationView};

/// Audio pump interval for dictation capture and level updates.
const DICTATION_PUMP_INTERVAL: Duration = Duration::from_millis(15);

/// Minimum delta before writing a new level to an [`AnimatedRef`].
const LEVEL_EPSILON: f32 = 0.005;

struct ListenerEntry<T> {
    id: u64,
    callback: Callback<T>,
}

/// Core streaming dictation state machine, isolated per instance and testable headlessly.
pub(crate) struct DictationEngine {
    server_id: String,
    dictation_id: String,
    view: DictationView,
    listeners: Vec<ListenerEntry<DictationView>>,
    next_listener_id: u64,
    input_level_ref: Option<AnimatedRef>,
    input_smoother: LevelSmoother,
    last_input_sent: f32,
    capture: Option<Box<dyn CaptureHandle>>,
    resampler: Option<StreamingResampler>,
    drain_buf: Vec<f32>,
    pcm_buf: Vec<f32>,
    segments: Vec<Vec<u8>>,
    total_recorded_bytes: usize,
    stream_started: bool,
    finish_requested: bool,
    finish_sent: bool,
    next_send_seq: u32,
    acked_seq: i64,
    result_signal: Option<LocalSignal<Result<String, VoicePcmError>>>,
}

impl DictationEngine {
    /// Creates a new dictation engine in [`DictationPhase::Starting`] with a unique `dictation_id`.
    pub(crate) fn new(server_id: String, started_at_ms: f64) -> Self {
        Self::with_id(server_id, id::new_id(), started_at_ms)
    }

    /// Creates a dictation engine with an explicit initial `dictation_id` (useful for tests).
    pub(crate) fn with_id(server_id: String, dictation_id: String, started_at_ms: f64) -> Self {
        Self {
            server_id,
            dictation_id,
            view: DictationView {
                phase: DictationPhase::Starting,
                started_at_ms,
                text: String::new(),
                failure: None,
            },
            listeners: Vec::new(),
            next_listener_id: 1,
            input_level_ref: None,
            input_smoother: LevelSmoother::default(),
            last_input_sent: -1.0,
            capture: None,
            resampler: None,
            drain_buf: Vec::with_capacity(4096),
            pcm_buf: Vec::with_capacity(CAPTURE_CHUNK_SAMPLES * 2),
            segments: Vec::new(),
            total_recorded_bytes: 0,
            stream_started: false,
            finish_requested: false,
            finish_sent: false,
            next_send_seq: 0,
            acked_seq: -1,
            result_signal: None,
        }
    }

    /// Current TSX-facing [`DictationView`].
    pub(crate) fn view(&self) -> DictationView {
        self.view.clone()
    }

    /// Current active `dictation_id` isolating this session on the wire.
    #[cfg(test)]
    pub(crate) fn dictation_id(&self) -> &str {
        &self.dictation_id
    }

    /// Server identifier associated with this dictation.
    pub(crate) fn server_id(&self) -> &str {
        &self.server_id
    }

    /// Number of recorded 100 ms PCM segments held in memory.
    #[cfg(test)]
    pub(crate) fn segment_count(&self) -> usize {
        self.segments.len()
    }

    /// Next sequence number to transmit.
    #[cfg(test)]
    pub(crate) fn next_send_seq(&self) -> u32 {
        self.next_send_seq
    }

    /// Highest contiguous chunk sequence acknowledged by the host (`-1` before first chunk).
    #[cfg(test)]
    pub(crate) fn acked_seq(&self) -> i64 {
        self.acked_seq
    }

    /// Number of chunks currently sent but not yet acknowledged by the host.
    pub(crate) fn in_flight_chunks(&self) -> u32 {
        let diff = i64::from(self.next_send_seq).saturating_sub(self.acked_seq + 1);
        u32::try_from(diff.max(0)).unwrap_or(u32::MAX)
    }

    /// Whether the dictation has finished (`Done`) or been discarded (`Canceled`).
    pub(crate) fn is_closed(&self) -> bool {
        matches!(
            self.view.phase,
            DictationPhase::Done | DictationPhase::Canceled
        )
    }

    /// Whether the background loop should stop polling (done, canceled, or failed awaiting retry).
    pub(crate) fn is_idle(&self) -> bool {
        matches!(
            self.view.phase,
            DictationPhase::Done | DictationPhase::Canceled | DictationPhase::Failed
        )
    }

    /// Registers an `on_change` listener and returns its ID.
    pub(crate) fn add_listener(&mut self, callback: Callback<DictationView>) -> u64 {
        let id = self.next_listener_id;
        self.next_listener_id = self.next_listener_id.saturating_add(1);
        self.listeners.push(ListenerEntry { id, callback });
        id
    }

    /// Removes an `on_change` listener by ID.
    pub(crate) fn remove_listener(&mut self, id: u64) {
        self.listeners.retain(|entry| entry.id != id);
    }

    /// Binds an animated level reference for microphone volume metering.
    pub(crate) fn bind_level(&mut self, input: AnimatedRef) {
        input.set(self.input_smoother.current());
        self.last_input_sent = self.input_smoother.current();
        self.input_level_ref = Some(input);
    }

    /// Attaches an opened capture stream and transitions to [`DictationPhase::Recording`].
    pub(crate) fn attach_capture(
        &mut self,
        capture: Box<dyn CaptureHandle>,
    ) -> Result<(), VoicePcmError> {
        let resampler = StreamingResampler::new(capture.format().sample_rate, CAPTURE_SAMPLE_RATE)?;
        self.capture = Some(capture);
        self.resampler = Some(resampler);
        if self.view.phase == DictationPhase::Starting {
            self.set_phase(DictationPhase::Recording);
        }
        Ok(())
    }

    /// Sends `dictation.stream.start` if the stream has not been started yet.
    pub(crate) fn ensure_stream_started(
        &mut self,
        transport: &dyn VoiceTransport,
    ) -> Result<(), VoicePcmError> {
        if self.stream_started || self.is_idle() {
            return Ok(());
        }
        let params = serde_json::to_value(DictationStart {
            dictation_id: self.dictation_id.clone(),
            format: CAPTURE_FORMAT,
        })
        .map_err(|err| {
            VoicePcmError::InvalidAudio(format!("failed to encode DictationStart: {err}"))
        })?;
        transport.event(dictation::START, params)?;
        self.stream_started = true;
        Ok(())
    }

    /// Drains newly captured audio, updates RMS level, buffers 100 ms chunks, and flushes within
    /// the strict 128-chunk unacknowledged window.
    pub(crate) fn pump_capture(
        &mut self,
        transport: &dyn VoiceTransport,
    ) -> Result<usize, VoicePcmError> {
        if self.is_idle() {
            return Ok(0);
        }

        if let Some(err) = self.capture.as_ref().and_then(|c| c.take_error()) {
            self.fail(err.clone());
            return Err(err);
        }

        if self.view.phase == DictationPhase::Recording {
            let mut raw_rms = 0.0_f32;
            if let Some(capture) = self.capture.as_ref() {
                let ring = capture.ring();
                raw_rms = ring.input_rms();
                self.drain_buf.clear();
                let drained = ring.drain_into(&mut self.drain_buf);
                if drained > 0
                    && let Some(resampler) = self.resampler.as_mut()
                {
                    resampler.process(&self.drain_buf, &mut self.pcm_buf)?;
                }
            }
            let smoothed = self.input_smoother.update(raw_rms);
            self.push_input_level(smoothed);
            self.pack_ready_segments(false)?;
        }

        self.ensure_stream_started(transport)?;
        let sent = self.flush_chunks(transport)?;
        self.maybe_send_finish(transport)?;
        Ok(sent)
    }

    /// Flushes buffered chunks up to the strict [`MAX_UNACKNOWLEDGED_CHUNKS`] (128) window.
    ///
    /// Returns the number of chunks sent in this call.
    pub(crate) fn flush_chunks(
        &mut self,
        transport: &dyn VoiceTransport,
    ) -> Result<usize, VoicePcmError> {
        if !self.stream_started || self.is_idle() {
            return Ok(0);
        }

        let mut sent = 0usize;
        while (self.next_send_seq as usize) < self.segments.len()
            && self.in_flight_chunks() < MAX_UNACKNOWLEDGED_CHUNKS
        {
            let seq = self.next_send_seq;
            let bytes = self.segments[seq as usize].clone();
            let audio = AudioData::new(bytes)
                .map_err(|err| VoicePcmError::CapacityExceeded(err.to_string()))?;
            let params = serde_json::to_value(DictationChunk {
                dictation_id: self.dictation_id.clone(),
                seq,
                audio,
                format: CAPTURE_FORMAT,
            })
            .map_err(|err| {
                VoicePcmError::InvalidAudio(format!("failed to encode DictationChunk: {err}"))
            })?;
            match transport.event(dictation::CHUNK, params) {
                Ok(()) => {
                    self.next_send_seq = seq.saturating_add(1);
                    sent += 1;
                }
                Err(VoicePcmError::ConnectionLost(msg)) => {
                    self.handle_transport_closed(VoicePcmError::ConnectionLost(msg));
                    break;
                }
                Err(err) => {
                    self.fail(err.clone());
                    return Err(err);
                }
            }
        }
        Ok(sent)
    }

    /// Stops recording, flushes remaining resampled samples, and enters [`DictationPhase::Finishing`].
    pub(crate) fn begin_finish(
        &mut self,
        transport: Option<&dyn VoiceTransport>,
    ) -> LocalSignalFuture<Result<String, VoicePcmError>> {
        let signal = LocalSignal::new();
        let future = signal.wait();

        match self.view.phase {
            DictationPhase::Done => {
                signal.resolve(Ok(self.view.text.clone()));
                return future;
            }
            DictationPhase::Canceled => {
                signal.resolve(Err(VoicePcmError::Canceled));
                return future;
            }
            DictationPhase::Failed => {
                let err = self.view.failure.as_ref().map_or_else(
                    || VoicePcmError::NotReady("dictation failed".to_owned()),
                    |f| VoicePcmError::HostRejected {
                        code: f.code.clone(),
                        message: f.message.clone(),
                        retryable: f.retryable,
                    },
                );
                signal.resolve(Err(err));
                return future;
            }
            DictationPhase::Starting | DictationPhase::Recording | DictationPhase::Finishing => {}
        }

        // Drain any remaining samples from the capture ring before closing the mic.
        if let Some(mut capture) = self.capture.take() {
            self.drain_buf.clear();
            let drained = capture.ring().drain_into(&mut self.drain_buf);
            if drained > 0
                && let Some(resampler) = self.resampler.as_mut()
            {
                let _ = resampler.process(&self.drain_buf, &mut self.pcm_buf);
            }
            capture.stop();
        }
        if let Some(mut resampler) = self.resampler.take() {
            let _ = resampler.flush(&mut self.pcm_buf);
        }
        self.input_smoother.reset();
        self.push_input_level(0.0);

        if let Err(err) = self.pack_ready_segments(true) {
            self.fail(err.clone());
            signal.resolve(Err(err));
            return future;
        }

        if self.segments.is_empty() {
            self.view.phase = DictationPhase::Done;
            self.view.failure = None;
            self.emit_view();
            signal.resolve(Ok(self.view.text.clone()));
            return future;
        }

        self.finish_requested = true;
        self.result_signal = Some(signal);
        self.set_phase(DictationPhase::Finishing);

        if let Some(transport) = transport
            && let Err(err) = self
                .ensure_stream_started(transport)
                .and_then(|()| self.flush_chunks(transport).map(|_| ()))
                .and_then(|()| self.maybe_send_finish(transport))
        {
            self.fail(err);
        }

        future
    }

    /// Replays retained audio segments after a failure using a brand-new `dictation_id` from seq 0.
    pub(crate) fn begin_retry(
        &mut self,
        new_dictation_id: Option<String>,
        transport: Option<&dyn VoiceTransport>,
    ) -> LocalSignalFuture<Result<String, VoicePcmError>> {
        let signal = LocalSignal::new();
        let future = signal.wait();

        if self.view.phase == DictationPhase::Canceled || self.segments.is_empty() {
            signal.resolve(Err(VoicePcmError::NotReady(
                "no recorded audio available to retry".to_owned(),
            )));
            return future;
        }

        self.dictation_id = new_dictation_id.unwrap_or_else(id::new_id);
        self.stream_started = false;
        self.finish_requested = true;
        self.finish_sent = false;
        self.next_send_seq = 0;
        self.acked_seq = -1;
        self.view.failure = None;
        self.result_signal = Some(signal);
        self.set_phase(DictationPhase::Finishing);

        if let Some(transport) = transport
            && let Err(err) = self
                .ensure_stream_started(transport)
                .and_then(|()| self.flush_chunks(transport).map(|_| ()))
                .and_then(|()| self.maybe_send_finish(transport))
        {
            self.fail(err);
        }

        future
    }

    /// Discards the recording, stops capture, sends best-effort `dictation.stream.cancel`, and
    /// transitions to [`DictationPhase::Canceled`].
    pub(crate) fn cancel(&mut self, transport: Option<&dyn VoiceTransport>) {
        if let Some(mut capture) = self.capture.take() {
            capture.stop();
        }
        self.resampler = None;
        self.drain_buf.clear();
        self.pcm_buf.clear();
        self.input_smoother.reset();
        self.push_input_level(0.0);

        if self.stream_started
            && !self.is_closed()
            && let Some(transport) = transport
            && let Ok(params) = serde_json::to_value(DictationCancel {
                dictation_id: self.dictation_id.clone(),
            })
        {
            let _ = transport.event(dictation::CANCEL, params);
        }

        self.segments.clear();
        self.total_recorded_bytes = 0;
        self.stream_started = false;
        self.finish_requested = false;
        self.finish_sent = false;
        self.next_send_seq = 0;
        self.acked_seq = -1;

        if !self.is_closed() {
            self.view.phase = DictationPhase::Canceled;
            self.view.failure = None;
            self.emit_view();
        }
        if let Some(signal) = self.result_signal.take() {
            signal.resolve(Err(VoicePcmError::Canceled));
        }
    }

    /// Handles an inbound `dictation.stream.*` event, strictly ignoring events for other IDs.
    pub(crate) fn handle_wire_event(
        &mut self,
        method: &str,
        params: nsh_core::JsonValue,
        transport: &dyn VoiceTransport,
    ) -> Result<(), VoicePcmError> {
        if self.is_idle() {
            return Ok(());
        }
        let Some(event) = DictationEvent::decode(method, params)
            .map_err(|err| VoicePcmError::InvalidAudio(format!("invalid {method}: {err}")))?
        else {
            return Ok(());
        };

        // Strict session isolation: never cross-talk with another agent or older dictation stream.
        if event.dictation_id != self.dictation_id {
            return Ok(());
        }

        match event.update {
            DictationUpdate::Acknowledged(ack_seq) => {
                if ack_seq > self.acked_seq {
                    self.acked_seq = ack_seq;
                }
                self.flush_chunks(transport)?;
                self.maybe_send_finish(transport)?;
            }
            DictationUpdate::FinishAccepted(_timeout) => {}
            DictationUpdate::Partial(text) => {
                if self.view.text != text {
                    self.view.text = text;
                    self.emit_view();
                }
            }
            DictationUpdate::Final(text) => {
                self.view.text.clone_from(&text);
                self.view.phase = DictationPhase::Done;
                self.view.failure = None;
                self.emit_view();
                if let Some(signal) = self.result_signal.take() {
                    signal.resolve(Ok(text));
                }
            }
            DictationUpdate::Failed {
                error,
                retryable,
                reason_code,
                ..
            } => {
                let err = VoicePcmError::HostRejected {
                    code: reason_code.unwrap_or_else(|| "dictation_failed".to_owned()),
                    message: error,
                    retryable,
                };
                self.fail(err);
            }
        }
        Ok(())
    }

    /// Handles connection loss: rotates to a new `dictation_id` and resets replay cursors so
    /// segments are replayed from seq 0 once the connection resumes (Blueprint 7.4).
    pub(crate) fn handle_transport_closed(&mut self, error: VoicePcmError) {
        if self.is_idle() {
            return;
        }
        self.dictation_id = id::new_id();
        self.stream_started = false;
        self.finish_sent = false;
        self.next_send_seq = 0;
        self.acked_seq = -1;

        if self.finish_requested {
            self.fail(VoicePcmError::ConnectionLost(error.to_string()));
        }
    }

    /// Marks the dictation as [`DictationPhase::Failed`], retaining segments for `retry()`.
    pub(crate) fn fail(&mut self, error: VoicePcmError) {
        if let Some(mut capture) = self.capture.take() {
            capture.stop();
        }
        self.resampler = None;
        self.input_smoother.reset();
        self.push_input_level(0.0);

        self.view.phase = DictationPhase::Failed;
        self.view.failure = Some(error.to_failure());
        self.emit_view();
        if let Some(signal) = self.result_signal.take() {
            signal.resolve(Err(error));
        }
    }

    /// Current smoothed microphone RMS level.
    pub(crate) fn input_level(&self) -> f32 {
        self.input_smoother.current()
    }

    fn pack_ready_segments(&mut self, include_partial: bool) -> Result<(), VoicePcmError> {
        while self.pcm_buf.len() >= CAPTURE_CHUNK_SAMPLES {
            let samples: Vec<f32> = self.pcm_buf.drain(..CAPTURE_CHUNK_SAMPLES).collect();
            self.push_segment(&samples)?;
        }
        if include_partial && !self.pcm_buf.is_empty() {
            let tail = std::mem::take(&mut self.pcm_buf);
            self.push_segment(&tail)?;
        }
        Ok(())
    }

    fn push_segment(&mut self, samples: &[f32]) -> Result<(), VoicePcmError> {
        let bytes = f32_to_pcm16_le(samples);
        if self.total_recorded_bytes.saturating_add(bytes.len()) > MAX_DICTATION_BYTES {
            return Err(VoicePcmError::CapacityExceeded(format!(
                "dictation recording exceeded {MAX_DICTATION_BYTES} bytes"
            )));
        }
        self.total_recorded_bytes = self.total_recorded_bytes.saturating_add(bytes.len());
        self.segments.push(bytes);
        Ok(())
    }

    fn maybe_send_finish(&mut self, transport: &dyn VoiceTransport) -> Result<(), VoicePcmError> {
        if !self.finish_requested || self.finish_sent || !self.stream_started {
            return Ok(());
        }
        let Some(last_index) = self.segments.len().checked_sub(1) else {
            return Ok(());
        };
        let final_seq = u32::try_from(last_index).map_err(|_| {
            VoicePcmError::CapacityExceeded("dictation chunk limit exceeded".to_owned())
        })?;

        // Wait until every segment up to `final_seq` has been sent and acknowledged so the
        // 128-chunk flow-control window is completely drained before finalizing.
        if (self.next_send_seq as usize) < self.segments.len()
            || self.acked_seq < i64::from(final_seq)
        {
            return Ok(());
        }

        let params = serde_json::to_value(DictationFinish {
            dictation_id: self.dictation_id.clone(),
            final_seq,
        })
        .map_err(|err| {
            VoicePcmError::InvalidAudio(format!("failed to encode DictationFinish: {err}"))
        })?;
        transport.event(dictation::FINISH, params)?;
        self.finish_sent = true;
        Ok(())
    }

    fn set_phase(&mut self, phase: DictationPhase) {
        if self.view.phase == phase {
            return;
        }
        self.view.phase = phase;
        self.emit_view();
    }

    fn emit_view(&self) {
        let snapshot = self.view.clone();
        for entry in &self.listeners {
            entry.callback.post(snapshot.clone());
        }
    }

    fn push_input_level(&mut self, level: f32) {
        let clamped = level.clamp(0.0, 1.0);
        if (clamped - self.last_input_sent).abs() >= LEVEL_EPSILON || clamped == 0.0 {
            self.last_input_sent = clamped;
            if let Some(animated) = self.input_level_ref.as_ref() {
                animated.set(clamped);
            }
        }
    }
}

/// Runtime controller owned by the NSH `#[class] Dictation`.
pub(crate) struct DictationHandle {
    engine: Rc<RefCell<DictationEngine>>,
    transport: Rc<RefCell<Option<Rc<dyn VoiceTransport>>>>,
    task: Option<Spawned<()>>,
}

impl DictationHandle {
    /// Starts a new isolated dictation session against `server_id`.
    pub(crate) fn start(server_id: String, backend: Rc<dyn AudioBackend>) -> Self {
        let engine = Rc::new(RefCell::new(DictationEngine::new(
            server_id.clone(),
            now_epoch_ms(),
        )));
        let transport_slot: Rc<RefCell<Option<Rc<dyn VoiceTransport>>>> =
            Rc::new(RefCell::new(None));

        let engine_task = Rc::clone(&engine);
        let transport_task = Rc::clone(&transport_slot);
        let task = spawn(async move {
            run_dictation_loop(engine_task, transport_task, backend, server_id, true).await;
        });

        Self {
            engine,
            transport: transport_slot,
            task: Some(task),
        }
    }

    /// Current view snapshot.
    pub(crate) fn view(&self) -> DictationView {
        self.engine.borrow().view()
    }

    /// Registers a change listener and returns an auto-cleaning [`Stop`].
    pub(crate) fn on_change(&mut self, listener: Callback<DictationView>) -> Stop {
        let id = self.engine.borrow_mut().add_listener(listener);
        let weak = Rc::downgrade(&self.engine);
        Stop::new(move || {
            if let Some(engine) = weak.upgrade() {
                engine.borrow_mut().remove_listener(id);
            }
        })
    }

    /// The microphone's level now.
    pub(crate) fn level(&self) -> f32 {
        self.engine.borrow().input_level()
    }

    /// Binds an animated level reference.
    pub(crate) fn bind_level(&mut self, input: AnimatedRef) {
        self.engine.borrow_mut().bind_level(input);
    }

    /// Stops capture and returns a future resolving with the final transcript.
    pub(crate) fn begin_finish(&mut self) -> LocalSignalFuture<Result<String, VoicePcmError>> {
        let transport = self.transport.borrow().clone();
        self.engine.borrow_mut().begin_finish(transport.as_deref())
    }

    /// Replays a failed dictation recording from seq 0 with a new `dictation_id`.
    pub(crate) fn begin_retry(
        &mut self,
        backend: Rc<dyn AudioBackend>,
    ) -> LocalSignalFuture<Result<String, VoicePcmError>> {
        if let Some(task) = self.task.take() {
            task.cancel();
        }
        let server_id = self.engine.borrow().server_id().to_owned();
        let transport = self.transport.borrow().clone();
        let future = self
            .engine
            .borrow_mut()
            .begin_retry(None, transport.as_deref());

        let engine_task = Rc::clone(&self.engine);
        let transport_task = Rc::clone(&self.transport);
        self.task = Some(spawn(async move {
            run_dictation_loop(engine_task, transport_task, backend, server_id, false).await;
        }));
        future
    }

    /// Cancels and discards the dictation recording.
    pub(crate) fn cancel(&mut self) {
        if let Some(task) = self.task.take() {
            task.cancel();
        }
        let transport = self.transport.borrow().clone();
        self.engine.borrow_mut().cancel(transport.as_deref());
    }
}

impl Drop for DictationHandle {
    fn drop(&mut self) {
        self.cancel();
    }
}

async fn run_dictation_loop(
    engine: Rc<RefCell<DictationEngine>>,
    transport_slot: Rc<RefCell<Option<Rc<dyn VoiceTransport>>>>,
    backend: Rc<dyn AudioBackend>,
    server_id: String,
    open_mic: bool,
) {
    let transport: Rc<dyn VoiceTransport> = if let Some(existing) = transport_slot.borrow().clone()
    {
        existing
    } else {
        match BridgeVoiceTransport::connect(&server_id, DICTATION_EVENT_METHODS) {
            Ok(link) => {
                let rc: Rc<dyn VoiceTransport> = Rc::new(link);
                *transport_slot.borrow_mut() = Some(Rc::clone(&rc));
                rc
            }
            Err(err) => {
                engine.borrow_mut().fail(err);
                return;
            }
        }
    };

    if open_mic {
        let capture = match backend.open_capture().await {
            Ok(handle) => handle,
            Err(err) => {
                engine.borrow_mut().fail(err);
                return;
            }
        };
        if engine.borrow().is_idle() {
            let mut capture = capture;
            capture.stop();
            return;
        }
        if let Err(err) = engine.borrow_mut().attach_capture(capture) {
            engine.borrow_mut().fail(err);
            return;
        }
    }

    let _ = engine.borrow_mut().pump_capture(transport.as_ref());

    loop {
        if engine.borrow().is_idle() {
            break;
        }
        let mut next_event = pin!(transport.next());
        let mut tick = pin!(timer(DICTATION_PUMP_INTERVAL));
        match select2(next_event.as_mut(), tick.as_mut()).await {
            Either::Left(TransportEvent::Event { method, params }) => {
                let _ = engine
                    .borrow_mut()
                    .handle_wire_event(&method, params, transport.as_ref());
            }
            Either::Left(TransportEvent::Closed(err)) => {
                engine.borrow_mut().handle_transport_closed(err);
            }
            Either::Right(()) => {
                let _ = engine.borrow_mut().pump_capture(transport.as_ref());
            }
        }
    }
}
