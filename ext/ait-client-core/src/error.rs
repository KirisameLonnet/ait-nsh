//! Construction and conversion helpers for [`CoreError`].

use ait_wire::envelope::ErrorReply;
use nsh_core::prelude::JsError;
use serde_json::Value;

use crate::CoreError;

impl CoreError {
    /// Creates an error with an explicit code, human message, and retryability flag.
    #[must_use]
    pub fn new(code: impl Into<String>, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable,
        }
    }

    /// The core has not been started yet.
    #[must_use]
    pub fn not_started() -> Self {
        Self::new("core_not_started", "Core has not been started.", false)
    }

    /// No host with the given `server_id` is registered.
    #[must_use]
    pub fn unknown_host(server_id: &str) -> Self {
        Self::new(
            "core_unknown_host",
            format!("Unknown host `{server_id}`."),
            false,
        )
    }

    /// The host is currently offline; the request was never sent.
    #[must_use]
    pub fn offline(message: impl Into<String>) -> Self {
        Self::new("core_offline", message, true)
    }

    /// The connection broke while the request was in flight; outcome is unknown.
    #[must_use]
    pub fn connection_lost(message: impl Into<String>) -> Self {
        Self::new("core_connection_lost", message, false)
    }

    /// Waiting for an answer timed out; outcome is unknown.
    #[must_use]
    pub fn timeout(message: impl Into<String>) -> Self {
        Self::new("core_timeout", message, false)
    }

    /// The connected host does not implement the requested method or feature.
    #[must_use]
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new("core_unsupported", message, false)
    }

    /// This platform does not support the requested host transport.
    #[must_use]
    pub fn unsupported_transport(message: impl Into<String>) -> Self {
        Self::new("core_unsupported_transport", message, false)
    }

    /// The session or share is read-only.
    #[must_use]
    pub fn read_only(message: impl Into<String>) -> Self {
        Self::new("core_read_only", message, false)
    }

    /// Caller-supplied parameters are invalid.
    #[must_use]
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new("core_invalid_input", message, false)
    }

    /// Theme JSON could not be parsed or validated.
    #[must_use]
    pub fn theme_invalid(message: impl Into<String>) -> Self {
        Self::new("core_theme_invalid", message, false)
    }

    /// The platform key store is unavailable.
    #[must_use]
    pub fn secret_store_unavailable(message: impl Into<String>) -> Self {
        Self::new("core_secret_store_unavailable", message, true)
    }

    /// Converts a daemon wire error reply into a [`CoreError`].
    #[must_use]
    pub fn from_wire(reply: &ErrorReply) -> Self {
        Self {
            code: reply.code.as_str().to_owned(),
            message: reply.message.clone(),
            retryable: reply.retryable,
        }
    }

    /// Converts this error into an NSH [`JsError`] carrying `code` and `retryable`.
    #[must_use]
    pub fn into_js_error(self) -> JsError {
        JsError::Error(self.message)
            .with_code(&self.code)
            .with("retryable", self.retryable)
    }

    /// Converts this error into an NSH [`JsError`] with an attached `details` payload.
    #[must_use]
    pub fn into_js_error_with_details(self, details: Value) -> JsError {
        self.into_js_error().with("details", details)
    }
}

impl std::fmt::Display for CoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for CoreError {}

impl From<CoreError> for JsError {
    fn from(value: CoreError) -> Self {
        value.into_js_error()
    }
}
