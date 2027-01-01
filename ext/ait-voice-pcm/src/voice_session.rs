//! Bidirectional realtime voice session state machine and audio/wire driver.

use std::cell::RefCell;
use std::pin::pin;
use std::rc::Rc;
use std::time::Duration;

use ait_wire::types::voice::{
    self, AudioData, AudioPlayed, CAPTURE_FORMAT, SetVoiceMode, VoiceAudioChunk, VoiceEvent,
    VoiceModeResult,
};
use nsh_core::prelude::{AnimatedRef, Callback, Spawned, Stop, spawn, timer};
use serde_json::json;

use crate::backend::{AudioBackend, CaptureHandle, PlaybackHandle};
use crate::dsp::{
    CAPTURE_CHUNK_SAMPLES, CAPTURE_SAMPLE_RATE, LevelSmoother, StreamingResampler, f32_to_pcm16_le,
};
use crate::error::VoicePcmError;
use crate::playback::{InterruptReport, PlaybackPipeline};
use crate::transport::{
    BridgeVoiceTransport, Either, TransportEvent, VOICE_EVENT_METHODS, VoiceTransport,
    now_epoch_ms, select2,
};
use crate::{VoicePhase, VoiceView};

/// Timeout for `voice.mode.set.request` when enabling voice mode.
const SET_MODE_TIMEOUT: Duration = Duration::from_secs(15);

/// Timeout for `voice.mode.set.request` when stopping voice mode.
const STOP_MODE_TIMEOUT: Duration = Duration::from_secs(3);

/// Audio pump interval (15 ms keeps ACK, level metering, and barge-in well under 100 ms).
const PUMP_INTERVAL: Duration = Duration::from_millis(15);

/// Minimum change before writing a new value to an [`AnimatedRef`].
const LEVEL_EPSILON: f32 = 0.005;

/// Optional local speech-energy threshold used when local barge-in detection is enabled.
#[cfg(test)]
const DEFAULT_LOCAL_BARGE_IN_RMS: f32 = 0.08;

/// Listener table entry for `on_change` subscriptions.
struct ListenerEntry<T> {
    id: u64,
    callback: Callback<T>,
}

/// Core realtime voice state machine decoupled from NSH task scheduling so tests can drive it
/// deterministically without real audio devices or wall-clock sleeps.
pub(crate) struct VoiceSessionEngine {
    server_id: String,
    agent_id: String,
    view: VoiceView,
    listeners: Vec<ListenerEntry<VoiceView>>,
    next_listener_id: u64,
    input_level_ref: Option<AnimatedRef>,
    output_level_ref: Option<AnimatedRef>,
    input_smoother: LevelSmoother,
    output_smoother: LevelSmoother,
    last_input_sent: f32,
    last_output_sent: f32,
    capture: Option<Box<dyn CaptureHandle>>,
    playback_handle: Option<Box<dyn PlaybackHandle>>,
    capture_resampler: Option<StreamingResampler>,
    capture_drain_buf: Vec<f32>,
    capture_pcm_buf: Vec<f32>,
    playback: Option<PlaybackPipeline>,
    mode_enabled: bool,
    native_realtime: bool,
    local_barge_in_threshold: Option<f32>,
    sent_audio_chunks: u64,
    sent_played_acks: u64,
    last_interrupt: Option<InterruptReport>,
}

impl VoiceSessionEngine {
    /// Creates a new voice session engine in [`VoicePhase::Starting`].
    pub(crate) fn new(server_id: String, agent_id: String, started_at_ms: f64) -> Self {
        Self {
            server_id,
            agent_id,
            view: VoiceView {
                phase: VoicePhase::Starting,
                muted: false,
                started_at_ms,
                failure: None,
            },
            listeners: Vec::new(),
            next_listener_id: 1,
            input_level_ref: None,
            output_level_ref: None,
            input_smoother: LevelSmoother::default(),
            output_smoother: LevelSmoother::default(),
            last_input_sent: -1.0,
            last_output_sent: -1.0,
            capture: None,
            playback_handle: None,
            capture_resampler: None,
            capture_drain_buf: Vec::with_capacity(4096),
            capture_pcm_buf: Vec::with_capacity(CAPTURE_CHUNK_SAMPLES * 2),
            playback: None,
            mode_enabled: false,
            native_realtime: true,
            local_barge_in_threshold: None,
            sent_audio_chunks: 0,
            sent_played_acks: 0,
            last_interrupt: None,
        }
    }

    /// Snapshot of the current TSX-facing [`VoiceView`].
    pub(crate) fn view(&self) -> VoiceView {
        self.view.clone()
    }

    /// Whether the session has reached a terminal phase (`Ended` or `Failed`).
    pub(crate) fn is_terminal(&self) -> bool {
        matches!(self.view.phase, VoicePhase::Ended | VoicePhase::Failed)
    }

    /// Whether voice mode is currently active on the host.
    #[cfg(test)]
    pub(crate) fn is_mode_enabled(&self) -> bool {
        self.mode_enabled
    }

    /// Enables or disables local RMS-triggered barge-in while agent audio is playing.
    #[cfg(test)]
    pub(crate) fn set_local_barge_in_threshold(&mut self, threshold: Option<f32>) {
        self.local_barge_in_threshold = threshold;
    }

    /// Configures whether disconnect ends the session (native) or enters `Reconnecting` (generic).
    #[cfg(test)]
    pub(crate) fn set_native_realtime(&mut self, native: bool) {
        self.native_realtime = native;
    }

    /// Registers an `on_change` listener and returns its ID.
    pub(crate) fn add_listener(&mut self, callback: Callback<VoiceView>) -> u64 {
        let id = self.next_listener_id;
        self.next_listener_id = self.next_listener_id.saturating_add(1);
        self.listeners.push(ListenerEntry { id, callback });
        id
    }

    /// Removes an `on_change` listener by ID.
    pub(crate) fn remove_listener(&mut self, id: u64) {
        self.listeners.retain(|entry| entry.id != id);
    }

    /// Binds animated level meters for microphone input and speaker output.
    pub(crate) fn bind_levels(&mut self, input: AnimatedRef, output: AnimatedRef) {
        input.set(self.input_smoother.current());
        output.set(self.output_smoother.current());
        self.last_input_sent = self.input_smoother.current();
        self.last_output_sent = self.output_smoother.current();
        self.input_level_ref = Some(input);
        self.output_level_ref = Some(output);
    }

    /// Toggles microphone mute gate without notifying the host (Blueprint 5.4).
    pub(crate) fn set_muted(&mut self, muted: bool) {
        if self.view.muted == muted {
            return;
        }
        self.view.muted = muted;
        if let Some(capture) = self.capture.as_ref() {
            capture.ring().set_muted(muted);
        }
        if muted {
            self.capture_pcm_buf.clear();
            if let Some(resampler) = self.capture_resampler.as_mut() {
                resampler.reset();
            }
            self.input_smoother.reset();
            self.push_input_level(0.0);
        }
        self.emit_view();
    }

    /// Attaches opened capture and playback handles to the engine.
    pub(crate) fn attach_audio(
        &mut self,
        capture: Box<dyn CaptureHandle>,
        playback_handle: Box<dyn PlaybackHandle>,
    ) -> Result<(), VoicePcmError> {
        let cap_rate = capture.format().sample_rate;
        let play_rate = playback_handle.format().sample_rate;
        capture.ring().set_muted(self.view.muted);
        let resampler = StreamingResampler::new(cap_rate, CAPTURE_SAMPLE_RATE)?;
        let pipeline = PlaybackPipeline::new(play_rate, playback_handle.ring())?;
        self.capture = Some(capture);
        self.playback_handle = Some(playback_handle);
        self.capture_resampler = Some(resampler);
        self.playback = Some(pipeline);
        Ok(())
    }

    /// Applies the host's `voice.mode.set.response`.
    pub(crate) fn handle_mode_result(
        &mut self,
        result: VoiceModeResult,
    ) -> Result<(), VoicePcmError> {
        if !result.accepted {
            let err = VoicePcmError::HostRejected {
                code: result
                    .reason_code
                    .unwrap_or_else(|| "voice_rejected".to_owned()),
                message: result
                    .error
                    .unwrap_or_else(|| "host rejected voice mode".to_owned()),
                retryable: result.retryable.unwrap_or(false),
            };
            self.fail(err.clone());
            return Err(err);
        }
        self.mode_enabled = result.enabled;
        self.view.failure = None;
        if result.enabled {
            self.set_phase(VoicePhase::Listening);
        } else {
            self.stop_local_audio();
            self.set_phase(VoicePhase::Ended);
        }
        Ok(())
    }

    /// Pumps microphone capture, speaker playback ACKs, and animated audio levels.
    pub(crate) fn pump_audio(
        &mut self,
        transport: &dyn VoiceTransport,
    ) -> Result<(), VoicePcmError> {
        if self.is_terminal() {
            return Ok(());
        }

        // Surface asynchronous device failures from either stream.
        if let Some(err) = self.capture.as_ref().and_then(|c| c.take_error()) {
            self.fail(err.clone());
            return Err(err);
        }
        if let Some(err) = self.playback_handle.as_ref().and_then(|p| p.take_error()) {
            self.fail(err.clone());
            return Err(err);
        }

        if let Some(playback_handle) = self.playback_handle.as_ref() {
            playback_handle.pump();
        }

        // 1. Reconcile exact played samples -> send `voice.audio.played` ACKs.
        if let Some(playback) = self.playback.as_mut() {
            let acks = playback.poll_completed_acks();
            for ack in acks {
                let params = serde_json::to_value(AudioPlayed { id: ack.id }).map_err(|err| {
                    VoicePcmError::InvalidAudio(format!("failed to encode AudioPlayed: {err}"))
                })?;
                if transport.event(voice::AUDIO_PLAYED, params).is_ok() {
                    self.sent_played_acks = self.sent_played_acks.saturating_add(1);
                }
            }
            let out_rms = playback.output_rms();
            let still_playing = playback.is_playing();
            let smoothed_out = self.output_smoother.update(out_rms);
            self.push_output_level(smoothed_out);

            if !still_playing && self.view.phase == VoicePhase::Speaking {
                self.set_phase(VoicePhase::Listening);
            }
        }

        // 2. Drain microphone capture ring, update input RMS, check optional local barge-in,
        //    resample to 16 kHz, and send 100 ms PCM16 chunks.
        let mut raw_input_rms = 0.0_f32;
        if let Some(capture) = self.capture.as_ref() {
            let ring = capture.ring();
            raw_input_rms = ring.input_rms();
            self.capture_drain_buf.clear();
            let drained = ring.drain_into(&mut self.capture_drain_buf);
            if drained > 0
                && !self.view.muted
                && self.mode_enabled
                && let Some(resampler) = self.capture_resampler.as_mut()
            {
                resampler.process(&self.capture_drain_buf, &mut self.capture_pcm_buf)?;
            }
        }

        let smoothed_in = if self.view.muted {
            self.input_smoother.reset();
            0.0
        } else {
            self.input_smoother.update(raw_input_rms)
        };
        self.push_input_level(smoothed_in);

        // Optional local barge-in trigger when speaking strongly during playback.
        if !self.view.muted
            && let Some(threshold) = self.local_barge_in_threshold
            && raw_input_rms >= threshold
            && self
                .playback
                .as_ref()
                .is_some_and(PlaybackPipeline::is_playing)
        {
            self.trigger_barge_in(transport, true);
        }

        if self.mode_enabled && !self.view.muted {
            self.flush_capture_chunks(transport)?;
        }

        Ok(())
    }

    /// Processes a single inbound protocol event on the voice link.
    pub(crate) fn handle_wire_event(
        &mut self,
        method: &str,
        params: nsh_core::JsonValue,
        transport: &dyn VoiceTransport,
    ) -> Result<(), VoicePcmError> {
        if self.is_terminal() {
            return Ok(());
        }

        let Some(event) = VoiceEvent::decode(method, params)
            .map_err(|err| VoicePcmError::InvalidAudio(format!("invalid {method}: {err}")))?
        else {
            return Ok(());
        };

        match event {
            VoiceEvent::Audio(output) => {
                if !output.is_voice_mode || !self.mode_enabled {
                    return Ok(());
                }
                if let Some(playback) = self.playback.as_mut() {
                    if let Err(err) = playback.enqueue(output) {
                        self.fail(err.clone());
                        return Err(err);
                    }
                    if let Some(handle) = self.playback_handle.as_ref() {
                        handle.pump();
                    }
                    if self.view.phase != VoicePhase::Speaking {
                        self.set_phase(VoicePhase::Speaking);
                    }
                }
            }
            VoiceEvent::Speaking(true) => {
                self.trigger_barge_in(transport, true);
            }
            VoiceEvent::Speaking(false) => {
                if self.view.phase == VoicePhase::Hearing {
                    let next_phase = if self
                        .playback
                        .as_ref()
                        .is_some_and(PlaybackPipeline::is_playing)
                    {
                        VoicePhase::Speaking
                    } else {
                        VoicePhase::Listening
                    };
                    self.set_phase(next_phase);
                }
            }
            VoiceEvent::Transcription(_) | VoiceEvent::AssistantText(_) => {}
            VoiceEvent::Error(err) => {
                let failure = VoicePcmError::HostRejected {
                    code: err.reason_code,
                    message: err.error,
                    retryable: err.retryable,
                };
                self.fail(failure);
            }
            VoiceEvent::Closed => {
                self.mode_enabled = false;
                self.stop_local_audio();
                if self.view.phase != VoicePhase::Failed {
                    self.set_phase(VoicePhase::Ended);
                }
            }
        }
        Ok(())
    }

    /// Immediately clears all queued playback, silences output, locks played sample count, and
    /// ACKs only chunks that genuinely finished prior to the interrupt.
    pub(crate) fn trigger_barge_in(&mut self, transport: &dyn VoiceTransport, user_speaking: bool) {
        if let Some(playback) = self.playback.as_mut() {
            let report = playback.interrupt();
            if let Some(handle) = self.playback_handle.as_ref() {
                handle.pump();
            }
            for ack in &report.completed_before_interrupt {
                if let Ok(params) = serde_json::to_value(AudioPlayed { id: ack.id.clone() })
                    && transport.event(voice::AUDIO_PLAYED, params).is_ok()
                {
                    self.sent_played_acks = self.sent_played_acks.saturating_add(1);
                }
            }
            self.last_interrupt = Some(report);
        }
        self.output_smoother.reset();
        self.push_output_level(0.0);
        if user_speaking {
            self.set_phase(VoicePhase::Hearing);
        } else if self.view.phase == VoicePhase::Speaking {
            self.set_phase(VoicePhase::Listening);
        }
    }

    /// Handles a dropped daemon connection.
    ///
    /// Native realtime sessions fail and release local audio; generic sessions clear playback and
    /// transition to [`VoicePhase::Reconnecting`].
    pub(crate) fn handle_transport_closed(&mut self, error: VoicePcmError) {
        if self.is_terminal() {
            return;
        }
        if let Some(playback) = self.playback.as_mut() {
            let _ = playback.interrupt();
        }
        self.output_smoother.reset();
        self.push_output_level(0.0);
        self.mode_enabled = false;

        if self.native_realtime {
            self.fail(VoicePcmError::ConnectionLost(error.to_string()));
        } else {
            self.set_phase(VoicePhase::Reconnecting);
        }
    }

    /// Ends the session locally, stopping all audio streams and zeroing level meters.
    pub(crate) fn end_locally(&mut self) -> bool {
        let was_enabled = self.mode_enabled;
        self.mode_enabled = false;
        self.stop_local_audio();
        if !self.is_terminal() {
            self.set_phase(VoicePhase::Ended);
        }
        was_enabled
    }

    /// Transitions the session into [`VoicePhase::Failed`] and tears down audio streams.
    pub(crate) fn fail(&mut self, error: VoicePcmError) {
        self.mode_enabled = false;
        self.stop_local_audio();
        self.view.phase = VoicePhase::Failed;
        self.view.failure = Some(error.to_failure());
        self.emit_view();
    }

    /// Server identifier associated with this session.
    pub(crate) fn server_id(&self) -> &str {
        &self.server_id
    }

    /// Agent identifier associated with this session.
    pub(crate) fn agent_id(&self) -> &str {
        &self.agent_id
    }

    /// Number of microphone audio chunks transmitted.
    #[cfg(test)]
    pub(crate) fn sent_audio_chunks(&self) -> u64 {
        self.sent_audio_chunks
    }

    /// Number of `voice.audio.played` ACKs transmitted.
    #[cfg(test)]
    pub(crate) fn sent_played_acks(&self) -> u64 {
        self.sent_played_acks
    }

    /// Current smoothed microphone RMS level.
    pub(crate) fn input_level(&self) -> f32 {
        self.input_smoother.current()
    }

    /// Current smoothed speaker RMS level.
    pub(crate) fn output_level(&self) -> f32 {
        self.output_smoother.current()
    }

    /// Most recent barge-in interrupt report, if any.
    #[cfg(test)]
    pub(crate) fn last_interrupt(&self) -> Option<&InterruptReport> {
        self.last_interrupt.as_ref()
    }

    /// Access to the underlying playback pipeline for inspection in tests.
    #[cfg(test)]
    pub(crate) fn playback(&self) -> Option<&PlaybackPipeline> {
        self.playback.as_ref()
    }

    /// Default local barge-in RMS threshold.
    #[cfg(test)]
    pub(crate) const fn default_local_barge_in_rms() -> f32 {
        DEFAULT_LOCAL_BARGE_IN_RMS
    }

    fn flush_capture_chunks(
        &mut self,
        transport: &dyn VoiceTransport,
    ) -> Result<(), VoicePcmError> {
        while self.capture_pcm_buf.len() >= CAPTURE_CHUNK_SAMPLES {
            let chunk_samples: Vec<f32> = self
                .capture_pcm_buf
                .drain(..CAPTURE_CHUNK_SAMPLES)
                .collect();
            let pcm_bytes = f32_to_pcm16_le(&chunk_samples);
            let audio = AudioData::new(pcm_bytes)
                .map_err(|err| VoicePcmError::CapacityExceeded(err.to_string()))?;
            let payload = VoiceAudioChunk {
                audio,
                format: CAPTURE_FORMAT,
                is_last: false,
            };
            let params = serde_json::to_value(payload).map_err(|err| {
                VoicePcmError::InvalidAudio(format!("failed to encode VoiceAudioChunk: {err}"))
            })?;
            transport.event(voice::AUDIO_CHUNK, params)?;
            self.sent_audio_chunks = self.sent_audio_chunks.saturating_add(1);
        }
        Ok(())
    }

    fn stop_local_audio(&mut self) {
        if let Some(mut capture) = self.capture.take() {
            capture.stop();
        }
        if let Some(mut playback) = self.playback_handle.take() {
            playback.stop();
        }
        self.playback = None;
        self.capture_resampler = None;
        self.capture_drain_buf.clear();
        self.capture_pcm_buf.clear();
        self.input_smoother.reset();
        self.output_smoother.reset();
        self.push_input_level(0.0);
        self.push_output_level(0.0);
    }

    fn set_phase(&mut self, phase: VoicePhase) {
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

    fn push_output_level(&mut self, level: f32) {
        let clamped = level.clamp(0.0, 1.0);
        if (clamped - self.last_output_sent).abs() >= LEVEL_EPSILON || clamped == 0.0 {
            self.last_output_sent = clamped;
            if let Some(animated) = self.output_level_ref.as_ref() {
                animated.set(clamped);
            }
        }
    }
}

/// Runtime controller owned by the NSH `#[class] VoiceSession`.
pub(crate) struct VoiceSessionHandle {
    engine: Rc<RefCell<VoiceSessionEngine>>,
    transport: Rc<RefCell<Option<Rc<dyn VoiceTransport>>>>,
    task: Option<Spawned<()>>,
}

impl VoiceSessionHandle {
    /// Starts a new voice session against `server_id` and `agent_id` on the NSH engine thread.
    pub(crate) fn start(
        server_id: String,
        agent_id: String,
        backend: Rc<dyn AudioBackend>,
    ) -> Self {
        let engine = Rc::new(RefCell::new(VoiceSessionEngine::new(
            server_id,
            agent_id,
            now_epoch_ms(),
        )));
        let transport_slot: Rc<RefCell<Option<Rc<dyn VoiceTransport>>>> =
            Rc::new(RefCell::new(None));

        let engine_task = Rc::clone(&engine);
        let transport_task = Rc::clone(&transport_slot);
        let task = spawn(async move {
            run_voice_loop(engine_task, transport_task, backend).await;
        });

        Self {
            engine,
            transport: transport_slot,
            task: Some(task),
        }
    }

    /// Current view snapshot.
    pub(crate) fn view(&self) -> VoiceView {
        self.engine.borrow().view()
    }

    /// Registers a change listener and returns an auto-cleaning [`Stop`].
    pub(crate) fn on_change(&mut self, listener: Callback<VoiceView>) -> Stop {
        let id = self.engine.borrow_mut().add_listener(listener);
        let weak = Rc::downgrade(&self.engine);
        Stop::new(move || {
            if let Some(engine) = weak.upgrade() {
                engine.borrow_mut().remove_listener(id);
            }
        })
    }

    /// The levels of the microphone and the speaker now.
    pub(crate) fn levels(&self) -> (f32, f32) {
        let engine = self.engine.borrow();
        (engine.input_level(), engine.output_level())
    }

    /// Binds animated input and output level references.
    pub(crate) fn bind_levels(&mut self, input: AnimatedRef, output: AnimatedRef) {
        self.engine.borrow_mut().bind_levels(input, output);
    }

    /// Sets the mute state.
    pub(crate) fn set_muted(&mut self, muted: bool) {
        self.engine.borrow_mut().set_muted(muted);
    }

    /// Cancels local capture/playback immediately and returns the active transport (if any) so
    /// the caller can send `voice.mode.set.request { enabled: false }` outside the borrow.
    pub(crate) fn begin_stop(&mut self) -> Option<Rc<dyn VoiceTransport>> {
        if let Some(task) = self.task.take() {
            task.cancel();
        }
        let was_enabled = self.engine.borrow_mut().end_locally();
        let transport = self.transport.borrow_mut().take();
        if was_enabled { transport } else { None }
    }
}

/// Sends best-effort `voice.mode.set.request { enabled: false }` on shutdown.
pub(crate) async fn send_voice_disable(transport: Rc<dyn VoiceTransport>) {
    let params = serde_json::to_value(SetVoiceMode {
        enabled: false,
        agent_id: None,
    })
    .unwrap_or_else(|_| json!({ "enabled": false }));
    let _ = transport
        .request(voice::SET_MODE, params, STOP_MODE_TIMEOUT)
        .await;
}

/// Drives the full asynchronous voice lifecycle (connect -> open audio -> enable mode -> loop).
pub(crate) async fn run_voice_loop(
    engine: Rc<RefCell<VoiceSessionEngine>>,
    transport_slot: Rc<RefCell<Option<Rc<dyn VoiceTransport>>>>,
    backend: Rc<dyn AudioBackend>,
) {
    let (server_id, agent_id) = {
        let eng = engine.borrow();
        (eng.server_id().to_owned(), eng.agent_id().to_owned())
    };
    let transport: Rc<dyn VoiceTransport> =
        match BridgeVoiceTransport::connect(&server_id, VOICE_EVENT_METHODS) {
            Ok(link) => Rc::new(link),
            Err(err) => {
                engine.borrow_mut().fail(err);
                return;
            }
        };
    *transport_slot.borrow_mut() = Some(Rc::clone(&transport));

    if !startup_voice_engine(&engine, &backend, &transport, &agent_id).await {
        return;
    }

    loop {
        if engine.borrow().is_terminal() {
            break;
        }
        let mut next_event = pin!(transport.next());
        let mut tick = pin!(timer(PUMP_INTERVAL));
        match select2(next_event.as_mut(), tick.as_mut()).await {
            Either::Left(TransportEvent::Event { method, params }) => {
                let _ = engine
                    .borrow_mut()
                    .handle_wire_event(&method, params, transport.as_ref());
            }
            Either::Left(TransportEvent::Closed(err)) => {
                let should_resync = {
                    let mut eng = engine.borrow_mut();
                    eng.handle_transport_closed(err);
                    eng.view().phase == VoicePhase::Reconnecting
                };
                if should_resync {
                    resync_voice_mode(&engine, &transport, &agent_id).await;
                }
            }
            Either::Right(()) => {
                let _ = engine.borrow_mut().pump_audio(transport.as_ref());
            }
        }
    }
}

/// Opens microphone & speaker streams first, then enables voice mode on the daemon.
pub(crate) async fn startup_voice_engine(
    engine: &Rc<RefCell<VoiceSessionEngine>>,
    backend: &Rc<dyn AudioBackend>,
    transport: &Rc<dyn VoiceTransport>,
    agent_id: &str,
) -> bool {
    let capture = match backend.open_capture().await {
        Ok(handle) => handle,
        Err(err) => {
            engine.borrow_mut().fail(err);
            return false;
        }
    };
    let playback = match backend.open_playback().await {
        Ok(handle) => handle,
        Err(err) => {
            let mut capture = capture;
            capture.stop();
            engine.borrow_mut().fail(err);
            return false;
        }
    };
    if engine.borrow().is_terminal() {
        let mut capture = capture;
        let mut playback = playback;
        capture.stop();
        playback.stop();
        return false;
    }
    if let Err(err) = engine.borrow_mut().attach_audio(capture, playback) {
        engine.borrow_mut().fail(err);
        return false;
    }

    let params = match serde_json::to_value(SetVoiceMode {
        enabled: true,
        agent_id: Some(agent_id.to_owned()),
    }) {
        Ok(val) => val,
        Err(err) => {
            engine
                .borrow_mut()
                .fail(VoicePcmError::InvalidAudio(err.to_string()));
            return false;
        }
    };

    let response = match transport
        .request(voice::SET_MODE, params, SET_MODE_TIMEOUT)
        .await
    {
        Ok(val) => val,
        Err(err) => {
            engine.borrow_mut().fail(err);
            return false;
        }
    };

    if engine.borrow().is_terminal() {
        send_voice_disable(Rc::clone(transport)).await;
        return false;
    }

    let result: VoiceModeResult = match serde_json::from_value(response) {
        Ok(parsed) => parsed,
        Err(err) => {
            engine
                .borrow_mut()
                .fail(VoicePcmError::InvalidAudio(format!(
                    "invalid voice.mode.set.response: {err}"
                )));
            return false;
        }
    };

    engine.borrow_mut().handle_mode_result(result).is_ok()
}

async fn resync_voice_mode(
    engine: &Rc<RefCell<VoiceSessionEngine>>,
    transport: &Rc<dyn VoiceTransport>,
    agent_id: &str,
) {
    let params = serde_json::to_value(SetVoiceMode {
        enabled: true,
        agent_id: Some(agent_id.to_owned()),
    })
    .unwrap_or_else(|_| json!({ "enabled": true, "agentId": agent_id }));

    match transport
        .request(voice::SET_MODE, params, SET_MODE_TIMEOUT)
        .await
    {
        Ok(val) => {
            if let Ok(result) = serde_json::from_value::<VoiceModeResult>(val) {
                let _ = engine.borrow_mut().handle_mode_result(result);
            }
        }
        Err(VoicePcmError::ConnectionLost(_)) => {
            // Remain in Reconnecting until the host reconnects.
        }
        Err(err) => {
            engine.borrow_mut().fail(err);
        }
    }
}
