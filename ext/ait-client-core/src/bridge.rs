//! The Rust face for the other crates (nothing here reaches TSX).

#![warn(clippy::missing_errors_doc, clippy::must_use_candidate)]

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::future::{Future, poll_fn};
use std::pin::Pin;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::task::{Poll, Waker};
use std::time::Duration;

use nsh_core::JsonValue;

use crate::{CoreError, HostTransport};

/// A future of the engine thread.
pub type LocalFuture<'a, T> = Pin<Box<dyn Future<Output = T> + 'a>>;

/// A secret: its `Debug` says nothing.
#[derive(Clone)]
pub struct Secret(Rc<str>);

impl Secret {
    /// Wraps a secret.
    #[must_use]
    pub fn new(value: &str) -> Self {
        Self(value.into())
    }

    /// The secret itself.
    #[must_use]
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(..)")
    }
}

/// Where a connector connects.
#[derive(Debug, Clone)]
pub enum ConnectTarget {
    /// `~/.ssh/config` applies.
    Ssh {
        /// `user@host`, or a host of the SSH configuration.
        target: String,
        /// The port of the SSH server; the configuration's when `None`.
        ssh_port: Option<u16>,
        /// The port the daemon listens on at the far side.
        daemon_port: u16,
    },
}

/// A local address the core dials (`ws://<addr>/v1/ws`); dropping it closes the way there.
pub struct LocalEndpoint {
    /// `127.0.0.1:<port>`, good for one connection.
    pub addr: std::net::SocketAddr,
    /// Told when the way there breaks: the last lines of `ssh`'s stderr.
    pub failure: LocalFuture<'static, String>,
    /// Closes it.
    pub guard: Box<dyn std::any::Any>,
}

/// Makes a way to a host the core cannot reach by itself.
pub trait Connector {
    /// Opens it.
    fn open(
        &self,
        target: ConnectTarget,
        timeout: Duration,
    ) -> LocalFuture<'_, Result<LocalEndpoint, CoreError>>;
}

/// Gives the core a connector (`ait-desktop-host`: `RemoteSsh`).
pub fn register_connector(transport: HostTransport, connector: Rc<dyn Connector>) {
    BRIDGE.with(|cell| {
        cell.borrow_mut().connectors.insert(transport, connector);
    });
}

/// The daemon of this machine.
#[derive(Debug, Clone)]
pub struct LocalDaemon {
    /// `127.0.0.1:<port>`.
    pub connect_address: String,
    /// `local-api.token`.
    pub token: Secret,
    /// The server id its handshake gave.
    pub server_id: String,
}

/// Tells the core of this machine's daemon; `None` when it stopped.
pub fn set_local_daemon(daemon: Option<LocalDaemon>) {
    let hook = BRIDGE.with(|cell| {
        let mut state = cell.borrow_mut();
        state.local_daemon.clone_from(&daemon);
        state.local_daemon_hook.clone()
    });
    if let Some(cb) = hook {
        cb(daemon);
    }
}

/// An answer or an event of a dedicated connection.
#[derive(Debug, Clone)]
pub enum LinkEvent {
    /// An event the server sent.
    Event {
        /// The event's method.
        method: String,
        /// Its parameters.
        params: JsonValue,
    },
    /// A request the server sent (`browser.automation.execute.request`).
    Callback {
        /// What [`HostLink::answer`] takes.
        request_id: String,
        /// The method the server calls.
        method: String,
        /// Its parameters.
        params: JsonValue,
    },
    /// The connection ended.
    Closed(CoreError),
}

/// A connection of its own to a host: its own hello, its own subscriptions.
pub trait HostLink {
    /// Sends a request.
    fn request(
        &self,
        method: &str,
        params: JsonValue,
        timeout: Duration,
    ) -> LocalFuture<'static, Result<JsonValue, CoreError>>;
    /// Sends an event.
    ///
    /// # Errors
    ///
    /// `core_offline` when the connection is gone: nothing was sent.
    fn event(&self, method: &str, params: JsonValue) -> Result<(), CoreError>;
    /// Answers a server's request.
    ///
    /// # Errors
    ///
    /// `core_offline` when the connection the request came by is gone.
    fn answer(&self, request_id: &str, method: &str, params: JsonValue) -> Result<(), CoreError>;
    /// The next event, in order.
    fn next(&self) -> LocalFuture<'_, LinkEvent>;
}

/// Opens a connection of its own (`browser.tunnel.*`), over whatever way the host is reached.
#[must_use]
pub fn open_link(
    server_id: &str,
    capabilities: &'static [&'static str],
    required: &'static [&'static str],
) -> LocalFuture<'static, Result<Rc<dyn HostLink>, CoreError>> {
    let target = BRIDGE.with(|cell| cell.borrow().hosts.get(server_id).cloned());
    let server_id_owned = server_id.to_owned();
    Box::pin(async move {
        let Some(host) = target else {
            return Err(CoreError::unknown_host(&server_id_owned));
        };
        host.open_dedicated(capabilities, required).await
    })
}

/// The host's main connection (voice, browser host): follows reconnects, telling
/// [`LinkEvent::Closed`] once for each lost connection. Only the events and requests named in
/// `events` arrive at this link; the core's own never do.
///
/// # Errors
///
/// `core_unknown_host` when the core does not know the host.
pub fn main_link(
    server_id: &str,
    events: &'static [&'static str],
) -> Result<Rc<dyn HostLink>, CoreError> {
    let target = BRIDGE.with(|cell| cell.borrow().hosts.get(server_id).cloned());
    let Some(host) = target else {
        return Err(CoreError::unknown_host(server_id));
    };
    Ok(host.attach_main_link(events))
}

/// What a terminal's feed tells its emulator, in order.
#[derive(Debug, Clone)]
pub enum TerminalChunk {
    /// Forget everything: a restored screen follows.
    Reset {
        /// Columns of the restored screen.
        cols: u16,
        /// Rows of the restored screen.
        rows: u16,
    },
    /// Output, as the PTY wrote it.
    Bytes(Vec<u8>),
    /// The process ended.
    Exit,
}

/// The emulator's end of a terminal.
pub trait TerminalFeed: Send {
    /// Takes what came since the last call.
    fn drain(&mut self, into: &mut Vec<TerminalChunk>);
    /// Calls `wake` from any thread when there is more.
    fn on_ready(&mut self, wake: Box<dyn Fn() + Send + Sync>);
    /// Sends typed bytes.
    fn write(&self, bytes: &[u8]);
    /// Tells the size.
    fn resize(&self, cols: u16, rows: u16);
}

/// The feed of `TerminalView.feed`; one emulator at a time.
#[must_use]
pub fn take_terminal_feed(feed: &str) -> Option<Box<dyn TerminalFeed>> {
    let hub = terminal_feed_hub();
    let channel = {
        let guard = hub.lock().ok()?;
        guard.get(feed)?.clone()
    };
    channel.try_claim()
}

// ---------------------------------------------------------------------------
// Internal bridge registry (host targets, connectors, local daemon, terminal feeds)
// ---------------------------------------------------------------------------

/// Internal host hooks registered by `Core` / `HostRuntime` for sibling crates.
pub(crate) trait HostBridgeTarget {
    /// Opens a fresh dedicated connection with explicit capabilities.
    fn open_dedicated(
        &self,
        capabilities: &'static [&'static str],
        required: &'static [&'static str],
    ) -> LocalFuture<'static, Result<Rc<dyn HostLink>, CoreError>>;

    /// Attaches a filtered view of the host's main connection.
    fn attach_main_link(&self, events: &'static [&'static str]) -> Rc<dyn HostLink>;
}

#[derive(Default)]
struct BridgeRegistry {
    connectors: HashMap<HostTransport, Rc<dyn Connector>>,
    local_daemon: Option<LocalDaemon>,
    local_daemon_hook: Option<Rc<dyn Fn(Option<LocalDaemon>)>>,
    hosts: HashMap<String, Rc<dyn HostBridgeTarget>>,
}

thread_local! {
    static BRIDGE: RefCell<BridgeRegistry> = RefCell::new(BridgeRegistry::default());
}

/// Returns the connector registered for `transport`, if any.
#[must_use]
pub(crate) fn connector_for(transport: HostTransport) -> Option<Rc<dyn Connector>> {
    BRIDGE.with(|cell| cell.borrow().connectors.get(&transport).cloned())
}

/// Returns the current local daemon announcement, if any.
#[must_use]
pub(crate) fn local_daemon() -> Option<LocalDaemon> {
    BRIDGE.with(|cell| cell.borrow().local_daemon.clone())
}

/// Registers the core's listener for [`set_local_daemon`] updates.
pub(crate) fn set_local_daemon_hook(hook: Option<Rc<dyn Fn(Option<LocalDaemon>)>>) {
    BRIDGE.with(|cell| {
        cell.borrow_mut().local_daemon_hook = hook;
    });
}

/// Registers a host runtime so [`open_link`] and [`main_link`] can reach it.
pub(crate) fn register_host_bridge(server_id: &str, target: Rc<dyn HostBridgeTarget>) {
    BRIDGE.with(|cell| {
        cell.borrow_mut().hosts.insert(server_id.to_owned(), target);
    });
}

/// Removes a host runtime from the bridge registry.
pub(crate) fn unregister_host_bridge(server_id: &str) {
    BRIDGE.with(|cell| {
        cell.borrow_mut().hosts.remove(server_id);
    });
}

/// Outbound command issued from an emulator holding a [`TerminalFeed`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TerminalOutbound {
    /// Typed PTY bytes (`0x02`).
    Write(Vec<u8>),
    /// Size update (`0x03`).
    Resize {
        /// Columns.
        cols: u16,
        /// Rows.
        rows: u16,
    },
}

struct TerminalFeedState {
    chunks: VecDeque<TerminalChunk>,
    wake: Option<Arc<dyn Fn() + Send + Sync>>,
    outbound: VecDeque<TerminalOutbound>,
    outbound_waker: Option<Waker>,
    closed: bool,
}

/// Thread-safe bidirectional channel connecting `TerminalSession` (engine thread) with a
/// renderer's [`TerminalFeed`] (possibly on another thread).
pub(crate) struct TerminalFeedChannel {
    claimed: AtomicBool,
    /// An emulator held it before: the next one starts empty.
    held_before: AtomicBool,
    state: Mutex<TerminalFeedState>,
}

impl TerminalFeedChannel {
    /// Creates an unclaimed terminal feed channel.
    #[must_use]
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            claimed: AtomicBool::new(false),
            held_before: AtomicBool::new(false),
            state: Mutex::new(TerminalFeedState {
                chunks: VecDeque::new(),
                wake: None,
                outbound: VecDeque::new(),
                outbound_waker: None,
                closed: false,
            }),
        })
    }

    /// Pushes a [`TerminalChunk`] for the emulator and wakes it if a callback is installed.
    pub(crate) fn push_chunk(&self, chunk: TerminalChunk) {
        let wake = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            guard.chunks.push_back(chunk);
            guard.wake.clone()
        };
        if let Some(cb) = wake {
            cb();
        }
    }

    /// Marks the channel closed so the engine outbound pump terminates cleanly.
    pub(crate) fn close(&self) {
        let waker = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            guard.closed = true;
            guard.outbound_waker.take()
        };
        if let Some(w) = waker {
            w.wake();
        }
    }

    /// Awaits the next outbound write/resize issued by the emulator. Writes that queued up are
    /// one write and resizes only their last: a Host ends a connection that floods it.
    pub(crate) fn next_outbound(
        self: &Arc<Self>,
    ) -> LocalFuture<'static, Option<TerminalOutbound>> {
        let this = self.clone();
        Box::pin(poll_fn(move |cx| {
            let Ok(mut guard) = this.state.lock() else {
                return Poll::Ready(None);
            };
            if let Some(mut cmd) = guard.outbound.pop_front() {
                while let Some(next) = guard.outbound.front() {
                    match (&mut cmd, next) {
                        (TerminalOutbound::Write(bytes), TerminalOutbound::Write(more)) => {
                            bytes.extend_from_slice(more);
                        }
                        (TerminalOutbound::Resize { .. }, TerminalOutbound::Resize { .. }) => {
                            cmd = next.clone();
                        }
                        _ => break,
                    }
                    guard.outbound.pop_front();
                }
                return Poll::Ready(Some(cmd));
            }
            if guard.closed {
                return Poll::Ready(None);
            }
            guard.outbound_waker = Some(cx.waker().clone());
            Poll::Pending
        }))
    }

    /// Whether an emulator took this feed at some time.
    pub(crate) fn was_claimed(&self) -> bool {
        self.held_before.load(Ordering::Acquire)
    }

    fn try_claim(self: Arc<Self>) -> Option<Box<dyn TerminalFeed>> {
        if self
            .claimed
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return None;
        }
        self.held_before.store(true, Ordering::Release);
        Some(Box::new(ClaimedTerminalFeed { channel: self }))
    }

    fn push_outbound(&self, cmd: TerminalOutbound) {
        let waker = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            if guard.closed {
                return;
            }
            guard.outbound.push_back(cmd);
            guard.outbound_waker.take()
        };
        if let Some(w) = waker {
            w.wake();
        }
    }
}

struct ClaimedTerminalFeed {
    channel: Arc<TerminalFeedChannel>,
}

impl Drop for ClaimedTerminalFeed {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.channel.state.lock() {
            guard.wake = None;
        }
        self.channel.claimed.store(false, Ordering::Release);
    }
}

impl TerminalFeed for ClaimedTerminalFeed {
    fn drain(&mut self, into: &mut Vec<TerminalChunk>) {
        let Ok(mut guard) = self.channel.state.lock() else {
            return;
        };
        into.extend(guard.chunks.drain(..));
    }

    fn on_ready(&mut self, wake: Box<dyn Fn() + Send + Sync>) {
        let (has_pending, arc_wake) = {
            let Ok(mut guard) = self.channel.state.lock() else {
                return;
            };
            let arc: Arc<dyn Fn() + Send + Sync> = Arc::from(wake);
            guard.wake = Some(arc.clone());
            (!guard.chunks.is_empty(), arc)
        };
        if has_pending {
            arc_wake();
        }
    }

    fn write(&self, bytes: &[u8]) {
        if !bytes.is_empty() {
            self.channel
                .push_outbound(TerminalOutbound::Write(bytes.to_vec()));
        }
    }

    fn resize(&self, cols: u16, rows: u16) {
        self.channel
            .push_outbound(TerminalOutbound::Resize { cols, rows });
    }
}

fn terminal_feed_hub() -> &'static Mutex<HashMap<String, Arc<TerminalFeedChannel>>> {
    static HUB: OnceLock<Mutex<HashMap<String, Arc<TerminalFeedChannel>>>> = OnceLock::new();
    HUB.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Registers a terminal feed channel under `feed_id`.
pub(crate) fn register_terminal_feed(feed_id: String, channel: Arc<TerminalFeedChannel>) {
    if let Ok(mut guard) = terminal_feed_hub().lock() {
        guard.insert(feed_id, channel);
    }
}

/// Unregisters a terminal feed channel and closes its outbound stream.
pub(crate) fn unregister_terminal_feed(feed_id: &str) {
    let removed = terminal_feed_hub()
        .lock()
        .ok()
        .and_then(|mut guard| guard.remove(feed_id));
    if let Some(ch) = removed {
        ch.close();
    }
}

/// Clears thread-local bridge state in unit tests.
#[cfg(test)]
pub(crate) fn reset_bridge_for_tests() {
    BRIDGE.with(|cell| {
        let mut state = cell.borrow_mut();
        state.connectors.clear();
        state.local_daemon = None;
        state.local_daemon_hook = None;
        state.hosts.clear();
    });
}

#[cfg(test)]
mod tests;
