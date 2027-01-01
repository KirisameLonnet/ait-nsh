//! Error types and contract failure mapping for `ait-voice-pcm`.

use ait_client_core::CoreError;
use nsh_core::prelude::JsError;
use thiserror::Error;

use crate::VoiceFailure;

/// Internal error type for audio capture, resampling, playback, and wire transport.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub(crate) enum VoicePcmError {
    /// The operating system or user denied microphone access.
    #[error("microphone permission denied: {0}")]
    MicrophoneDenied(String),

    /// An active audio device disappeared or invalidated its stream.
    #[error("audio device lost: {0}")]
    DeviceLost(String),

    /// No audio input or output device is available on this platform.
    #[error("audio device unavailable: {0}")]
    DeviceUnavailable(String),

    /// The connection to the daemon dropped or could not be reached.
    #[error("voice connection lost: {0}")]
    ConnectionLost(String),

    /// The daemon rejected a voice or dictation operation.
    #[error("{message}")]
    HostRejected {
        /// Stable host reason code.
        code: String,
        /// Human-readable explanation.
        message: String,
        /// Whether retrying may succeed.
        retryable: bool,
    },

    /// An audio chunk declared an unsupported wire format.
    #[error("unsupported audio format: {0}")]
    UnsupportedFormat(String),

    /// Audio bytes were malformed (e.g. odd byte count for PCM16 or corrupt WAV header).
    #[error("invalid audio payload: {0}")]
    InvalidAudio(String),

    /// The resampler could not initialize or process frames.
    #[error("resampler error: {0}")]
    Resampler(String),

    /// A recording or queue exceeded its protocol memory or chunk budget.
    #[error("audio buffer capacity exceeded: {0}")]
    CapacityExceeded(String),

    /// An operation was invoked while the session was not in a compatible state.
    #[error("session not ready: {0}")]
    NotReady(String),

    /// The dictation or voice operation was canceled.
    #[error("operation canceled")]
    Canceled,

    /// An operation exceeded its deadline.
    #[error("operation timed out: {0}")]
    Timeout(String),
}

impl VoicePcmError {
    /// Stable error code exposed to TSX and `VoiceFailure`.
    pub(crate) fn code(&self) -> &str {
        match self {
            Self::MicrophoneDenied(_) => "microphone_denied",
            Self::DeviceLost(_) => "device_lost",
            Self::DeviceUnavailable(_) => "device_unavailable",
            Self::ConnectionLost(_) => "connection_lost",
            Self::HostRejected { code, .. } => code.as_str(),
            Self::UnsupportedFormat(_) => "unsupported_format",
            Self::InvalidAudio(_) => "invalid_audio",
            Self::Resampler(_) => "resampler_error",
            Self::CapacityExceeded(_) => "capacity_exceeded",
            Self::NotReady(_) => "not_ready",
            Self::Canceled => "canceled",
            Self::Timeout(_) => "timeout",
        }
    }

    /// Whether retrying the operation may succeed.
    pub(crate) fn retryable(&self) -> bool {
        match self {
            Self::DeviceLost(_)
            | Self::ConnectionLost(_)
            | Self::NotReady(_)
            | Self::Timeout(_) => true,
            Self::HostRejected { retryable, .. } => *retryable,
            Self::MicrophoneDenied(_)
            | Self::DeviceUnavailable(_)
            | Self::UnsupportedFormat(_)
            | Self::InvalidAudio(_)
            | Self::Resampler(_)
            | Self::CapacityExceeded(_)
            | Self::Canceled => false,
        }
    }

    /// Converts this error into the TSX-facing [`VoiceFailure`] view struct.
    pub(crate) fn to_failure(&self) -> VoiceFailure {
        VoiceFailure {
            code: self.code().to_owned(),
            message: self.to_string(),
            retryable: self.retryable(),
        }
    }

    /// Converts this error into a [`JsError`] carrying `code` and `retryable` properties.
    pub(crate) fn to_js_error(&self) -> JsError {
        JsError::Error(self.to_string())
            .with_code(self.code())
            .with("retryable", self.retryable())
    }
}

impl From<CoreError> for VoicePcmError {
    fn from(error: CoreError) -> Self {
        if error.code == "core_offline" || error.code == "connection_lost" {
            Self::ConnectionLost(error.message)
        } else if error.code == "timeout" {
            Self::Timeout(error.message)
        } else {
            Self::HostRejected {
                code: error.code,
                message: error.message,
                retryable: error.retryable,
            }
        }
    }
}
