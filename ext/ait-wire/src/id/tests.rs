use super::*;

#[test]
fn accepts_what_a_daemon_accepts() {
    assert!(valid_id("r"));
    assert!(valid_id(&"x".repeat(MAX_ID_BYTES)));
    assert!(!valid_id(""));
    assert!(!valid_id(&"x".repeat(MAX_ID_BYTES + 1)));
    assert!(!valid_id("line\nbreak"));
    // The limit counts bytes, not characters.
    assert!(!valid_id(&"\u{56fe}".repeat(43)));
}

#[test]
fn new_ids_are_valid_and_differ() {
    let (first, second) = (new_id(), new_id());
    assert!(valid_id(&first));
    assert_ne!(first, second);
}
