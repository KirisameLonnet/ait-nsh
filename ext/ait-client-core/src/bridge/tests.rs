use super::{
    Secret, TerminalChunk, TerminalFeedChannel, TerminalOutbound, main_link,
    register_terminal_feed, reset_bridge_for_tests, take_terminal_feed, unregister_terminal_feed,
};

#[test]
fn a_secret_says_nothing() {
    let secret = Secret::new("hunter2");
    assert_eq!(format!("{secret:?}"), "Secret(..)");
    assert_eq!(secret.expose(), "hunter2");
}

#[test]
fn an_unknown_host_has_no_link() {
    reset_bridge_for_tests();
    let error = main_link("nowhere", &[]).err().map(|error| error.code);
    assert_eq!(error.as_deref(), Some("core_unknown_host"));
}

#[tokio::test(start_paused = true)]
async fn one_emulator_holds_a_feed_and_the_pump_ends_with_it() {
    let channel = TerminalFeedChannel::new();
    register_terminal_feed("bridge-test".to_owned(), channel.clone());
    let mut feed = take_terminal_feed("bridge-test").expect("free");
    assert!(take_terminal_feed("bridge-test").is_none(), "claimed");
    channel.push_chunk(TerminalChunk::Exit);
    let mut chunks = Vec::new();
    feed.drain(&mut chunks);
    assert!(matches!(chunks.as_slice(), [TerminalChunk::Exit]));
    feed.write(b"a");
    feed.write(b"");
    assert_eq!(
        channel.next_outbound().await,
        Some(TerminalOutbound::Write(b"a".to_vec()))
    );
    drop(feed);
    assert!(take_terminal_feed("bridge-test").is_some(), "free again");
    unregister_terminal_feed("bridge-test");
    assert_eq!(channel.next_outbound().await, None);
}

#[tokio::test(start_paused = true)]
async fn queued_input_is_one_write_and_queued_sizes_their_last() {
    let channel = TerminalFeedChannel::new();
    register_terminal_feed("bridge-burst".to_owned(), channel.clone());
    let feed = take_terminal_feed("bridge-burst").expect("free");
    feed.write(b"ec");
    feed.write(b"ho");
    feed.resize(80, 24);
    feed.resize(90, 30);
    feed.write(b"\r");
    let size = TerminalOutbound::Resize { cols: 90, rows: 30 };
    for expected in [
        TerminalOutbound::Write(b"echo".to_vec()),
        size,
        TerminalOutbound::Write(b"\r".to_vec()),
    ] {
        assert_eq!(channel.next_outbound().await, Some(expected));
    }
    unregister_terminal_feed("bridge-burst");
}
