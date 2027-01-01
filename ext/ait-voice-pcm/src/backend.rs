//! Platform audio backend traits (`AudioBackend`, `CaptureHandle`, `PlaybackHandle`).

use std::rc::Rc;
use std::sync::Arc;

use ait_client_core::bridge::LocalFuture;

use crate::MicrophonePermission;
use crate::error::VoicePcmError;
use crate::ring::{CaptureRing, PlaybackRing};

/// Sample rate and channel layout reported by an opened audio device stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StreamFormat {
    /// Device hardware sample rate in Hz (e.g. 44100, 48000, 16000, 24000).
    pub(crate) sample_rate: u32,
    /// Interleaved hardware channel count (1 = mono, 2 = stereo, etc.).
    pub(crate) channels: u16,
}

/// Active microphone capture stream.
pub(crate) trait CaptureHandle {
    /// Hardware stream format.
    fn format(&self) -> StreamFormat;

    /// Lock-free capture ring populated by the audio callback.
    fn ring(&self) -> Arc<CaptureRing>;

    /// Takes any fatal device/permission error reported asynchronously by the stream.
    fn take_error(&self) -> Option<VoicePcmError>;

    /// Stops and releases the underlying audio input stream.
    fn stop(&mut self);
}

/// Active speaker playback stream.
pub(crate) trait PlaybackHandle {
    /// Hardware stream format.
    fn format(&self) -> StreamFormat;

    /// Lock-free playback ring drained by the audio callback.
    fn ring(&self) -> Arc<PlaybackRing>;

    /// Pumps queued samples into external audio sinks (used on `WebAudio`; no-op on native `cpal`).
    fn pump(&self) {}

    /// Takes any fatal device error reported asynchronously by the stream.
    fn take_error(&self) -> Option<VoicePcmError>;

    /// Immediately silences and releases the underlying audio output stream.
    fn stop(&mut self);
}

/// Abstract audio I/O backend implemented by `cpal` on native, `WebAudio` on `wasm32`, and
/// deterministic synthetic streams in headless tests.
pub(crate) trait AudioBackend {
    /// Whether this backend supports PCM capture and playback on the current platform.
    fn is_supported(&self) -> bool;

    /// Queries the current microphone permission state without prompting when possible.
    fn permission(&self) -> LocalFuture<'static, MicrophonePermission>;

    /// Requests microphone access from the user or OS.
    fn request_permission(&self) -> LocalFuture<'static, MicrophonePermission>;

    /// Opens the default microphone input stream.
    fn open_capture(&self) -> LocalFuture<'static, Result<Box<dyn CaptureHandle>, VoicePcmError>>;

    /// Opens the default speaker output stream.
    fn open_playback(&self)
    -> LocalFuture<'static, Result<Box<dyn PlaybackHandle>, VoicePcmError>>;
}

/// Returns the default platform [`AudioBackend`] (`cpal` on native, `WebAudio` on `wasm32`).
pub(crate) fn platform_backend() -> Rc<dyn AudioBackend> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        Rc::new(crate::native_audio::CpalBackend)
    }
    #[cfg(target_arch = "wasm32")]
    {
        Rc::new(crate::web_audio::WebAudioBackend)
    }
}
