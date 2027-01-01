//! What to do when a request was refused or its answer did not come.
//!
//! A write is never sent twice by itself: after a lost connection nobody knows whether it took
//! effect. Only two repeats are safe. A busy daemon refuses a request before it does anything, so
//! that one may be sent again. A query may be asked again after its connection was lost, because
//! whatever it opened there, such as a subscription, ended with it. After a timeout that is still
//! open, so a repeat would open a second one.

use std::time::Duration;

use crate::envelope::{ErrorCode, ErrorReply};
use crate::methods::MethodSpec;

/// The most times a refused request is sent again.
pub const MAX_ADMISSION_RETRIES: u32 = 5;
/// The wait before the first repeat; each further one doubles it.
pub const ADMISSION_BACKOFF: Duration = Duration::from_millis(100);

/// How a request failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure<'a> {
    /// The daemon answered with an error.
    Refused(&'a ErrorReply),
    /// The connection ended while the request was waiting.
    ConnectionLost,
    /// No answer came in time.
    TimedOut,
}

/// What to do about a failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    /// Send the same request again after this wait.
    RetryAfter(Duration),
    /// Nothing at the daemon outlived the connection: ask again on the next one.
    AskAgain,
    /// The request may have taken effect or still run. Do not send it again by itself: look up its
    /// outcome, or let the user decide.
    OutcomeUnknown,
    /// The daemon refused; pass the error on.
    Fail,
}

/// Decides about a failed request that was already repeated `retries` times.
#[must_use]
pub fn decide(spec: &MethodSpec, failure: Failure<'_>, retries: u32) -> Decision {
    match failure {
        Failure::Refused(error) => {
            let busy = error.retryable && error.code == ErrorCode::RESOURCE_EXHAUSTED;
            if busy && spec.retries_admission() && retries < MAX_ADMISSION_RETRIES {
                Decision::RetryAfter(ADMISSION_BACKOFF * 2_u32.pow(retries))
            } else {
                Decision::Fail
            }
        }
        Failure::ConnectionLost if spec.replay_safe() => Decision::AskAgain,
        Failure::ConnectionLost | Failure::TimedOut => Decision::OutcomeUnknown,
    }
}

#[cfg(test)]
mod tests;
