//! Errors as TSX sees them: a stable `code`, a message, and whether trying again may help.

use ait_client_core::CoreError;
use nsh_core::prelude::JsError;

/// An argument is not valid.
pub(crate) const INVALID_INPUT: &str = "core_invalid_input";
/// This platform or this host cannot do it.
pub(crate) const UNSUPPORTED: &str = "core_unsupported";
/// The core does not know the host.
pub(crate) const UNKNOWN_HOST: &str = "core_unknown_host";

/// An error that trying again does not change.
pub(crate) fn permanent(code: &str, message: impl Into<String>) -> CoreError {
    CoreError {
        code: code.to_owned(),
        message: message.into(),
        retryable: false,
    }
}

/// The `Error` a call throws or rejects with.
pub(crate) fn to_js(error: CoreError) -> JsError {
    JsError::Error(error.message)
        .with_code(&error.code)
        .with("retryable", error.retryable)
}

#[cfg(test)]
mod tests;
