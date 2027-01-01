use ait_client_core::CoreError;
use tokio::time::Instant;

use super::{Backoff, LONGEST_DELAY, is_transient};

fn error(code: &str, retryable: bool) -> CoreError {
    CoreError {
        code: code.to_owned(),
        message: String::new(),
        retryable,
    }
}

#[test]
fn a_refusal_is_final_and_a_lost_answer_is_not() {
    assert!(is_transient(&error("core_offline", true)));
    assert!(is_transient(&error("core_timeout", false)));
    assert!(is_transient(&error("core_connection_lost", false)));
    assert!(!is_transient(&error("core_unsupported", false)));
}

#[tokio::test(start_paused = true)]
async fn waits_double_up_to_the_limit() {
    let mut backoff = Backoff::new();
    let mut waits = Vec::new();
    for _ in 0..7 {
        let started = Instant::now();
        backoff.wait().await;
        waits.push(started.elapsed().as_millis());
    }

    assert_eq!(waits, [250, 500, 1000, 2000, 4000, 8000, 8000]);
    assert_eq!(u128::from(LONGEST_DELAY.as_secs()) * 1000, waits[6]);
}
