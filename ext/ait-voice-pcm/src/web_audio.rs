//! Web / `wasm32` audio backend using `web-sys` WebAudio `AudioWorklet` capture and playback.

use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;

use ait_client_core::bridge::LocalFuture;
use js_sys::{Array, Float32Array, Function, Object, Promise, Reflect};
use wasm_bindgen::closure::Closure;
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;
use web_sys::{
    AudioContext, AudioContextOptions, AudioWorkletNode, AudioWorkletNodeOptions, BaseAudioContext,
    Blob, BlobPropertyBag, MediaStream, MediaStreamAudioSourceNode, MediaStreamConstraints,
    MediaStreamTrack, MessageEvent, MessagePort, Url,
};

use crate::MicrophonePermission;
use crate::backend::{AudioBackend, CaptureHandle, PlaybackHandle, StreamFormat};
use crate::dsp::{DEFAULT_PLAYBACK_RATE, INITIAL_PREBUFFER_MS, ms_to_samples};
use crate::error::VoicePcmError;
use crate::ring::{CaptureRing, PlaybackRing};

/// Capture ring capacity (~1.36 seconds at 48 kHz mono).
const CAPTURE_RING_CAPACITY: usize = 65_536;

/// Playback ring capacity (262,144 `f32` samples = 1 MiB).
const PLAYBACK_RING_CAPACITY: usize = 262_144;

/// Maximum samples pushed per WebAudio `MessagePort` transfer.
const WEB_PUMP_CHUNK_SAMPLES: usize = 2048;

/// Inline `AudioWorkletProcessor` for downmixing captured microphone blocks to mono `Float32Array`.
const CAPTURE_WORKLET_SOURCE: &str = r#"
class AitCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0] || input[0].length === 0) {
      return true;
    }
    const frames = input[0].length;
    const channels = input.length;
    const mono = new Float32Array(frames);
    if (channels === 1) {
      mono.set(input[0]);
    } else {
      const inv = 1.0 / channels;
      for (let i = 0; i < frames; i += 1) {
        let sum = 0.0;
        for (let ch = 0; ch < channels; ch += 1) {
          sum += input[ch][i];
        }
        mono[i] = sum * inv;
      }
    }
    this.port.postMessage(mono, [mono.buffer]);
    return true;
  }
}
registerProcessor('ait-capture-processor', AitCaptureProcessor);
"#;

/// Inline `AudioWorkletProcessor` for queued PCM playback, exact played-sample accounting,
/// output RMS metering, and instant barge-in clearing.
const PLAYBACK_WORKLET_SOURCE: &str = r#"
class AitPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.headOffset = 0;
    this.buffered = 0;
    this.generation = 0;
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'clear') {
        const dropped = this.buffered;
        this.queue = [];
        this.headOffset = 0;
        this.buffered = 0;
        this.generation = msg.gen || 0;
        this.port.postMessage({ played: 0, discarded: dropped, rms: 0, gen: this.generation });
      } else if (msg.type === 'push' && msg.samples) {
        if ((msg.gen || 0) !== this.generation) {
          return;
        }
        const arr = msg.samples;
        if (arr.length > 0) {
          this.queue.push(arr);
          this.buffered += arr.length;
        }
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length === 0 || !output[0]) {
      return true;
    }
    const frames = output[0].length;
    let rendered = 0;
    let sumSq = 0.0;

    while (rendered < frames && this.queue.length > 0) {
      const front = this.queue[0];
      const avail = front.length - this.headOffset;
      const take = Math.min(frames - rendered, avail);
      for (let i = 0; i < take; i += 1) {
        const s = front[this.headOffset + i];
        sumSq += s * s;
        for (let ch = 0; ch < output.length; ch += 1) {
          output[ch][rendered + i] = s;
        }
      }
      rendered += take;
      this.headOffset += take;
      this.buffered -= take;
      if (this.headOffset >= front.length) {
        this.queue.shift();
        this.headOffset = 0;
      }
    }

    for (let i = rendered; i < frames; i += 1) {
      for (let ch = 0; ch < output.length; ch += 1) {
        output[ch][i] = 0.0;
      }
    }

    const rms = rendered > 0 ? Math.min(1.0, Math.sqrt(sumSq / frames)) : 0.0;
    if (rendered > 0) {
      this.port.postMessage({ played: rendered, discarded: 0, rms, gen: this.generation });
    }
    return true;
  }
}
registerProcessor('ait-playback-processor', AitPlaybackProcessor);
"#;

/// Production WebAudio backend compiled on `wasm32`.
#[derive(Debug, Default, Clone, Copy)]
pub(crate) struct WebAudioBackend;

impl AudioBackend for WebAudioBackend {
    fn is_supported(&self) -> bool {
        web_sys::window()
            .and_then(|win| win.navigator().media_devices().ok())
            .is_some()
    }

    fn permission(&self) -> LocalFuture<'static, MicrophonePermission> {
        Box::pin(async move { query_web_permission().await })
    }

    fn request_permission(&self) -> LocalFuture<'static, MicrophonePermission> {
        Box::pin(async move { request_web_permission().await })
    }

    fn open_capture(&self) -> LocalFuture<'static, Result<Box<dyn CaptureHandle>, VoicePcmError>> {
        Box::pin(async move { open_web_capture().await })
    }

    fn open_playback(
        &self,
    ) -> LocalFuture<'static, Result<Box<dyn PlaybackHandle>, VoicePcmError>> {
        Box::pin(async move { open_web_playback().await })
    }
}

async fn query_web_permission() -> MicrophonePermission {
    let Some(window) = web_sys::window() else {
        return MicrophonePermission::Unavailable;
    };
    let navigator = window.navigator();
    if navigator.media_devices().is_err() {
        return MicrophonePermission::Unavailable;
    }

    let Ok(permissions) = Reflect::get(&navigator, &JsValue::from_str("permissions")) else {
        return MicrophonePermission::Undetermined;
    };
    if permissions.is_undefined() || permissions.is_null() {
        return MicrophonePermission::Undetermined;
    }
    let Ok(query_fn_val) = Reflect::get(&permissions, &JsValue::from_str("query")) else {
        return MicrophonePermission::Undetermined;
    };
    let Ok(query_fn) = query_fn_val.dyn_into::<Function>() else {
        return MicrophonePermission::Undetermined;
    };

    let descriptor = Object::new();
    if Reflect::set(
        &descriptor,
        &JsValue::from_str("name"),
        &JsValue::from_str("microphone"),
    )
    .is_err()
    {
        return MicrophonePermission::Undetermined;
    }
    let Ok(promise_val) = query_fn.call1(&permissions, &descriptor) else {
        return MicrophonePermission::Undetermined;
    };
    let Ok(promise) = promise_val.dyn_into::<Promise>() else {
        return MicrophonePermission::Undetermined;
    };
    let Ok(status) = JsFuture::from(promise).await else {
        return MicrophonePermission::Undetermined;
    };
    let state = Reflect::get(&status, &JsValue::from_str("state"))
        .ok()
        .and_then(|val| val.as_string());
    match state.as_deref() {
        Some("granted") => MicrophonePermission::Granted,
        Some("denied") => MicrophonePermission::Denied,
        _ => MicrophonePermission::Undetermined,
    }
}

async fn request_web_permission() -> MicrophonePermission {
    let Some(window) = web_sys::window() else {
        return MicrophonePermission::Unavailable;
    };
    let Ok(devices) = window.navigator().media_devices() else {
        return MicrophonePermission::Unavailable;
    };
    let constraints = MediaStreamConstraints::new();
    constraints.set_audio(&JsValue::TRUE);
    let Ok(promise) = devices.get_user_media_with_constraints(&constraints) else {
        return MicrophonePermission::Unavailable;
    };
    match JsFuture::from(promise).await {
        Ok(stream_val) => {
            if let Ok(stream) = stream_val.dyn_into::<MediaStream>() {
                stop_media_stream_tracks(&stream);
            }
            MicrophonePermission::Granted
        }
        Err(err) => classify_web_permission_error(&err),
    }
}

fn classify_web_permission_error(err: &JsValue) -> MicrophonePermission {
    let name = Reflect::get(err, &JsValue::from_str("name"))
        .ok()
        .and_then(|val| val.as_string())
        .unwrap_or_default();
    match name.as_str() {
        "NotFoundError" | "DevicesNotFoundError" | "NotSupportedError" => {
            MicrophonePermission::Unavailable
        }
        _ => MicrophonePermission::Denied,
    }
}

fn map_web_error(err: &JsValue) -> VoicePcmError {
    let name = Reflect::get(err, &JsValue::from_str("name"))
        .ok()
        .and_then(|val| val.as_string())
        .unwrap_or_default();
    let msg = Reflect::get(err, &JsValue::from_str("message"))
        .ok()
        .and_then(|val| val.as_string())
        .or_else(|| err.as_string())
        .unwrap_or_else(|| "WebAudio error".to_owned());
    match name.as_str() {
        "NotAllowedError" | "PermissionDeniedError" | "SecurityError" => {
            VoicePcmError::MicrophoneDenied(msg)
        }
        "NotFoundError" | "DevicesNotFoundError" => VoicePcmError::DeviceUnavailable(msg),
        _ => VoicePcmError::DeviceLost(msg),
    }
}

fn stop_media_stream_tracks(stream: &MediaStream) {
    let tracks = stream.get_audio_tracks();
    for idx in 0..tracks.length() {
        if let Ok(track) = tracks.get(idx).dyn_into::<MediaStreamTrack>() {
            track.stop();
        }
    }
}

async fn load_worklet_module(
    context: &BaseAudioContext,
    source: &str,
) -> Result<(), VoicePcmError> {
    let worklet = context.audio_worklet().map_err(|err| map_web_error(&err))?;
    let parts = Array::new();
    parts.push(&JsValue::from_str(source));
    let bag = BlobPropertyBag::new();
    bag.set_type("application/javascript");
    let blob =
        Blob::new_with_str_sequence_and_options(&parts, &bag).map_err(|err| map_web_error(&err))?;
    let url = Url::create_object_url_with_blob(&blob).map_err(|err| map_web_error(&err))?;
    let add_result = worklet.add_module(&url).map_err(|err| map_web_error(&err));
    let future_result = match add_result {
        Ok(promise) => JsFuture::from(promise)
            .await
            .map(|_| ())
            .map_err(|err| map_web_error(&err)),
        Err(err) => Err(err),
    };
    let _ = Url::revoke_object_url(&url);
    future_result
}

struct WebCaptureHandle {
    format: StreamFormat,
    ring: Arc<CaptureRing>,
    error_slot: Rc<RefCell<Option<VoicePcmError>>>,
    stream: Option<MediaStream>,
    source: Option<MediaStreamAudioSourceNode>,
    worklet: Option<AudioWorkletNode>,
    port: Option<MessagePort>,
    context: Option<AudioContext>,
    _on_message: Option<Closure<dyn FnMut(MessageEvent)>>,
}

impl CaptureHandle for WebCaptureHandle {
    fn format(&self) -> StreamFormat {
        self.format
    }

    fn ring(&self) -> Arc<CaptureRing> {
        Arc::clone(&self.ring)
    }

    fn take_error(&self) -> Option<VoicePcmError> {
        self.error_slot.borrow_mut().take()
    }

    fn stop(&mut self) {
        if let Some(port) = self.port.take() {
            port.set_onmessage(None);
        }
        self._on_message = None;
        if let Some(worklet) = self.worklet.take() {
            let _ = worklet.disconnect();
        }
        if let Some(source) = self.source.take() {
            let _ = source.disconnect();
        }
        if let Some(stream) = self.stream.take() {
            stop_media_stream_tracks(&stream);
        }
        if let Some(context) = self.context.take() {
            let _ = context.close();
        }
    }
}

impl Drop for WebCaptureHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

async fn open_web_capture() -> Result<Box<dyn CaptureHandle>, VoicePcmError> {
    let window = web_sys::window()
        .ok_or_else(|| VoicePcmError::DeviceUnavailable("no browser window".to_owned()))?;
    let devices = window
        .navigator()
        .media_devices()
        .map_err(|err| map_web_error(&err))?;

    let constraints = MediaStreamConstraints::new();
    constraints.set_audio(&JsValue::TRUE);
    let stream_promise = devices
        .get_user_media_with_constraints(&constraints)
        .map_err(|err| map_web_error(&err))?;
    let stream_val = JsFuture::from(stream_promise)
        .await
        .map_err(|err| map_web_error(&err))?;
    let stream = stream_val
        .dyn_into::<MediaStream>()
        .map_err(|_| VoicePcmError::DeviceLost("invalid MediaStream".to_owned()))?;

    let context = AudioContext::new().map_err(|err| map_web_error(&err))?;
    if let Ok(resume_promise) = context.resume() {
        let _ = JsFuture::from(resume_promise).await;
    }

    let base_ctx: &BaseAudioContext = context.as_ref();
    load_worklet_module(base_ctx, CAPTURE_WORKLET_SOURCE).await?;

    let source = context
        .create_media_stream_source(&stream)
        .map_err(|err| map_web_error(&err))?;
    let worklet = AudioWorkletNode::new(base_ctx, "ait-capture-processor")
        .map_err(|err| map_web_error(&err))?;
    let port = worklet.port().map_err(|err| map_web_error(&err))?;

    let ring = Arc::new(CaptureRing::with_capacity(CAPTURE_RING_CAPACITY));
    let error_slot: Rc<RefCell<Option<VoicePcmError>>> = Rc::new(RefCell::new(None));
    let ring_cb = Arc::clone(&ring);
    let mut scratch = Vec::with_capacity(512);
    let on_message = Closure::wrap(Box::new(move |event: MessageEvent| {
        if let Ok(arr) = event.data().dyn_into::<Float32Array>() {
            let len = arr.length() as usize;
            if len > 0 {
                scratch.resize(len, 0.0);
                arr.copy_to(&mut scratch);
                ring_cb.write_mono_f32(&scratch);
            }
        }
    }) as Box<dyn FnMut(MessageEvent)>);
    port.set_onmessage(Some(on_message.as_ref().unchecked_ref()));

    source
        .connect_with_audio_node(&worklet)
        .map_err(|err| map_web_error(&err))?;

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "WebAudio AudioContext sample rate is a positive integer in Hz"
    )]
    let sample_rate = context.sample_rate().max(8000.0) as u32;

    Ok(Box::new(WebCaptureHandle {
        format: StreamFormat {
            sample_rate,
            channels: 1,
        },
        ring,
        error_slot,
        stream: Some(stream),
        source: Some(source),
        worklet: Some(worklet),
        port: Some(port),
        context: Some(context),
        _on_message: Some(on_message),
    }))
}

struct WebPlaybackHandle {
    format: StreamFormat,
    ring: Arc<PlaybackRing>,
    error_slot: Rc<RefCell<Option<VoicePcmError>>>,
    worklet: Option<AudioWorkletNode>,
    port: Option<MessagePort>,
    context: Option<AudioContext>,
    sent_gen: RefCell<u64>,
    _on_message: Option<Closure<dyn FnMut(MessageEvent)>>,
}

impl PlaybackHandle for WebPlaybackHandle {
    fn format(&self) -> StreamFormat {
        self.format
    }

    fn ring(&self) -> Arc<PlaybackRing> {
        Arc::clone(&self.ring)
    }

    fn pump(&self) {
        let Some(port) = self.port.as_ref() else {
            return;
        };
        let mut scratch = [0.0_f32; WEB_PUMP_CHUNK_SAMPLES];
        loop {
            let (clear_gen, popped) = self.ring.pop_for_external_sink(&mut scratch);
            if let Some(new_gen) = clear_gen {
                let mut sent_gen = self.sent_gen.borrow_mut();
                if *sent_gen != new_gen {
                    *sent_gen = new_gen;
                    let msg = Object::new();
                    let _ = Reflect::set(
                        &msg,
                        &JsValue::from_str("type"),
                        &JsValue::from_str("clear"),
                    );
                    #[expect(
                        clippy::cast_precision_loss,
                        reason = "interrupt generation counter stays well below 2^53"
                    )]
                    let _ = Reflect::set(
                        &msg,
                        &JsValue::from_str("gen"),
                        &JsValue::from_f64(new_gen as f64),
                    );
                    let _ = port.post_message(&msg);
                }
                break;
            }
            if popped == 0 {
                break;
            }
            let array = Float32Array::from(&scratch[..popped]);
            let msg = Object::new();
            let _ = Reflect::set(&msg, &JsValue::from_str("type"), &JsValue::from_str("push"));
            #[expect(
                clippy::cast_precision_loss,
                reason = "interrupt generation counter stays well below 2^53"
            )]
            let _ = Reflect::set(
                &msg,
                &JsValue::from_str("gen"),
                &JsValue::from_f64(*self.sent_gen.borrow() as f64),
            );
            let _ = Reflect::set(&msg, &JsValue::from_str("samples"), &array);
            let _ = port.post_message(&msg);
        }
    }

    fn take_error(&self) -> Option<VoicePcmError> {
        self.error_slot.borrow_mut().take()
    }

    fn stop(&mut self) {
        let _ = self.ring.request_interrupt(0);
        self.pump();
        if let Some(port) = self.port.take() {
            port.set_onmessage(None);
        }
        self._on_message = None;
        if let Some(worklet) = self.worklet.take() {
            let _ = worklet.disconnect();
        }
        if let Some(context) = self.context.take() {
            let _ = context.close();
        }
    }
}

impl Drop for WebPlaybackHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

async fn open_web_playback() -> Result<Box<dyn PlaybackHandle>, VoicePcmError> {
    let options = AudioContextOptions::new();
    #[expect(clippy::cast_precision_loss, reason = "24000 Hz is exact in f32")]
    options.set_sample_rate(DEFAULT_PLAYBACK_RATE as f32);
    let context = AudioContext::new_with_context_options(&options)
        .or_else(|_| AudioContext::new())
        .map_err(|err| map_web_error(&err))?;

    if let Ok(resume_promise) = context.resume() {
        let _ = JsFuture::from(resume_promise).await;
    }

    let base_ctx: &BaseAudioContext = context.as_ref();
    load_worklet_module(base_ctx, PLAYBACK_WORKLET_SOURCE).await?;

    let node_options = AudioWorkletNodeOptions::new();
    node_options.set_channel_count(1);
    let worklet =
        AudioWorkletNode::new_with_options(base_ctx, "ait-playback-processor", &node_options)
            .map_err(|err| map_web_error(&err))?;
    let port = worklet.port().map_err(|err| map_web_error(&err))?;

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "WebAudio AudioContext sample rate is a positive integer in Hz"
    )]
    let sample_rate = context.sample_rate().max(8000.0) as u32;
    let initial_prebuffer = ms_to_samples(INITIAL_PREBUFFER_MS, sample_rate);
    let ring = Arc::new(PlaybackRing::with_capacity(
        PLAYBACK_RING_CAPACITY,
        initial_prebuffer,
    ));
    let error_slot: Rc<RefCell<Option<VoicePcmError>>> = Rc::new(RefCell::new(None));

    let ring_cb = Arc::clone(&ring);
    let on_message = Closure::wrap(Box::new(move |event: MessageEvent| {
        let data = event.data();
        let played = extract_u64(&data, "played");
        let discarded = extract_u64(&data, "discarded");
        let generation = extract_u64(&data, "gen");
        let rms = extract_f32(&data, "rms");
        ring_cb.record_external_progress(played, discarded, rms, generation);
    }) as Box<dyn FnMut(MessageEvent)>);
    port.set_onmessage(Some(on_message.as_ref().unchecked_ref()));

    worklet
        .connect_with_audio_node(&context.destination())
        .map_err(|err| map_web_error(&err))?;

    Ok(Box::new(WebPlaybackHandle {
        format: StreamFormat {
            sample_rate,
            channels: 1,
        },
        ring,
        error_slot,
        worklet: Some(worklet),
        port: Some(port),
        context: Some(context),
        sent_gen: RefCell::new(0),
        _on_message: Some(on_message),
    }))
}

fn extract_u64(obj: &JsValue, key: &str) -> u64 {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "AudioWorklet counters are non-negative integers within safe JS range"
    )]
    Reflect::get(obj, &JsValue::from_str(key))
        .ok()
        .and_then(|val| val.as_f64())
        .filter(|num| num.is_finite() && *num >= 0.0)
        .map_or(0, |num| num as u64)
}

fn extract_f32(obj: &JsValue, key: &str) -> f32 {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "RMS value in [0.0, 1.0] fits cleanly in f32"
    )]
    Reflect::get(obj, &JsValue::from_str(key))
        .ok()
        .and_then(|val| val.as_f64())
        .filter(|num| num.is_finite())
        .map_or(0.0, |num| (num as f32).clamp(0.0, 1.0))
}
