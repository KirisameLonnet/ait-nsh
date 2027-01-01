//! Identifiers a daemon accepts: request ids, client ids and capability names.

use uuid::Uuid;

/// The most bytes an identifier may have.
pub const MAX_ID_BYTES: usize = 128;

/// Whether a daemon accepts `value` as an identifier: not empty, at most [`MAX_ID_BYTES`] bytes
/// and free of control characters.
#[must_use]
pub fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= MAX_ID_BYTES && !value.chars().any(char::is_control)
}

/// A new random identifier, for a request or an idempotency key.
#[must_use]
pub fn new_id() -> String {
    Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests;
