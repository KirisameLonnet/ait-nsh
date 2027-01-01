use std::time::Duration;

use super::{EndpointCandidate, EndpointSelector, ReconnectBackoff};

#[test]
fn backoff_doubles_to_a_cap() {
    let mut backoff = ReconnectBackoff::new();
    let delays: Vec<u64> = (0..7)
        .map(|_| u64::try_from(backoff.next_delay().as_millis()).unwrap_or(0))
        .collect();
    assert_eq!(delays, [1500, 3000, 6000, 12_000, 24_000, 30_000, 30_000]);
    backoff.reset();
    assert_eq!(backoff.next_delay(), Duration::from_millis(1500));
}

fn way(id: &str, is_local: bool, latency_ms: u32) -> EndpointCandidate {
    EndpointCandidate {
        connection_id: id.to_owned(),
        is_local,
        online: true,
        latency_ms: Some(latency_ms),
    }
}

#[test]
fn a_faster_way_must_win_three_times() {
    let mut selector = EndpointSelector::new();
    let slow = way("slow", false, 200);
    assert_eq!(
        selector.evaluate(std::slice::from_ref(&slow)),
        Some("slow".to_owned())
    );
    let both = [slow, way("fast", false, 20)];
    assert_eq!(selector.evaluate(&both), None);
    assert_eq!(selector.evaluate(&both), None);
    assert_eq!(selector.evaluate(&both), Some("fast".to_owned()));
    let local = [way("fast", false, 20), way("local", true, 900)];
    assert_eq!(selector.evaluate(&local), Some("local".to_owned()));
}
