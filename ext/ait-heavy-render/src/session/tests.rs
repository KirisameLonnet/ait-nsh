use std::{
    collections::VecDeque,
    future::Future,
    pin::Pin,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    task::{Context, Poll, Wake, Waker},
};

use ait_client_core::bridge::{TerminalChunk, TerminalFeed};

use super::{FeedWakeSignal, PointerDownOutcome, TerminalSession, lookup_bridge};

struct MockFeedState {
    incoming: VecDeque<TerminalChunk>,
    written: Vec<Vec<u8>>,
    resizes: Vec<(u16, u16)>,
    wake: Option<Box<dyn Fn() + Send + Sync>>,
}

struct MockTerminalFeed {
    state: Arc<Mutex<MockFeedState>>,
}

impl MockTerminalFeed {
    fn new() -> (Self, Arc<Mutex<MockFeedState>>) {
        let state = Arc::new(Mutex::new(MockFeedState {
            incoming: VecDeque::new(),
            written: Vec::new(),
            resizes: Vec::new(),
            wake: None,
        }));
        (
            Self {
                state: Arc::clone(&state),
            },
            state,
        )
    }

    fn push_chunk(state: &Arc<Mutex<MockFeedState>>, chunk: TerminalChunk) {
        if let Ok(mut guard) = state.lock() {
            guard.incoming.push_back(chunk);
            if let Some(wake) = guard.wake.as_ref() {
                wake();
            }
        }
    }
}

impl TerminalFeed for MockTerminalFeed {
    fn drain(&mut self, into: &mut Vec<TerminalChunk>) {
        if let Ok(mut guard) = self.state.lock() {
            into.extend(guard.incoming.drain(..));
        }
    }

    fn on_ready(&mut self, wake: Box<dyn Fn() + Send + Sync>) {
        if let Ok(mut guard) = self.state.lock() {
            guard.wake = Some(wake);
        }
    }

    fn write(&self, bytes: &[u8]) {
        if let Ok(mut guard) = self.state.lock() {
            guard.written.push(bytes.to_vec());
        }
    }

    fn resize(&self, cols: u16, rows: u16) {
        if let Ok(mut guard) = self.state.lock() {
            guard.resizes.push((cols, rows));
        }
    }
}

struct CountWaker(AtomicUsize);

impl Wake for CountWaker {
    fn wake(self: Arc<Self>) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }
}

#[test]
fn session_drains_feed_replies_dsr_and_enforces_read_only() {
    let mut session = TerminalSession::new(200, 13.0, 1.35);
    let session_id = session.session_id();
    assert!(lookup_bridge(session_id).is_some());

    let (feed, state) = MockTerminalFeed::new();
    let wake_hits = Arc::new(AtomicUsize::new(0));
    let wake_hits_cb = Arc::clone(&wake_hits);

    let initial = session.attach_feed(Box::new(feed), move || {
        wake_hits_cb.fetch_add(1, Ordering::Relaxed);
    });
    assert!(initial.chunks.is_empty());

    // Push reset + styled text + title + bell + OSC 8 link + bracketed paste + DSR query.
    MockTerminalFeed::push_chunk(&state, TerminalChunk::Reset { cols: 40, rows: 6 });
    MockTerminalFeed::push_chunk(
        &state,
        TerminalChunk::Bytes(
            b"\x1b]2;Build Log\x07\x07\x1b[?2004h\x1b[?1hhello world\r\n\x1b]8;;https://ait.dev\x1b\\open\x1b]8;;\x1b\\\x1b[6n".to_vec(),
        ),
    );
    assert_eq!(wake_hits.load(Ordering::Relaxed), 2);

    let drained = session.drain_feed();
    assert_eq!(drained.titles, vec!["Build Log".to_owned()]);
    assert_eq!(drained.bells, 1);
    assert!(session.text().contains("hello world"));

    // DSR reply must have been sent back to PTY automatically.
    {
        let guard = state.lock().expect("mock lock");
        assert!(
            guard.written.iter().any(|b| b == b"\x1b[2;5R"),
            "expected DSR reply, got {:?}",
            guard.written
        );
    }

    // Normal mode writes keys and bracketed paste.
    assert!(session.send_key("up"));
    session.paste("abc");
    {
        let guard = state.lock().expect("mock lock");
        assert!(guard.written.iter().any(|b| b == b"\x1bOA"));
        assert!(
            guard
                .written
                .iter()
                .any(|b| b.starts_with(b"\x1b[200~") && b.ends_with(b"\x1b[201~"))
        );
    }

    // Read-only mode drops all user input, paste, and key-bar writes.
    let before_count = state.lock().expect("mock lock").written.len();
    session.set_read_only(true);
    assert!(!session.send_key("ctrl+c"));
    session.paste("blocked");
    session.send_text("blocked");
    let after_count = state.lock().expect("mock lock").written.len();
    assert_eq!(before_count, after_count);

    // Modifier-click on OSC 8 link emits Link outcome.
    assert_eq!(
        session.pointer_down(1, 1, true),
        PointerDownOutcome::Link("https://ait.dev".to_owned())
    );

    // Drag selection and find/select_all/clear APIs.
    let _ = session.pointer_down(0, 0, false);
    let sel = session.pointer_move(4, 0);
    assert_eq!(sel.as_deref(), Some("hello"));
    assert_eq!(session.selection(), "hello");
    session.pointer_up();

    assert_eq!(session.find("world", false), 1);
    let all_sel = session.select_all();
    assert!(
        all_sel
            .as_deref()
            .is_some_and(|s| s.contains("hello world"))
    );

    let _ = session.clear();
    assert!(session.text().is_empty());
    assert!(session.selection().is_empty());

    drop(session);
    assert!(lookup_bridge(session_id).is_none());
}

#[test]
fn feed_wake_signal_wakes_pending_future_and_handles_close() {
    let signal = FeedWakeSignal::new();
    let count_waker = Arc::new(CountWaker(AtomicUsize::new(0)));
    let waker = Waker::from(Arc::clone(&count_waker));
    let mut cx = Context::from_waker(&waker);

    let mut fut = Box::pin(signal.next_ready());
    assert_eq!(Pin::as_mut(&mut fut).poll(&mut cx), Poll::Pending);

    signal.notify();
    assert_eq!(count_waker.0.load(Ordering::Relaxed), 1);
    assert_eq!(Pin::as_mut(&mut fut).poll(&mut cx), Poll::Ready(true));

    let mut close_fut = Box::pin(signal.next_ready());
    assert_eq!(Pin::as_mut(&mut close_fut).poll(&mut cx), Poll::Pending);
    signal.close();
    assert_eq!(
        Pin::as_mut(&mut close_fut).poll(&mut cx),
        Poll::Ready(false)
    );
}

#[test]
fn a_mirrored_session_answers_no_query_and_ctrl_applies_to_one_character() {
    let (feed, state) = MockTerminalFeed::new();
    let mut session = TerminalSession::new(100, 13.0, 1.35);
    session.set_mirrored(true);
    session.attach_feed(Box::new(feed), || {});
    MockTerminalFeed::push_chunk(&state, TerminalChunk::Bytes(b"\x1b[6n".to_vec()));
    session.drain_feed();

    session.set_ctrl(true);
    session.send_text("c");
    session.send_text("c");

    let written = state.lock().expect("feed state").written.clone();
    assert_eq!(written, [b"\x03".to_vec(), b"c".to_vec()]);
    assert!(!session.ctrl_armed());
}

#[test]
fn same_cell_jitter_on_empty_space_leaves_no_selection() {
    let (feed, state) = MockTerminalFeed::new();
    let mut session = TerminalSession::new(100, 13.0, 1.35);
    session.attach_feed(Box::new(feed), || {});
    MockTerminalFeed::push_chunk(&state, TerminalChunk::Bytes(b"hello world".to_vec()));
    session.drain_feed();

    let _ = session.pointer_down(10, 5, false);
    assert_eq!(session.pointer_move(10, 5), None);
    assert!(session.selection().is_empty());
    // Moving across cells begins a real drag selection.
    let _ = session.pointer_down(0, 0, false);
    assert_eq!(session.pointer_move(4, 0).as_deref(), Some("hello"));
    session.pointer_up();
}
