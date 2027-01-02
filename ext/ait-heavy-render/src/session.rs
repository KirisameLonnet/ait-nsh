//! Terminal session state bridging `ait_client_core::bridge::TerminalFeed`,
//! [`TerminalEmulator`], and [`TerminalRenderer`](crate::renderer::TerminalRenderer).

use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    task::{Context, Poll, Waker},
};

use ait_client_core::bridge::{TerminalChunk, TerminalFeed};
use nsh_gpu::GpuWaker;

use crate::{
    TerminalColors,
    color::ResolvedTerminalPalette,
    emulator::{
        EmulatorEvent, GridPoint, GridSnapshot, SelectionRange, TerminalEmulator, create_emulator,
    },
    keys,
};

/// Default initial terminal dimensions before the first layout measurement.
pub(crate) const DEFAULT_COLS: u16 = 80;
/// Default initial terminal row count before the first layout measurement.
pub(crate) const DEFAULT_ROWS: u16 = 24;

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

/// Thread-safe state shared between a UI-thread [`TerminalSession`] and its render-thread
/// [`TerminalRenderer`](crate::renderer::TerminalRenderer).
pub(crate) struct SharedTerminalBridge {
    /// Latest immutable grid snapshot ready for GPU rendering.
    pub(crate) snapshot: Arc<GridSnapshot>,
    /// Preferred monospace font family.
    pub(crate) font_family: Option<String>,
    /// Requested font size in points.
    pub(crate) font_size: f32,
    /// Line-height multiplier.
    pub(crate) line_height: f32,
    /// Whether the terminal surface currently holds keyboard focus.
    pub(crate) focused: bool,
    /// Waker registered by `TerminalRenderer::prepare`.
    waker: Option<GpuWaker>,
}

impl SharedTerminalBridge {
    fn new(palette: &ResolvedTerminalPalette, font_size: f32, line_height: f32) -> Self {
        Self {
            snapshot: Arc::new(GridSnapshot::empty(DEFAULT_COLS, DEFAULT_ROWS, palette)),
            font_family: None,
            font_size,
            line_height,
            focused: false,
            waker: None,
        }
    }

    /// Installs the GPU view's [`GpuWaker`] and triggers an immediate initial frame if needed.
    pub(crate) fn set_waker(&mut self, waker: GpuWaker) {
        self.waker = Some(waker);
    }

    fn wake(&self) {
        if let Some(waker) = self.waker.as_ref() {
            waker.wake();
        }
    }
}

fn bridge_registry() -> &'static Mutex<HashMap<u64, Arc<Mutex<SharedTerminalBridge>>>> {
    static REGISTRY: OnceLock<Mutex<HashMap<u64, Arc<Mutex<SharedTerminalBridge>>>>> =
        OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Looks up the shared bridge for `session_id` from the GPU render thread.
#[must_use]
pub(crate) fn lookup_bridge(session_id: u64) -> Option<Arc<Mutex<SharedTerminalBridge>>> {
    bridge_registry()
        .lock()
        .ok()
        .and_then(|map| map.get(&session_id).cloned())
}

fn register_bridge(session_id: u64, bridge: Arc<Mutex<SharedTerminalBridge>>) {
    if let Ok(mut map) = bridge_registry().lock() {
        map.insert(session_id, bridge);
    }
}

fn unregister_bridge(session_id: u64) {
    if let Ok(mut map) = bridge_registry().lock() {
        map.remove(&session_id);
    }
}

/// Zero-polling reactive wake signal connecting background `TerminalFeed::on_ready` callbacks
/// to an async drain loop on the NSH engine thread.
pub(crate) struct FeedWakeSignal {
    ready: AtomicBool,
    closed: AtomicBool,
    waker: Mutex<Option<Waker>>,
}

impl FeedWakeSignal {
    /// Creates an initially idle wake signal.
    #[must_use]
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            ready: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            waker: Mutex::new(None),
        })
    }

    /// Signals from any thread that new terminal chunks are available.
    pub(crate) fn notify(&self) {
        self.ready.store(true, Ordering::Release);
        if let Ok(mut guard) = self.waker.lock()
            && let Some(waker) = guard.take()
        {
            waker.wake();
        }
    }

    /// Marks the stream closed and wakes any awaiting consumer so it terminates cleanly.
    pub(crate) fn close(&self) {
        self.closed.store(true, Ordering::Release);
        if let Ok(mut guard) = self.waker.lock()
            && let Some(waker) = guard.take()
        {
            waker.wake();
        }
    }

    /// Waits until [`Self::notify`] or [`Self::close`] is called. Returns `true` if data is
    /// ready, or `false` if the signal was closed.
    pub(crate) fn next_ready(self: &Arc<Self>) -> FeedWakeFuture {
        FeedWakeFuture {
            signal: Arc::clone(self),
        }
    }
}

/// Future returned by [`FeedWakeSignal::next_ready`].
pub(crate) struct FeedWakeFuture {
    signal: Arc<FeedWakeSignal>,
}

impl Future for FeedWakeFuture {
    type Output = bool;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        if self.signal.ready.swap(false, Ordering::AcqRel) {
            return Poll::Ready(true);
        }
        if self.signal.closed.load(Ordering::Acquire) {
            return Poll::Ready(false);
        }
        if let Ok(mut guard) = self.signal.waker.lock() {
            *guard = Some(cx.waker().clone());
        }
        // Re-check after installing the waker to avoid a missed wakeup race.
        if self.signal.ready.swap(false, Ordering::AcqRel) {
            Poll::Ready(true)
        } else if self.signal.closed.load(Ordering::Acquire) {
            Poll::Ready(false)
        } else {
            Poll::Pending
        }
    }
}

/// Outcome of draining queued chunks from a [`TerminalFeed`].
#[derive(Debug, Default)]
pub(crate) struct DrainOutput {
    /// Raw chunks observed in order (mirrored into `nsh_base::Terminal` when in `Text` mode).
    pub(crate) chunks: Vec<TerminalChunk>,
    /// Terminal title updates triggered during drain.
    pub(crate) titles: Vec<String>,
    /// Number of BEL events triggered during drain.
    pub(crate) bells: usize,
    /// Whether the underlying PTY process exited.
    pub(crate) exited: bool,
}

/// Result of a pointer-down interaction on the GPU terminal surface.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PointerDownOutcome {
    /// Modifier-click hit an OSC 8 hyperlink.
    Link(String),
    /// Selection updated (contains new selected text, possibly empty).
    SelectionChanged(String),
    /// No visible change.
    None,
}

/// Owns the active VT emulator, PTY [`TerminalFeed`], selection state, and GPU bridge handle.
#[expect(
    clippy::struct_excessive_bools,
    reason = "independent flags, not one state"
)]
pub(crate) struct TerminalSession {
    session_id: u64,
    emulator: Box<dyn TerminalEmulator>,
    feed: Option<Box<dyn TerminalFeed>>,
    palette: ResolvedTerminalPalette,
    bridge: Arc<Mutex<SharedTerminalBridge>>,
    read_only: bool,
    /// Another emulator shows the feed and answers the program's queries.
    mirrored: bool,
    /// The key bar's Ctrl: applies to the next typed character.
    ctrl_armed: bool,
    focused: bool,
    exited: bool,
    revision: u64,
    drag_anchor: Option<GridPoint>,
    drag_moved: bool,
    last_selection_text: String,
    scratch_chunks: Vec<TerminalChunk>,
}

impl TerminalSession {
    /// Creates a new session using the build's preferred emulator (`Ghostty` or `PureRust`).
    #[must_use]
    pub(crate) fn new(max_scrollback: usize, font_size: f32, line_height: f32) -> Self {
        let emulator = create_emulator(DEFAULT_COLS, DEFAULT_ROWS, max_scrollback);
        Self::with_emulator(emulator, font_size, line_height)
    }

    /// Creates a session backed by an explicit [`TerminalEmulator`] instance.
    #[must_use]
    pub(crate) fn with_emulator(
        emulator: Box<dyn TerminalEmulator>,
        font_size: f32,
        line_height: f32,
    ) -> Self {
        let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
        let palette = ResolvedTerminalPalette::default();
        let bridge = Arc::new(Mutex::new(SharedTerminalBridge::new(
            &palette,
            font_size,
            line_height,
        )));
        register_bridge(session_id, Arc::clone(&bridge));
        let mut session = Self {
            session_id,
            emulator,
            feed: None,
            palette,
            bridge,
            read_only: false,
            mirrored: false,
            ctrl_armed: false,
            focused: false,
            exited: false,
            revision: 0,
            drag_anchor: None,
            drag_moved: false,
            last_selection_text: String::new(),
            scratch_chunks: Vec::new(),
        };
        session.publish_snapshot();
        session
    }

    /// Unique session ID passed to `gpu_view().prop("sessionId", ...)`.
    #[must_use]
    pub(crate) fn session_id(&self) -> u64 {
        self.session_id
    }

    /// Current monotonic snapshot revision.
    #[must_use]
    pub(crate) fn revision(&self) -> u64 {
        self.revision
    }

    /// Current grid dimensions `(cols, rows)`.
    #[must_use]
    pub(crate) fn size(&self) -> (u16, u16) {
        (self.emulator.cols(), self.emulator.rows())
    }

    /// Attaches a [`TerminalFeed`], registering `on_wake` and draining any already-buffered data.
    pub(crate) fn attach_feed(
        &mut self,
        mut feed: Box<dyn TerminalFeed>,
        on_wake: impl Fn() + Send + Sync + 'static,
    ) -> DrainOutput {
        self.exited = false;
        feed.on_ready(Box::new(on_wake));
        let (cols, rows) = self.size();
        feed.resize(cols, rows);
        self.feed = Some(feed);
        self.drain_feed()
    }

    /// Detaches any active feed.
    pub(crate) fn detach_feed(&mut self) {
        self.feed = None;
    }

    /// Drains pending chunks from the attached [`TerminalFeed`], processes them through the
    /// emulator, writes back protocol replies (DSR/DA), and publishes a fresh GPU snapshot.
    pub(crate) fn drain_feed(&mut self) -> DrainOutput {
        let mut output = DrainOutput::default();
        self.scratch_chunks.clear();
        if let Some(feed) = self.feed.as_mut() {
            feed.drain(&mut self.scratch_chunks);
        }
        if self.scratch_chunks.is_empty() {
            return output;
        }

        let chunks = std::mem::take(&mut self.scratch_chunks);
        let mut pty_replies: Vec<Vec<u8>> = Vec::new();

        for chunk in chunks {
            match &chunk {
                TerminalChunk::Reset { cols, rows } => {
                    self.emulator.reset();
                    self.emulator.resize((*cols).max(1), (*rows).max(1));
                }
                TerminalChunk::Bytes(bytes) => {
                    self.emulator.feed(bytes);
                }
                TerminalChunk::Exit => {
                    self.exited = true;
                    output.exited = true;
                }
            }
            output.chunks.push(chunk);

            for event in self.emulator.take_events() {
                match event {
                    EmulatorEvent::TitleChange(title) => output.titles.push(title),
                    EmulatorEvent::Bell => output.bells += 1,
                    EmulatorEvent::PtyWrite(reply) => pty_replies.push(reply),
                }
            }
        }

        if let Some(feed) = self.feed.as_ref()
            && !self.mirrored
        {
            for reply in pty_replies {
                if !reply.is_empty() {
                    feed.write(&reply);
                }
            }
        }

        self.publish_snapshot();
        output
    }

    /// Updates read-only state. While read-only, all user typing, paste, and key-bar writes are
    /// silently dropped.
    pub(crate) fn set_read_only(&mut self, read_only: bool) {
        self.read_only = read_only;
    }

    /// Says that a second emulator shows the feed: its replies go to the program, ours do not.
    pub(crate) fn set_mirrored(&mut self, mirrored: bool) {
        self.mirrored = mirrored;
    }

    /// Arms or releases the key bar's Ctrl.
    pub(crate) fn set_ctrl(&mut self, armed: bool) {
        self.ctrl_armed = armed;
    }

    /// Whether Ctrl still waits for a character.
    pub(crate) fn ctrl_armed(&self) -> bool {
        self.ctrl_armed
    }

    /// Updates focus state and notifies the GPU renderer so the cursor switches between solid and
    /// hollow outline.
    pub(crate) fn set_focused(&mut self, focused: bool) {
        if self.focused == focused {
            return;
        }
        self.focused = focused;
        if let Ok(mut bridge) = self.bridge.lock() {
            bridge.focused = focused;
            bridge.wake();
        }
    }

    /// Updates terminal color palette and republishes the snapshot.
    pub(crate) fn set_colors(&mut self, colors: Option<&TerminalColors>) {
        let next = ResolvedTerminalPalette::from_terminal_colors(colors);
        if self.palette == next {
            return;
        }
        self.palette = next;
        self.publish_snapshot();
    }

    /// Updates typography parameters forwarded to the GPU glyph atlas.
    pub(crate) fn set_typography(
        &mut self,
        font_family: Option<&str>,
        font_size: f32,
        line_height: f32,
    ) {
        if let Ok(mut bridge) = self.bridge.lock() {
            let changed = bridge.font_family.as_deref() != font_family
                || (bridge.font_size - font_size).abs() > f32::EPSILON
                || (bridge.line_height - line_height).abs() > f32::EPSILON;
            if changed {
                bridge.font_family = font_family.map(str::to_owned);
                bridge.font_size = font_size;
                bridge.line_height = line_height;
                bridge.wake();
            }
        }
    }

    /// Resizes the emulator and notifies the remote PTY via [`TerminalFeed::resize`].
    /// Returns `true` when the dimensions actually changed.
    pub(crate) fn resize(&mut self, cols: u16, rows: u16) -> bool {
        let cols = cols.max(1);
        let rows = rows.max(1);
        if self.emulator.cols() == cols && self.emulator.rows() == rows {
            return false;
        }
        self.emulator.resize(cols, rows);
        if let Some(feed) = self.feed.as_ref() {
            feed.resize(cols, rows);
        }
        self.publish_snapshot();
        true
    }

    /// Sends raw typed UTF-8 text to the PTY unless read-only.
    pub(crate) fn send_text(&mut self, text: &str) {
        if self.read_only || self.exited || text.is_empty() {
            return;
        }
        self.emulator.scroll_to_end();
        match control_byte(text).filter(|_| self.ctrl_armed) {
            Some(byte) => self.write_pty(&[byte]),
            None => self.write_pty(text.as_bytes()),
        }
        self.ctrl_armed = false;
        self.publish_snapshot();
    }

    /// Sends pasted text using bracketed-paste framing when enabled, unless read-only.
    pub(crate) fn paste(&mut self, text: &str) {
        if self.read_only || self.exited || text.is_empty() {
            return;
        }
        let bracketed = self.emulator.modes().bracketed_paste;
        let encoded = keys::encode_paste(text, bracketed);
        self.emulator.scroll_to_end();
        self.write_pty(&encoded);
        self.publish_snapshot();
    }

    /// Encodes a symbolic key (`"escape"`, `"tab"`, `"up"`, `"ctrl+c"`, ...) and sends it to the
    /// PTY unless read-only.
    pub(crate) fn send_key(&mut self, key: &str) -> bool {
        if self.read_only || self.exited {
            return false;
        }
        let modes = self.emulator.modes();
        let Some(bytes) = keys::encode_key_name(key, modes) else {
            return false;
        };
        self.emulator.scroll_to_end();
        self.write_pty(&bytes);
        self.publish_snapshot();
        true
    }

    /// Clears the screen, scrollback, selection, and search state.
    pub(crate) fn clear(&mut self) -> Option<String> {
        self.emulator.reset();
        self.drag_anchor = None;
        self.drag_moved = false;
        self.publish_snapshot();
        self.take_selection_change()
    }

    /// Selects the entire buffer and returns `Some(selected_text)` if the selection changed.
    pub(crate) fn select_all(&mut self) -> Option<String> {
        self.emulator.select_all();
        self.drag_anchor = None;
        self.drag_moved = false;
        self.publish_snapshot();
        self.take_selection_change()
    }

    /// Currently selected plain text, empty when nothing is selected.
    #[must_use]
    pub(crate) fn selection(&self) -> String {
        self.emulator.selected_text()
    }

    /// Full terminal buffer text (scrollback + active screen).
    #[must_use]
    pub(crate) fn text(&self) -> String {
        self.emulator.all_text()
    }

    /// Searches forward or backward through scrollback + active screen, scrolling to the active
    /// match and returning the total match count.
    pub(crate) fn find(&mut self, query: &str, backwards: bool) -> u32 {
        let result = self.emulator.find(query, backwards);
        self.publish_snapshot();
        result.total
    }

    /// Scrolls the viewport by `delta_lines` (negative = up into scrollback, positive = down).
    pub(crate) fn scroll_viewport(&mut self, delta_lines: isize) {
        if delta_lines == 0 {
            return;
        }
        self.emulator.scroll_viewport(delta_lines);
        self.publish_snapshot();
    }

    /// Scrolls immediately back to the live bottom of the terminal.
    pub(crate) fn scroll_to_end(&mut self) {
        self.emulator.scroll_to_end();
        self.publish_snapshot();
    }

    /// Handles pointer press at viewport cell `(col, row)`. When `open_link_modifier` is held
    /// over an OSC 8 hyperlink, returns [`PointerDownOutcome::Link`]; otherwise starts selection.
    pub(crate) fn pointer_down(
        &mut self,
        col: u16,
        viewport_row: u16,
        open_link_modifier: bool,
    ) -> PointerDownOutcome {
        if open_link_modifier && let Some(url) = self.emulator.hyperlink_at(col, viewport_row) {
            return PointerDownOutcome::Link(url);
        }

        let abs_row = self.viewport_top() + usize::from(viewport_row);
        let anchor = GridPoint::new(abs_row, col.min(self.emulator.cols().saturating_sub(1)));
        self.drag_anchor = Some(anchor);
        self.drag_moved = false;
        self.emulator.set_selection(None);
        self.publish_snapshot();
        if let Some(text) = self.take_selection_change() {
            PointerDownOutcome::SelectionChanged(text)
        } else {
            PointerDownOutcome::None
        }
    }

    /// Extends an active pointer drag selection to viewport cell `(col, row)`.
    /// Ignores zero-cell jitter on the anchor cell until the drag crosses into another cell so
    /// clicking or hovering empty space never leaves a single shaded cell behind.
    pub(crate) fn pointer_move(&mut self, col: u16, viewport_row: u16) -> Option<String> {
        let anchor = self.drag_anchor?;
        let abs_row = self.viewport_top() + usize::from(viewport_row);
        let end = GridPoint::new(abs_row, col.min(self.emulator.cols().saturating_sub(1)));
        if !self.drag_moved && end == anchor {
            return None;
        }
        self.drag_moved = true;
        self.emulator
            .set_selection(Some(SelectionRange { start: anchor, end }));
        self.publish_snapshot();
        self.take_selection_change()
    }

    /// Finishes an active pointer drag selection.
    pub(crate) fn pointer_up(&mut self) {
        self.drag_anchor = None;
        self.drag_moved = false;
    }

    fn viewport_top(&self) -> usize {
        self.emulator
            .scrollback_len()
            .saturating_sub(self.emulator.viewport_offset())
    }

    fn write_pty(&self, bytes: &[u8]) {
        if let Some(feed) = self.feed.as_ref()
            && !bytes.is_empty()
        {
            feed.write(bytes);
        }
    }

    fn take_selection_change(&mut self) -> Option<String> {
        let current = self.emulator.selected_text();
        if current == self.last_selection_text {
            None
        } else {
            self.last_selection_text.clone_from(&current);
            Some(current)
        }
    }

    /// The text of the screen as the grid draws it, one line per row.
    pub(crate) fn screen_text(&self) -> String {
        self.bridge
            .lock()
            .map(|bridge| bridge.snapshot.screen_text())
            .unwrap_or_default()
    }

    fn publish_snapshot(&mut self) {
        self.revision = self.revision.saturating_add(1);
        let snapshot = Arc::new(self.emulator.snapshot(&self.palette, self.revision));
        if let Ok(mut bridge) = self.bridge.lock() {
            bridge.snapshot = snapshot;
            bridge.wake();
        }
    }
}

/// The control byte of one printable ASCII character (`c` is `0x03`).
fn control_byte(text: &str) -> Option<u8> {
    let [byte] = text.as_bytes() else {
        return None;
    };
    match byte.to_ascii_uppercase() {
        b'?' => Some(0x7f),
        upper @ b'@'..=b'_' => Some(upper & 0x1f),
        _ => None,
    }
}

impl Drop for TerminalSession {
    fn drop(&mut self) {
        unregister_bridge(self.session_id);
    }
}

#[cfg(test)]
mod tests;
