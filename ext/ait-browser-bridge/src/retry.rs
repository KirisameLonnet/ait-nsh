//! When a failed attempt is worth another, and how long to wait before it.

use std::time::Duration;

use ait_client_core::CoreError;
use tokio::time::sleep;

const FIRST_DELAY: Duration = Duration::from_millis(250);
const LONGEST_DELAY: Duration = Duration::from_secs(8);

/// Whether an attempt may work later without anything being changed. A lost answer counts: the
/// attempts of this crate (connecting, registering) are safe to repeat.
pub(crate) fn is_transient(error: &CoreError) -> bool {
    error.retryable || matches!(error.code.as_str(), "core_timeout" | "core_connection_lost")
}

/// Waits that double up to a limit.
#[derive(Debug)]
pub(crate) struct Backoff(Duration);

impl Backoff {
    /// Starts with the shortest wait.
    pub(crate) const fn new() -> Self {
        Self(FIRST_DELAY)
    }

    /// Waits before the next attempt.
    pub(crate) async fn wait(&mut self) {
        let delay = self.0;
        self.0 = (delay * 2).min(LONGEST_DELAY);
        sleep(delay).await;
    }
}

#[cfg(test)]
mod tests;
