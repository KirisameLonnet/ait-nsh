use std::time::Duration;

use super::{
    ParsedUrl, base64_decode, base64_encode, format_rfc3339, parse_rfc3339_ms, percent_decode,
    percent_encode, sha256, sha256_portable, sleep, timeout,
};

#[test]
fn times_and_encodings_round_trip() {
    let at = 1_767_225_600_000.0;
    assert_eq!(parse_rfc3339_ms(&format_rfc3339(at)), Some(at));
    assert_eq!(
        base64_decode(&base64_encode(b"ait\x00\xff")),
        Some(b"ait\x00\xff".to_vec())
    );
    assert_eq!(
        percent_decode(&percent_encode("a b/c")).as_deref(),
        Some("a b/c")
    );
    let url = ParsedUrl::parse("ws://127.0.0.1:1/v1/ws").expect("a url");
    assert!(url.is_loopback());
}

#[test]
fn the_portable_digest_matches_the_native_one() {
    for data in [&b""[..], &[7; 200]] {
        assert_eq!(sha256_portable(data), sha256(data));
    }
}

#[tokio::test(start_paused = true)]
async fn the_timer_ends_a_future_that_does_not() {
    let never = std::future::pending::<()>();
    assert!(timeout(Duration::from_secs(5), never).await.is_err());
    let soon = sleep(Duration::from_secs(1)); // virtual time
    assert!(timeout(Duration::from_secs(5), soon).await.is_ok());
}
