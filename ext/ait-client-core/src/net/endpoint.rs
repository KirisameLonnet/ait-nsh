//! Reconnect backoff schedule and multi-endpoint latency-hysteresis selector.

use std::collections::HashMap;
use std::time::Duration;

/// Initial reconnect delay after a failed attempt (1500 ms).
pub(crate) const INITIAL_RECONNECT_MS: u64 = 1_500;
/// Maximum reconnect delay (30 seconds).
pub(crate) const MAX_RECONNECT_MS: u64 = 30_000;
/// Minimum latency advantage (ms) required before considering switching active endpoints.
pub(crate) const LATENCY_HYSTERESIS_MS: u32 = 40;
/// Consecutive faster measurements required before switching active endpoints.
pub(crate) const LATENCY_CONSECUTIVE_WINS: u32 = 3;

/// Exponential reconnect backoff (1.5 s -> 3 s -> 6 s -> 12 s -> 24 s -> 30 s cap).
#[derive(Debug, Clone, Default)]
pub(crate) struct ReconnectBackoff {
    failures: u32,
}

impl ReconnectBackoff {
    /// Creates a fresh backoff tracker.
    #[must_use]
    pub(crate) const fn new() -> Self {
        Self { failures: 0 }
    }

    /// Resets the failure counter after a successful handshake.
    pub(crate) fn reset(&mut self) {
        self.failures = 0;
    }

    /// Returns the next delay and advances the failure counter.
    #[must_use]
    pub(crate) fn next_delay(&mut self) -> Duration {
        let shift = self.failures.min(5);
        self.failures = self.failures.saturating_add(1);
        let ms = INITIAL_RECONNECT_MS
            .saturating_mul(1_u64 << shift)
            .min(MAX_RECONNECT_MS);
        Duration::from_millis(ms)
    }

    /// Current failure count.
    #[must_use]
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    pub(crate) const fn failures(&self) -> u32 {
        self.failures
    }
}

/// Candidate endpoint metrics for hysteresis-based active connection selection.
#[derive(Debug, Clone)]
pub(crate) struct EndpointCandidate {
    /// Unique connection identifier.
    pub connection_id: String,
    /// Local loopback / Unix / pipe endpoints always win over remote endpoints when online.
    pub is_local: bool,
    /// Whether this endpoint is currently reachable.
    pub online: bool,
    /// Last measured round-trip latency in milliseconds.
    pub latency_ms: Option<u32>,
}

/// Selects the active connection for a multi-endpoint host while resisting single-sample jitter.
///
/// Rules:
/// - Any online local endpoint is preferred immediately over a non-local endpoint.
/// - Otherwise, an online candidate replaces the current online endpoint only after beating its
///   latency by at least [`LATENCY_HYSTERESIS_MS`] (40 ms) for [`LATENCY_CONSECUTIVE_WINS`] (3)
///   consecutive observations.
#[derive(Debug, Default)]
pub(crate) struct EndpointSelector {
    active_id: Option<String>,
    streak: HashMap<String, u32>,
}

impl EndpointSelector {
    /// Creates an empty selector.
    #[must_use]
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Currently chosen connection id.
    #[must_use]
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    pub(crate) fn active_id(&self) -> Option<&str> {
        self.active_id.as_deref()
    }

    /// Evaluates current candidates and returns `Some(new_connection_id)` if the active endpoint
    /// changed.
    pub(crate) fn evaluate(&mut self, candidates: &[EndpointCandidate]) -> Option<String> {
        let current = self
            .active_id
            .as_deref()
            .and_then(|id| candidates.iter().find(|c| c.connection_id == id));

        // If no active endpoint or current is offline, pick best online candidate immediately
        // (local first, then lowest latency).
        if current.is_none_or(|c| !c.online) {
            let best = candidates
                .iter()
                .filter(|c| c.online)
                .min_by_key(|c| (!c.is_local, c.latency_ms.unwrap_or(u32::MAX)))?;
            self.streak.clear();
            self.active_id = Some(best.connection_id.clone());
            return self.active_id.clone();
        }

        let current = current?;

        // An online local endpoint always beats a remote active endpoint.
        if !current.is_local
            && let Some(local) = candidates.iter().find(|c| c.online && c.is_local)
        {
            self.streak.clear();
            self.active_id = Some(local.connection_id.clone());
            return self.active_id.clone();
        }

        let current_lat = current.latency_ms?;

        let mut switched: Option<String> = None;
        for cand in candidates {
            if cand.connection_id == current.connection_id {
                continue;
            }
            if !cand.online || (current.is_local && !cand.is_local) {
                self.streak.remove(&cand.connection_id);
                continue;
            }
            let faster = cand
                .latency_ms
                .is_some_and(|lat| lat.saturating_add(LATENCY_HYSTERESIS_MS) <= current_lat);
            if faster {
                let count = self.streak.entry(cand.connection_id.clone()).or_insert(0);
                *count += 1;
                if *count >= LATENCY_CONSECUTIVE_WINS && switched.is_none() {
                    switched = Some(cand.connection_id.clone());
                }
            } else {
                self.streak.remove(&cand.connection_id);
            }
        }

        if let Some(next_id) = switched {
            self.streak.clear();
            self.active_id = Some(next_id.clone());
            return Some(next_id);
        }
        None
    }
}

#[cfg(test)]
mod tests;
