use std::{cell::RefCell, rc::Rc, time::Instant};

use ait_client_core::bridge::{TerminalChunk, TerminalFeed};
use nsh_core::{
    ApproxTextEngine, Core, JsonValue,
    element::{Component, Point, Points, Root, Scope, Size, WheelDelta},
    prelude::*,
};

use super::{InputSinkState, wheel_delta_lines};
use crate::session::TerminalSession;

#[test]
fn input_sink_forwards_deltas_handles_ime_and_never_replays_after_reset() {
    let mut sink = InputSinkState::default();
    assert_eq!(sink.on_change("ls"), "ls");
    assert_eq!(sink.on_change("ls -la"), " -la");

    // Clearing resets the input buffer without emitting spurious backspaces or replaying history.
    sink.clearing = Some(sink.sent.len());
    assert_eq!(sink.on_change(""), "");
    assert_eq!(sink.on_change("pwd"), "pwd");

    // Software-keyboard backspace emits DEL (0x7f).
    assert_eq!(sink.on_change("pw"), "\u{7f}");

    // IME composition buffers intermediate text until composition ends.
    assert_eq!(sink.on_composition(true), "");
    assert_eq!(sink.on_change("pwni"), "");
    assert_eq!(sink.on_change("pw你"), "");
    assert_eq!(sink.on_composition(false), "你");

    // Replaced text is rubbed out first.
    assert_eq!(sink.on_change("px"), "\u{7f}\u{7f}x");
}

#[test]
fn input_sink_keeps_what_is_typed_right_after_enter() {
    let cleared = |text: &str| {
        let mut sink = InputSinkState::default();
        sink.on_change(text);
        sink.clearing = Some(text.len());
        sink
    };
    // The clear and the next key arrive as one change.
    assert_eq!(cleared("ls").on_change("x"), "x");
    assert_eq!(cleared("ls").on_change("l"), "l");

    // A key that lands before the clear is sent once.
    let mut sink = cleared("ls");
    assert_eq!(sink.on_change("lsx"), "x");
    assert_eq!(sink.on_change("x"), "");
    assert_eq!(sink.on_change("xy"), "y");
}

#[test]
fn wheel_delta_lines_preserves_scrollback_sign_convention() {
    // Negative y scrolls up into scrollback; positive y scrolls down toward the live bottom.
    assert_eq!(
        wheel_delta_lines(WheelDelta::Lines(Point { x: 0.0, y: -3.0 })),
        -3
    );
    assert_eq!(
        wheel_delta_lines(WheelDelta::Lines(Point { x: 0.0, y: 4.0 })),
        4
    );
    assert_eq!(
        wheel_delta_lines(WheelDelta::Points(Point {
            x: Points(0.0),
            y: Points(-36.0),
        })),
        -2
    );
    assert_eq!(
        wheel_delta_lines(WheelDelta::Points(Point {
            x: Points(0.0),
            y: Points(54.0),
        })),
        3
    );
}

#[derive(Clone, Copy)]
enum TextLayerMode {
    None,
    EveryRev,
    OnSettle,
}

struct BenchFeed {
    chunk: std::sync::Arc<std::sync::Mutex<Vec<TerminalChunk>>>,
}

impl TerminalFeed for BenchFeed {
    fn drain(&mut self, into: &mut Vec<TerminalChunk>) {
        if let Ok(mut guard) = self.chunk.lock() {
            into.extend(guard.drain(..));
        }
    }

    fn on_ready(&mut self, _wake: Box<dyn Fn() + Send + Sync>) {}
    fn write(&self, _bytes: &[u8]) {}
    fn resize(&self, _cols: u16, _rows: u16) {}
}

struct BenchSlot {
    mode: TextLayerMode,
    session: Rc<RefCell<TerminalSession>>,
}

thread_local! {
    static BENCH_SLOT: RefCell<Option<BenchSlot>> = const { RefCell::new(None) };
}

struct BenchView;

impl Component for BenchView {
    type Props = ();
    type Event = NoEvent;

    fn view((): (), _cx: Scope<NoEvent>) -> impl IntoElement {
        let rev = signal(0u64);
        let text_rev = signal(0u64);
        let (mode, session) = BENCH_SLOT.with(|slot| {
            let borrow = slot.borrow();
            let entry = borrow.as_ref().expect("bench slot initialized");
            (entry.mode, Rc::clone(&entry.session))
        });

        let drain_session = Rc::clone(&session);
        let settle_session = Rc::clone(&session);
        let mut container = view()
            .relative()
            .flex_1()
            .w_full()
            .h_full()
            // Press drains one queued chunk and bumps `rev`; Focus settles `text_rev`.
            .on_press(move |_: &PressEvent| {
                let _ = drain_session.borrow_mut().drain_feed();
                rev.set(drain_session.borrow().revision());
            })
            .on_focus(move || {
                text_rev.set(settle_session.borrow().revision());
            })
            .child(
                gpu_view()
                    .renderer_named("ait/terminal")
                    .w_full()
                    .h_full()
                    .prop("revision", move || JsonValue::from(rev.get())),
            );
        match mode {
            TextLayerMode::None => {}
            TextLayerMode::EveryRev => {
                container = container.child(
                    text(move || {
                        rev.get();
                        SharedString::from(session.borrow().screen_text())
                    })
                    .absolute()
                    .left(px(0.0))
                    .top(px(0.0))
                    .opacity(0.0),
                );
            }
            TextLayerMode::OnSettle => {
                container = container.child(
                    text(move || {
                        text_rev.get();
                        SharedString::from(session.borrow().screen_text())
                    })
                    .absolute()
                    .left(px(0.0))
                    .top(px(0.0))
                    .opacity(0.0),
                );
            }
        }
        container
    }
}

fn run_throughput_case(mode: TextLayerMode, chunks: &[Vec<u8>]) -> (f64, usize) {
    let mut session = TerminalSession::new(10_000, 13.0, 1.35);
    session.resize(120, 40);
    let queue = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    session.attach_feed(
        Box::new(BenchFeed {
            chunk: std::sync::Arc::clone(&queue),
        }),
        || {},
    );
    let session = Rc::new(RefCell::new(session));

    BENCH_SLOT.with(|slot| {
        *slot.borrow_mut() = Some(BenchSlot {
            mode,
            session: Rc::clone(&session),
        });
    });

    let mut core = Core::new(
        ApproxTextEngine,
        Size {
            width: Points(1000.0),
            height: Points(720.0),
        },
    );
    core.mount_root(&Root::new::<BenchView>(|| ()));
    let initial = core.commit().expect("initial mount batch");
    let host = initial
        .items
        .iter()
        .find_map(|item| match item {
            nsh_core::MountItem::Insert {
                parent: nsh_core::ROOT_ID,
                child,
                ..
            } => Some(*child),
            _ => None,
        })
        .expect("root host node");

    let start = Instant::now();
    let mut text_commits = 0usize;
    for payload in chunks {
        queue
            .lock()
            .expect("queue lock")
            .push(TerminalChunk::Bytes(payload.clone()));
        assert!(core.component_event(host, EventKind::Press, &EventPayload::None));
        if let Some(batch) = core.commit() {
            text_commits += batch
                .items
                .iter()
                .filter(|item| matches!(item, nsh_core::MountItem::Text { .. }))
                .count();
        }
    }
    if matches!(mode, TextLayerMode::OnSettle) {
        assert!(core.component_event(host, EventKind::Focus, &EventPayload::None));
        if let Some(batch) = core.commit() {
            text_commits += batch
                .items
                .iter()
                .filter(|item| matches!(item, nsh_core::MountItem::Text { .. }))
                .count();
        }
    }
    let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
    BENCH_SLOT.with(|slot| *slot.borrow_mut() = None);
    (elapsed_ms, text_commits)
}

#[test]
#[ignore = "measurement: cargo test --manifest-path ext/Cargo.toml -p ait-heavy-render --release measure_screen_text_throughput -- --ignored --nocapture"]
fn measure_screen_text_throughput() {
    // 1,000 chunks x ~4 KiB (~4 MiB) of styled ANSI output on a 120x40 grid.
    let mut chunks = Vec::with_capacity(1_000);
    for c in 0..1_000u32 {
        let mut buf = Vec::with_capacity(4_200);
        for line in 0..45u32 {
            let idx = c * 45 + line;
            buf.extend_from_slice(
                format!(
                    "\x1b[32m{idx:07}\x1b[0m \x1b[38;2;120;180;255mINFO\x1b[0m \
                     worker=render throughput test payload line with realistic ascii text\r\n"
                )
                .as_bytes(),
            );
        }
        chunks.push(buf);
    }
    let total_bytes: usize = chunks.iter().map(Vec::len).sum();
    #[expect(
        clippy::cast_precision_loss,
        reason = "measurement payload size fits well within f64 exact integers"
    )]
    let total_mib = (total_bytes as f64) / (1024.0 * 1024.0);

    let (none_ms, none_text) = run_throughput_case(TextLayerMode::None, &chunks);
    let (every_ms, every_text) = run_throughput_case(TextLayerMode::EveryRev, &chunks);
    let (settle_ms, settle_text) = run_throughput_case(TextLayerMode::OnSettle, &chunks);

    println!(
        "payload: {total_mib:.2} MiB across {} chunks (120x40 grid)",
        chunks.len()
    );
    println!(
        "  no text layer:      {none_ms:7.2} ms ({:6.2} MiB/s), text commits={none_text}",
        total_mib / (none_ms / 1000.0)
    );
    println!(
        "  per-rev screen_text:{every_ms:7.2} ms ({:6.2} MiB/s), text commits={every_text}, slowdown={:.2}x",
        total_mib / (every_ms / 1000.0),
        every_ms / none_ms.max(0.001)
    );
    println!(
        "  settled screen_text:{settle_ms:7.2} ms ({:6.2} MiB/s), text commits={settle_text}, vs none={:.2}x",
        total_mib / (settle_ms / 1000.0),
        settle_ms / none_ms.max(0.001)
    );
}
