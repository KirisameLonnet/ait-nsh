use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use ait_wire::frames::terminal::{TerminalFrame, TerminalOpcode};
use ait_wire::types::terminal::{
    ResizeIntent, SubscribeTerminal, TerminalInput, TerminalInputMessage, TerminalResize,
    TerminalSize, TerminalState, TerminalSubscription,
};
use nsh_core::prelude::*;
use serde_json::{Value, json};

use crate::bridge::{
    TerminalChunk, TerminalFeedChannel, TerminalOutbound, register_terminal_feed,
    unregister_terminal_feed,
};
use crate::host::HostRuntime;
use crate::net::IncomingTerminalFrame;
use crate::time;
use crate::{CoreError, HostStatus};

/// Default terminal width before a view reports its size.
const DEFAULT_COLS: u16 = 80;
/// Default terminal height before a view reports its size.
const DEFAULT_ROWS: u16 = 24;
/// Coalescing window for `onText` frame delivery (16 ms ~ 60 Hz).
const TEXT_FLUSH_MS: u64 = 16;

/// The state of a terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum TerminalPhase {
    /// Being subscribed.
    Connecting,
    /// Its output arrives.
    Live,
    /// The connection went; its screen is asked for again.
    Restoring,
    /// Its process ended.
    Exited,
    /// It cannot be shown; `error` says why.
    Failed,
}

/// A terminal of a host.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TerminalView {
    /// The terminal.
    pub terminal_id: String,
    /// What `AitTerminal`'s `feed` takes.
    pub feed: String,
    /// How far it is.
    pub phase: TerminalPhase,
    /// The name the host lists it with.
    pub name: String,
    /// The title its program set.
    #[prop(nullable)]
    pub title: Option<String>,
    /// Columns.
    pub cols: u32,
    /// Rows.
    pub rows: u32,
    /// This client sets the size.
    pub owns_size: bool,
    /// The user may not type.
    pub read_only: bool,
    /// What went wrong.
    #[prop(nullable)]
    pub error: Option<CoreError>,
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "independent flags of the view"
)]
struct TerminalInner {
    terminal_id: String,
    feed_id: String,
    phase: TerminalPhase,
    name: String,
    title: Option<String>,
    cols: u16,
    rows: u16,
    owns_size: bool,
    read_only: bool,
    error: Option<CoreError>,
    slot: Option<u8>,
    subscription_id: Option<String>,
    utf8_tail: Vec<u8>,
    pending_text: String,
    pending_reset: bool,
    flush_scheduled: bool,
    next_listener_id: u64,
    change_listeners: Vec<(u64, Callback<TerminalView>)>,
    text_listeners: Vec<(u64, Callback<(String, bool)>)>,
    #[expect(clippy::type_complexity, reason = "spelled out where it is kept")]
    rust_text_listeners: Vec<(u64, Rc<dyn Fn(String, bool)>)>,
}

impl TerminalInner {
    fn view(&self) -> TerminalView {
        TerminalView {
            terminal_id: self.terminal_id.clone(),
            feed: self.feed_id.clone(),
            phase: self.phase,
            name: self.name.clone(),
            title: self.title.clone(),
            cols: u32::from(self.cols),
            rows: u32::from(self.rows),
            owns_size: self.owns_size,
            read_only: self.read_only,
            error: self.error.clone(),
        }
    }

    fn notify_change(&self) {
        if self.change_listeners.is_empty() {
            return;
        }
        let view = self.view();
        for (_, cb) in &self.change_listeners {
            cb.post(view.clone());
        }
    }

    fn flush_text(&mut self) {
        self.flush_scheduled = false;
        if self.pending_text.is_empty() && !self.pending_reset {
            return;
        }
        let text = std::mem::take(&mut self.pending_text);
        let reset = std::mem::replace(&mut self.pending_reset, false);
        for (_, cb) in &self.text_listeners {
            cb.post((text.clone(), reset));
        }
        for (_, cb) in &self.rust_text_listeners {
            cb(text.clone(), reset);
        }
    }
}

/// Headless runtime for one terminal subscription on a host.
pub(crate) struct TerminalRuntime {
    host: Rc<HostRuntime>,
    feed_channel: Arc<TerminalFeedChannel>,
    inner: RefCell<TerminalInner>,
}

impl Drop for TerminalRuntime {
    fn drop(&mut self) {
        let feed_id = self.inner.borrow().feed_id.clone();
        unregister_terminal_feed(&feed_id);
    }
}

impl TerminalRuntime {
    /// Creates and subscribes a terminal runtime on `host`.
    pub(crate) fn new(host: Rc<HostRuntime>, terminal_id: String) -> Rc<Self> {
        let feed_id = format!("term:{}:{terminal_id}", host.server_id());
        let feed_channel = TerminalFeedChannel::new();
        register_terminal_feed(feed_id.clone(), feed_channel.clone());

        let read_only = !host.may("terminal.input");
        let runtime = Rc::new(Self {
            host,
            feed_channel: feed_channel.clone(),
            inner: RefCell::new(TerminalInner {
                name: terminal_id.clone(),
                terminal_id,
                feed_id,
                phase: TerminalPhase::Connecting,
                title: None,
                cols: DEFAULT_COLS,
                rows: DEFAULT_ROWS,
                owns_size: false,
                read_only,
                error: None,
                slot: None,
                subscription_id: None,
                utf8_tail: Vec::new(),
                pending_text: String::new(),
                pending_reset: false,
                flush_scheduled: false,
                next_listener_id: 1,
                change_listeners: Vec::new(),
                text_listeners: Vec::new(),
                rust_text_listeners: Vec::new(),
            }),
        });

        // Drive emulator -> daemon outbound write/resize commands.
        // Weak: the runtime closes the feed when it goes, which ends this task.
        let rt_out = Rc::downgrade(&runtime);
        time::spawn_local(async move {
            while let Some(cmd) = feed_channel.next_outbound().await {
                let Some(rt_out) = rt_out.upgrade() else {
                    break;
                };
                match cmd {
                    TerminalOutbound::Write(bytes) => rt_out.write_bytes(&bytes),
                    TerminalOutbound::Resize { cols, rows } => {
                        rt_out.resize(u32::from(cols), u32::from(rows), false);
                    }
                }
            }
        });

        // Subscribe immediately if host is already online.
        if runtime.host.status() == HostStatus::Online {
            runtime.spawn_subscribe(false);
        }

        runtime
    }

    /// Current terminal view.
    #[must_use]
    pub(crate) fn view(&self) -> TerminalView {
        self.inner.borrow().view()
    }

    /// Assigned binary stream slot on the current connection, if subscribed.
    #[must_use]
    pub(crate) fn slot(&self) -> Option<u8> {
        self.inner.borrow().slot
    }

    /// Subscribes to view changes.
    pub(crate) fn on_change(self: &Rc<Self>, listener: Callback<TerminalView>) -> Stop {
        let id = {
            let mut guard = self.inner.borrow_mut();
            let id = guard.next_listener_id;
            guard.next_listener_id = guard.next_listener_id.saturating_add(1);
            guard.change_listeners.push((id, listener));
            id
        };
        let rt = self.clone();
        Stop::new(move || {
            rt.inner
                .borrow_mut()
                .change_listeners
                .retain(|(lid, _)| *lid != id);
        })
    }

    /// Subscribes to UTF-8 text chunks (joined per frame).
    pub(crate) fn on_text(self: &Rc<Self>, listener: Callback<(String, bool)>) -> Stop {
        let id = {
            let mut guard = self.inner.borrow_mut();
            let id = guard.next_listener_id;
            guard.next_listener_id = guard.next_listener_id.saturating_add(1);
            guard.text_listeners.push((id, listener));
            id
        };
        let rt = self.clone();
        Stop::new(move || {
            rt.inner
                .borrow_mut()
                .text_listeners
                .retain(|(lid, _)| *lid != id);
        })
    }

    /// Registers a Rust listener for frame-batched text updates (used in unit tests).
    #[cfg(test)]
    #[cfg_attr(
        test,
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    pub(crate) fn on_text_rust(self: &Rc<Self>, listener: Rc<dyn Fn(String, bool)>) -> u64 {
        let mut guard = self.inner.borrow_mut();
        let id = guard.next_listener_id;
        guard.next_listener_id = guard.next_listener_id.saturating_add(1);
        guard.rust_text_listeners.push((id, listener));
        id
    }

    /// Starts or restarts `terminal.subscribe.request`.
    pub(crate) fn spawn_subscribe(self: &Rc<Self>, restoring: bool) {
        {
            let mut guard = self.inner.borrow_mut();
            if guard.phase == TerminalPhase::Exited {
                return;
            }
            guard.phase = if restoring {
                TerminalPhase::Restoring
            } else {
                TerminalPhase::Connecting
            };
            guard.error = None;
            guard.slot = None;
            guard.subscription_id = None;
            guard.notify_change();
        }

        let rt = self.clone();
        time::spawn_local(async move {
            if rt.subscribe_now().await.is_ok()
                && let Some(slot) = rt.slot()
            {
                // Frames that came between the answer and this task.
                for frame in rt.host.take_frames(slot) {
                    rt.on_binary_frame(&frame);
                }
            }
        });
    }

    /// Asks for the screen again when a new emulator is about to replace an earlier one, which
    /// took its content with it. The first emulator finds everything in the feed.
    pub(crate) fn restore(self: &Rc<Self>) {
        let (slot, terminal_id) = {
            let guard = self.inner.borrow();
            if guard.phase != TerminalPhase::Live || !self.feed_channel.was_claimed() {
                return;
            }
            (guard.slot, guard.terminal_id.clone())
        };
        let rt = self.clone();
        time::spawn_local(async move {
            // A host that already forgot the stream still answers the subscribe below.
            let _ = rt
                .host
                .request(
                    "terminal.unsubscribe.request",
                    json!({ "terminalId": terminal_id }),
                    None,
                )
                .await;
            if let Some(slot) = slot {
                drop(rt.host.take_frames(slot));
            }
            if rt.host.status() == HostStatus::Online {
                rt.spawn_subscribe(true);
            }
        });
    }

    /// Performs `terminal.subscribe.request` and updates slot/phase.
    pub(crate) async fn subscribe_now(&self) -> Result<(), CoreError> {
        let (terminal_id, cols, rows) = {
            let guard = self.inner.borrow();
            (guard.terminal_id.clone(), guard.cols, guard.rows)
        };
        let size = TerminalSize::clamped(rows, cols);
        let req = SubscribeTerminal::restored(&terminal_id, size);
        let params =
            serde_json::to_value(&req).map_err(|err| CoreError::invalid_input(err.to_string()))?;

        match self
            .host
            .request(ait_wire::types::terminal::SUBSCRIBE, params, None)
            .await
        {
            Ok(val) => {
                let parsed: Result<TerminalSubscription, _> = serde_json::from_value(val.clone());
                let mut guard = self.inner.borrow_mut();
                match parsed {
                    Ok(TerminalSubscription::Open {
                        slot,
                        subscription_id,
                        ..
                    }) => {
                        guard.slot = Some(slot);
                        guard.subscription_id = subscription_id;
                        guard.phase = TerminalPhase::Live;
                        guard.error = None;
                        guard.notify_change();
                        Ok(())
                    }
                    Ok(TerminalSubscription::Failed { error, .. }) => {
                        let err = CoreError::new("terminal_subscribe_failed", error, false);
                        guard.phase = TerminalPhase::Failed;
                        guard.error = Some(err.clone());
                        guard.notify_change();
                        Err(err)
                    }
                    Err(_) => {
                        // Tolerate simplified responses carrying `slot`.
                        if let Some(slot) = val
                            .get("slot")
                            .and_then(Value::as_u64)
                            .and_then(|s| u8::try_from(s).ok())
                        {
                            guard.slot = Some(slot);
                            guard.subscription_id = val
                                .get("subscriptionId")
                                .and_then(Value::as_str)
                                .map(str::to_owned);
                            guard.phase = TerminalPhase::Live;
                            guard.error = None;
                            guard.notify_change();
                            Ok(())
                        } else {
                            let err = CoreError::invalid_input(
                                "Malformed terminal.subscribe.response payload.",
                            );
                            guard.phase = TerminalPhase::Failed;
                            guard.error = Some(err.clone());
                            guard.notify_change();
                            Err(err)
                        }
                    }
                }
            }
            Err(err) => {
                let mut guard = self.inner.borrow_mut();
                if err.code == "core_offline" || err.code == "core_connection_lost" {
                    guard.phase = TerminalPhase::Restoring;
                } else {
                    guard.phase = TerminalPhase::Failed;
                }
                guard.error = Some(err.clone());
                guard.notify_change();
                Err(err)
            }
        }
    }

    /// Handles a host disconnect: transitions live terminals to `Restoring`.
    pub(crate) fn on_disconnected(&self) {
        let mut guard = self.inner.borrow_mut();
        guard.slot = None;
        guard.subscription_id = None;
        if matches!(guard.phase, TerminalPhase::Live | TerminalPhase::Connecting) {
            guard.phase = TerminalPhase::Restoring;
            guard.notify_change();
        }
    }

    /// Updates metadata from `terminal.list.changed`.
    #[expect(
        dead_code,
        reason = "terminal.list.changed comes with the terminal fixes"
    )]
    pub(crate) fn update_metadata(&self, name: Option<String>, title: Option<String>) {
        let mut guard = self.inner.borrow_mut();
        let mut changed = false;
        if let Some(n) = name
            && guard.name != n
        {
            guard.name = n;
            changed = true;
        }
        if title.is_some() && guard.title != title {
            guard.title = title;
            changed = true;
        }
        if changed {
            guard.notify_change();
        }
    }

    /// Handles `terminal.stream.exit`.
    pub(crate) fn on_exit(&self, error: Option<String>) {
        let mut guard = self.inner.borrow_mut();
        guard.slot = None;
        guard.subscription_id = None;
        if let Some(msg) = error {
            guard.phase = TerminalPhase::Failed;
            guard.error = Some(CoreError::new("terminal_error", msg, false));
        } else {
            guard.phase = TerminalPhase::Exited;
            guard.error = None;
        }
        guard.notify_change();
        drop(guard);
        self.feed_channel.push_chunk(TerminalChunk::Exit);
    }

    /// Handles an incoming binary terminal frame (`0x01`, `0x04`, `0x05`).
    pub(crate) fn on_binary_frame(self: &Rc<Self>, frame: &IncomingTerminalFrame) {
        match frame.opcode {
            TerminalOpcode::Output => {
                self.feed_channel
                    .push_chunk(TerminalChunk::Bytes(frame.payload.clone()));
                self.push_text_bytes(&frame.payload, false);
            }
            TerminalOpcode::Restore => {
                let (cols, rows) = {
                    let guard = self.inner.borrow();
                    (guard.cols, guard.rows)
                };
                self.feed_channel
                    .push_chunk(TerminalChunk::Reset { cols, rows });
                if !frame.payload.is_empty() {
                    self.feed_channel
                        .push_chunk(TerminalChunk::Bytes(frame.payload.clone()));
                }
                self.push_text_bytes(&frame.payload, true);
            }
            TerminalOpcode::Snapshot => {
                if let Ok(state) = serde_json::from_slice::<TerminalState>(&frame.payload) {
                    let cols = u16::try_from(state.cols).unwrap_or(DEFAULT_COLS);
                    let rows = u16::try_from(state.rows).unwrap_or(DEFAULT_ROWS);
                    {
                        let mut guard = self.inner.borrow_mut();
                        guard.cols = cols;
                        guard.rows = rows;
                        if state.title.is_some() {
                            guard.title.clone_from(&state.title);
                        }
                        guard.notify_change();
                    }
                    let rendered = render_snapshot_text(&state);
                    self.feed_channel
                        .push_chunk(TerminalChunk::Reset { cols, rows });
                    if !rendered.is_empty() {
                        self.feed_channel
                            .push_chunk(TerminalChunk::Bytes(rendered.as_bytes().to_vec()));
                    }
                    self.push_text_bytes(rendered.as_bytes(), true);
                }
            }
            TerminalOpcode::Input | TerminalOpcode::Resize => {}
        }
    }

    /// Writes typed bytes into the PTY (`0x02` binary frame when subscribed, else `terminal.input`).
    pub(crate) fn write_bytes(&self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        let (read_only, slot, terminal_id) = {
            let guard = self.inner.borrow();
            (guard.read_only, guard.slot, guard.terminal_id.clone())
        };
        if read_only || !self.host.may("terminal.input") {
            return;
        }
        if let Some(slot) = slot {
            let frame = TerminalFrame {
                opcode: TerminalOpcode::Input,
                slot,
                payload: bytes,
            };
            let _ = self.host.send_terminal_frame(&frame);
        } else if let Ok(data) = std::str::from_utf8(bytes) {
            let msg = TerminalInput {
                terminal_id,
                message: TerminalInputMessage::Input {
                    data: data.to_owned(),
                },
            };
            if let Ok(params) = serde_json::to_value(msg) {
                let _ = self
                    .host
                    .send_event(ait_wire::types::terminal::INPUT, params);
            }
        }
    }

    /// Sends a terminal resize (`0x03` binary frame when subscribed, else `terminal.input`).
    pub(crate) fn resize(&self, cols: u32, rows: u32, claim: bool) {
        let clamped_cols =
            u16::try_from(cols.clamp(1, u32::from(u16::MAX))).unwrap_or(DEFAULT_COLS);
        let clamped_rows =
            u16::try_from(rows.clamp(1, u32::from(u16::MAX))).unwrap_or(DEFAULT_ROWS);
        let size = TerminalSize::clamped(clamped_rows, clamped_cols);

        let (read_only, slot, terminal_id) = {
            let mut guard = self.inner.borrow_mut();
            guard.cols = size.cols();
            guard.rows = size.rows();
            if claim {
                guard.owns_size = true;
            }
            guard.notify_change();
            (guard.read_only, guard.slot, guard.terminal_id.clone())
        };
        if read_only || !self.host.may("terminal.input") {
            return;
        }

        let resize = TerminalResize {
            size,
            intent: Some(if claim {
                ResizeIntent::Claim
            } else {
                ResizeIntent::Update
            }),
        };
        if let Some(slot) = slot {
            if let Ok(payload) = serde_json::to_vec(&resize) {
                let frame = TerminalFrame {
                    opcode: TerminalOpcode::Resize,
                    slot,
                    payload: &payload,
                };
                let _ = self.host.send_terminal_frame(&frame);
            }
        } else {
            let msg = TerminalInput {
                terminal_id,
                message: TerminalInputMessage::Resize(resize),
            };
            if let Ok(params) = serde_json::to_value(msg) {
                let _ = self
                    .host
                    .send_event(ait_wire::types::terminal::INPUT, params);
            }
        }
    }

    /// Kills the terminal process via `terminal.kill.request`.
    pub(crate) async fn kill(&self) -> Result<(), CoreError> {
        let terminal_id = self.inner.borrow().terminal_id.clone();
        if !self.host.may("terminal.kill.request") {
            return Err(CoreError::read_only("Cannot kill a read-only terminal."));
        }
        let _ = self
            .host
            .request(
                "terminal.kill.request",
                json!({ "terminalId": terminal_id }),
                None,
            )
            .await?;
        self.on_exit(None);
        Ok(())
    }

    fn push_text_bytes(self: &Rc<Self>, bytes: &[u8], reset: bool) {
        let should_schedule = {
            let mut guard = self.inner.borrow_mut();
            if guard.text_listeners.is_empty() && guard.rust_text_listeners.is_empty() {
                return;
            }
            if reset {
                guard.utf8_tail.clear();
                guard.pending_text.clear();
                guard.pending_reset = true;
            }
            let decoded = decode_utf8_streaming(&mut guard.utf8_tail, bytes);
            guard.pending_text.push_str(&decoded);
            if guard.flush_scheduled {
                false
            } else {
                guard.flush_scheduled = true;
                true
            }
        };

        if should_schedule {
            let rt = self.clone();
            time::spawn_local(async move {
                time::sleep(Duration::from_millis(TEXT_FLUSH_MS)).await;
                rt.inner.borrow_mut().flush_text();
            });
        }
    }
}

/// Decodes whole UTF-8 code points from `tail + incoming`, retaining any trailing incomplete
/// multi-byte sequence in `tail` for the next chunk.
fn decode_utf8_streaming(tail: &mut Vec<u8>, incoming: &[u8]) -> String {
    let mut combined = Vec::with_capacity(tail.len() + incoming.len());
    combined.extend_from_slice(tail);
    combined.extend_from_slice(incoming);
    tail.clear();

    let mut out = String::new();
    let mut slice = combined.as_slice();
    while !slice.is_empty() {
        match std::str::from_utf8(slice) {
            Ok(valid) => {
                out.push_str(valid);
                break;
            }
            Err(err) => {
                let valid_len = err.valid_up_to();
                if valid_len > 0
                    && let Ok(prefix) = std::str::from_utf8(&slice[..valid_len])
                {
                    out.push_str(prefix);
                }
                if let Some(err_len) = err.error_len() {
                    out.push('\u{FFFD}');
                    slice = &slice[valid_len + err_len..];
                } else {
                    // Incomplete multi-byte UTF-8 sequence at end of chunk: save for next frame.
                    tail.extend_from_slice(&slice[valid_len..]);
                    break;
                }
            }
        }
    }
    out
}

fn render_snapshot_text(state: &TerminalState) -> String {
    let mut lines: Vec<String> = Vec::with_capacity(state.scrollback.len() + state.grid.len());
    for row in state.scrollback.iter().chain(&state.grid) {
        let mut line = String::new();
        for cell in row {
            if cell.char.is_empty() {
                line.push(' ');
            } else {
                line.push_str(&cell.char);
            }
        }
        lines.push(line.trim_end().to_owned());
    }
    lines.join("\r\n")
}

/// The connection of one terminal. Its bytes stay in Rust unless `onText` asks for them.
#[class]
pub struct TerminalSession {
    runtime: Rc<TerminalRuntime>,
}

impl TerminalSession {
    /// Creates a [`TerminalSession`] backed by `runtime`.
    pub(crate) fn from_runtime(runtime: Rc<TerminalRuntime>) -> Self {
        Self { runtime }
    }
}

#[class]
impl TerminalSession {
    /// The terminal now.
    pub fn view(&self) -> TerminalView {
        self.runtime.view()
    }

    /// Hears its changes (not its output).
    pub fn on_change(&mut self, #[args(view)] listener: Callback<TerminalView>) -> Stop {
        self.runtime.on_change(listener)
    }

    /// Its output as text, for a `TerminalConnect`: whole characters, joined per frame.
    /// `reset` comes before a restored screen.
    pub fn on_text(&mut self, #[args(text, reset)] listener: Callback<(String, bool)>) -> Stop {
        self.runtime.on_text(listener)
    }

    /// Call before showing it in an `AitTerminal`: a second one gets the screen again.
    pub fn restore(&mut self) {
        self.runtime.restore();
    }

    /// Types into it.
    pub fn write(&mut self, data: String) {
        self.runtime.write_bytes(data.as_bytes());
    }

    /// Its size; `claim` takes the size over from another client.
    pub fn resize(&mut self, cols: u32, rows: u32, claim: bool) {
        self.runtime.resize(cols, rows, claim);
    }

    /// Ends the process.
    pub async fn kill(this: Instance<TerminalSession>) -> Result<(), JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.kill().await.map_err(CoreError::into_js_error)
    }
}
