//! Single-connection and 5-channel multiplexed daemon protocol session.
//!
//! Handles:
//! - `hello` / `server_info` handshake with 10 s timeout, protocol 1.0 enforcement, and automatic
//!   single -> 5-channel split fallback (`Hello::single` / `Hello::split` / `Hello::dedicated`).
//! - Method channel routing over the 273-method `ait_wire::methods` table.
//! - Large JSON message chunking (`0x30` `ChunkSender` / `ChunkAssembler`) on the original channel.
//! - Binary file downloads (`0x10..0x12`), acknowledged uploads (`0x40..0x42` + `UploadAck`),
//!   and terminal binary frames (`0x01..0x05`).
//! - Strict retry policy via `ait_wire::retry::decide`: admission retry ONLY on
//!   `resource_exhausted` + `retryable` (100 ms exponential backoff, max 5); NEVER resends on
//!   timeout; fails in-flight writes with `core_connection_lost` (`OutcomeUnknown`) on disconnect.
//! - Incoming `HostCall` routing (`browser.automation.execute.request`) and response answering.

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::future::poll_fn;
use std::rc::Rc;
use std::task::{Poll, Waker};
use std::time::Duration;

use ait_wire::capabilities;
use ait_wire::envelope::{
    ErrorReply, HostCall, MAX_PENDING_REQUESTS, ServerMessage, decode_message, encode_message,
};
use ait_wire::frames::BinaryFrame;
use ait_wire::frames::chunk::{ChunkAssembler, ChunkSender, needs_chunks};
use ait_wire::frames::file::{
    FileBody, FileEncoding, FileFrame, FileMetadata, MAX_FILE_CHUNK_BYTES,
};
use ait_wire::frames::terminal::{TerminalFrame, TerminalOpcode};
use ait_wire::handshake::{
    Hello, MAX_SINGLE_CAPABILITIES, PROTOCOL_OFFER, SINGLE_CONNECTION_CAPABILITY, ServerHello,
    ServerInfo, needs_split_mode,
};
use ait_wire::id::{new_id, valid_id};
use ait_wire::methods::{self, Channel, RELEASE};
use ait_wire::retry::{Decision, Failure, decide};
use serde_json::{Map, Value};

use crate::bridge::LocalFuture;
use crate::net::transport::{Incoming, Outgoing, Socket, SocketDialer};
use crate::time::{self, format_rfc3339, now_ms};
use crate::{CoreError, HostFile, TransferProgress, UploadInput};

/// Maximum wait for `server_info` after sending `hello`.
pub(crate) const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// Default request timeout when caller omits `timeout_ms`.
pub(crate) const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// Timeout waiting for a single `connection.chunk.ack` or `connection.upload.ack`.
const ACK_TIMEOUT: Duration = Duration::from_secs(30);

/// Progress callback invoked during binary file uploads (`0x40..0x42`).
pub(crate) type UploadProgressCallback = Rc<dyn Fn(TransferProgress)>;

/// How a [`DaemonConnection`] should shake hands with the daemon.
#[derive(Debug, Clone)]
pub(crate) enum ConnectMode {
    /// Try single-connection first; automatically fall back to 5-channel split mode if rejected
    /// before `server_info`. When `prefer_split` is true, open 5 split channels directly.
    Auto {
        /// Whether this endpoint previously required split mode.
        prefer_split: bool,
    },
    /// Dedicated connection declaring explicit capabilities and required capabilities (e.g.
    /// `browser.tunnel.*`).
    Dedicated {
        /// Capabilities announced in `hello.capabilities`.
        capabilities: Vec<&'static str>,
        /// Required capabilities announced in `hello.required_capabilities`.
        required: Vec<&'static str>,
    },
}

/// Owned incoming binary terminal frame dispatched to terminal handlers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct IncomingTerminalFrame {
    /// Terminal frame opcode (`Output`, `Snapshot`, `Restore`, etc.).
    pub opcode: TerminalOpcode,
    /// Slot allocated by `terminal.subscribe.request`.
    pub slot: u8,
    /// Raw payload bytes.
    pub payload: Vec<u8>,
}

/// Inbound non-RPC messages delivered by a [`DaemonConnection`].
#[derive(Debug, Clone)]
pub(crate) enum DaemonEvent {
    /// Canonical protocol event (`agent.stream`, `agent.permission.request`, etc.).
    Event {
        /// Canonical SDK method name.
        method: String,
        /// Event parameters.
        params: Value,
    },
    /// Inbound daemon-to-client request (`browser.automation.execute.request`).
    HostCall(HostCall),
    /// Binary terminal frame (`0x01..0x05`).
    Terminal(IncomingTerminalFrame),
    /// Connection terminated (one terminal event at the end of the stream).
    Closed(CoreError),
}

/// One-shot signal resolved on the single-threaded engine/test executor.
struct Oneshot<T> {
    state: Rc<RefCell<OneshotInner<T>>>,
}

struct OneshotInner<T> {
    value: Option<T>,
    waker: Option<Waker>,
}

impl<T> Oneshot<T> {
    fn channel() -> (OneshotSender<T>, Self) {
        let state = Rc::new(RefCell::new(OneshotInner {
            value: None,
            waker: None,
        }));
        (
            OneshotSender {
                state: state.clone(),
            },
            Self { state },
        )
    }

    async fn recv(self) -> Option<T> {
        let state = self.state;
        poll_fn(move |cx| {
            let mut guard = state.borrow_mut();
            if let Some(val) = guard.value.take() {
                return Poll::Ready(Some(val));
            }
            if Rc::strong_count(&state) == 1 {
                return Poll::Ready(None);
            }
            guard.waker = Some(cx.waker().clone());
            Poll::Pending
        })
        .await
    }
}

struct OneshotSender<T> {
    state: Rc<RefCell<OneshotInner<T>>>,
}

impl<T> OneshotSender<T> {
    fn send(self, value: T) {
        let mut guard = self.state.borrow_mut();
        guard.value = Some(value);
        if let Some(waker) = guard.waker.take() {
            waker.wake();
        }
    }
}

impl<T> Drop for OneshotSender<T> {
    fn drop(&mut self) {
        let mut guard = self.state.borrow_mut();
        if let Some(waker) = guard.waker.take() {
            waker.wake();
        }
    }
}

/// Unbounded local async queue for [`DaemonEvent`]s.
#[derive(Default)]
struct EventQueue {
    items: VecDeque<DaemonEvent>,
    closed: Option<CoreError>,
    waker: Option<Waker>,
}

impl EventQueue {
    fn push(&mut self, event: DaemonEvent) {
        if self.closed.is_some() {
            return;
        }
        if let DaemonEvent::Closed(ref err) = event {
            self.closed = Some(err.clone());
        }
        self.items.push_back(event);
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
    }
}

#[derive(Debug)]
enum PendingOutcome {
    Ok(Value),
    WireError(ErrorReply),
    TransportLost(CoreError),
}

struct PendingDownload {
    metadata: Option<FileMetadata>,
    bytes: Vec<u8>,
    max_bytes: Option<u64>,
    exceeded: bool,
    tx: Option<OneshotSender<Result<HostFile, CoreError>>>,
}

/// Channel layout of an established [`DaemonConnection`].
enum ChannelLayout {
    Single(Rc<dyn Socket>),
    Split([Rc<dyn Socket>; 5]),
}

impl ChannelLayout {
    fn is_split(&self) -> bool {
        matches!(self, Self::Split(_))
    }

    fn channel_count(&self) -> usize {
        match self {
            Self::Single(_) => 1,
            Self::Split(_) => 5,
        }
    }

    fn socket(&self, idx: usize) -> &Rc<dyn Socket> {
        match self {
            Self::Single(sock) => sock,
            Self::Split(sockets) => &sockets[idx.min(4)],
        }
    }

    fn index_for_channel(&self, channel: Option<Channel>) -> usize {
        match self {
            Self::Single(_) => 0,
            Self::Split(_) => channel.map_or(0, Channel::index),
        }
    }

    fn close_all(&self, code: u16, reason: &str) {
        for idx in 0..self.channel_count() {
            let _ = self.socket(idx).send(Outgoing::Close {
                code,
                reason: reason.to_owned(),
            });
        }
    }
}

struct ConnectionState {
    layout: ChannelLayout,
    hello: ServerHello,
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    negotiated_all: Vec<String>,
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    used_split_mode: bool,
    remember_split: bool,
    closed: bool,
    close_error: Option<CoreError>,
    next_chunk_id: u32,
    pending: HashMap<String, OneshotSender<PendingOutcome>>,
    chunk_acks: HashMap<(u32, u32), OneshotSender<Result<(), CoreError>>>,
    upload_acks: HashMap<(String, u8), OneshotSender<Result<(), CoreError>>>,
    downloads: HashMap<String, PendingDownload>,
    subscription_channels: HashMap<String, usize>,
    events: EventQueue,
    event_sinks: Vec<Rc<RefCell<EventQueue>>>,
}

impl ConnectionState {
    fn emit(&mut self, event: DaemonEvent) {
        self.events.push(event.clone());
        for sink in &self.event_sinks {
            sink.borrow_mut().push(event.clone());
        }
    }

    fn fail_all(&mut self, err: CoreError) {
        if self.closed {
            return;
        }
        self.closed = true;
        self.close_error = Some(err.clone());
        self.layout.close_all(1001, &err.message);

        let pending = std::mem::take(&mut self.pending);
        for (_, tx) in pending {
            tx.send(PendingOutcome::TransportLost(err.clone()));
        }
        let chunk_acks = std::mem::take(&mut self.chunk_acks);
        for (_, tx) in chunk_acks {
            tx.send(Err(err.clone()));
        }
        let upload_acks = std::mem::take(&mut self.upload_acks);
        for (_, tx) in upload_acks {
            tx.send(Err(err.clone()));
        }
        let downloads = std::mem::take(&mut self.downloads);
        for (_, mut dl) in downloads {
            if let Some(tx) = dl.tx.take() {
                tx.send(Err(err.clone()));
            }
        }
        self.emit(DaemonEvent::Closed(err));
    }
}

/// An established physical daemon connection (single, 5-channel split, or dedicated).
#[derive(Clone)]
pub(crate) struct DaemonConnection {
    inner: Rc<RefCell<ConnectionState>>,
    driven: Rc<Cell<bool>>,
}

impl DaemonConnection {
    /// Connects and completes the daemon handshake (`hello` -> `server_info`).
    ///
    /// In [`ConnectMode::Auto`] with `prefer_split: false`, tries single-connection mode first and
    /// falls back to 5-channel split mode if the daemon errors or closes before `server_info`.
    pub(crate) async fn connect(
        dialer: &dyn SocketDialer,
        client_id: &str,
        mode: ConnectMode,
    ) -> Result<Self, CoreError> {
        match mode {
            ConnectMode::Auto { prefer_split: true } => {
                Self::connect_split(dialer, client_id, true).await
            }
            ConnectMode::Auto {
                prefer_split: false,
            } => {
                let hello = Hello::single(client_id)
                    .encode()
                    .map_err(|err| CoreError::invalid_input(err.to_string()))?;
                match Self::dial_and_handshake(dialer, &hello, &[]).await {
                    Ok((socket, server_hello)) => {
                        let negotiated_all = server_hello.negotiated_capabilities.clone();
                        Ok(Self::from_parts(
                            ChannelLayout::Single(socket),
                            server_hello,
                            negotiated_all,
                            false,
                            false,
                        ))
                    }
                    Err(
                        HandshakeAttemptError::ProtocolRejected(err)
                        | HandshakeAttemptError::DialFailed(err),
                    ) => Err(err),
                    Err(HandshakeAttemptError::BeforeServerInfo { remember_split, .. }) => {
                        Self::connect_split(dialer, client_id, remember_split).await
                    }
                }
            }
            ConnectMode::Dedicated {
                capabilities,
                required,
            } => {
                let hello = encode_dedicated_hello(client_id, &capabilities, &required)?;
                let (socket, server_hello) = Self::dial_and_handshake(dialer, &hello, &[])
                    .await
                    .map_err(HandshakeAttemptError::into_core_error)?;
                let negotiated_all = server_hello.negotiated_capabilities.clone();
                Ok(Self::from_parts(
                    ChannelLayout::Single(socket),
                    server_hello,
                    negotiated_all,
                    false,
                    false,
                ))
            }
        }
    }

    async fn connect_split(
        dialer: &dyn SocketDialer,
        client_id: &str,
        remember_split: bool,
    ) -> Result<Self, CoreError> {
        let mut sockets: Vec<Rc<dyn Socket>> = Vec::with_capacity(5);
        let mut first_hello: Option<ServerHello> = None;
        let mut negotiated_all: Vec<String> = Vec::new();

        for channel in Channel::ALL {
            let hello = Hello::split(client_id, channel)
                .encode()
                .map_err(|err| CoreError::invalid_input(err.to_string()))?;
            let (sock, server_hello) = Self::dial_and_handshake(dialer, &hello, &[])
                .await
                .map_err(|err| {
                    for opened in &sockets {
                        let _ = opened.send(Outgoing::Close {
                            code: 1001,
                            reason: "split handshake aborted".to_owned(),
                        });
                    }
                    err.into_core_error()
                })?;

            if let Some(ref primary) = first_hello {
                if let Err(err) = primary.check_same_daemon(&server_hello) {
                    let _ = sock.send(Outgoing::Close {
                        code: 1001,
                        reason: err.to_string(),
                    });
                    for opened in &sockets {
                        let _ = opened.send(Outgoing::Close {
                            code: 1001,
                            reason: err.to_string(),
                        });
                    }
                    return Err(CoreError::offline(err.to_string()));
                }
            } else {
                first_hello = Some(server_hello.clone());
            }

            for cap in server_hello.negotiated_capabilities {
                if !negotiated_all.contains(&cap) {
                    negotiated_all.push(cap);
                }
            }
            sockets.push(sock);
        }

        let primary = first_hello.ok_or_else(|| CoreError::offline("Split handshake empty."))?;
        let array: [Rc<dyn Socket>; 5] = sockets
            .try_into()
            .map_err(|_| CoreError::offline("Expected 5 split channels."))?;

        Ok(Self::from_parts(
            ChannelLayout::Split(array),
            primary,
            negotiated_all,
            true,
            remember_split,
        ))
    }

    async fn dial_and_handshake(
        dialer: &dyn SocketDialer,
        hello_text: &str,
        subprotocols: &[String],
    ) -> Result<(Rc<dyn Socket>, ServerHello), HandshakeAttemptError> {
        let socket = dialer
            .dial(subprotocols)
            .await
            .map_err(HandshakeAttemptError::DialFailed)?;
        if socket.send(Outgoing::Text(hello_text.to_owned())).is_err() {
            return Err(HandshakeAttemptError::BeforeServerInfo {
                error: CoreError::offline("Socket closed before sending hello."),
                remember_split: false,
            });
        }

        let Ok(incoming) = time::timeout(HANDSHAKE_TIMEOUT, socket.next()).await else {
            let _ = socket.send(Outgoing::Close {
                code: 1001,
                reason: "handshake timeout".to_owned(),
            });
            return Err(HandshakeAttemptError::DialFailed(CoreError::timeout(
                "Timed out waiting for daemon server_info handshake.",
            )));
        };

        match incoming {
            Incoming::Text(text) => match decode_message(&text) {
                Ok(ServerMessage::Hello(hello)) => {
                    if let Err(err) = hello.check_protocol() {
                        let _ = socket.send(Outgoing::Close {
                            code: 1002,
                            reason: err.to_string(),
                        });
                        return Err(HandshakeAttemptError::ProtocolRejected(CoreError::new(
                            "unsupported_protocol",
                            err.to_string(),
                            false,
                        )));
                    }
                    Ok((socket, *hello))
                }
                Ok(ServerMessage::Error(reply)) => {
                    let remember_split = needs_split_mode(&reply.code);
                    let _ = socket.send(Outgoing::Close {
                        code: 1000,
                        reason: "handshake refused".to_owned(),
                    });
                    Err(HandshakeAttemptError::BeforeServerInfo {
                        error: CoreError::from_wire(&reply),
                        remember_split,
                    })
                }
                Ok(_) => {
                    let _ = socket.send(Outgoing::Close {
                        code: 1002,
                        reason: "unexpected message before server_info".to_owned(),
                    });
                    Err(HandshakeAttemptError::BeforeServerInfo {
                        error: CoreError::offline("Unexpected daemon frame before server_info."),
                        remember_split: false,
                    })
                }
                Err(err) => {
                    let _ = socket.send(Outgoing::Close {
                        code: 1002,
                        reason: err.to_string(),
                    });
                    Err(HandshakeAttemptError::BeforeServerInfo {
                        error: CoreError::offline(format!("Malformed server_info envelope: {err}")),
                        remember_split: false,
                    })
                }
            },
            Incoming::Binary(_) => {
                let _ = socket.send(Outgoing::Close {
                    code: 1002,
                    reason: "binary frame before server_info".to_owned(),
                });
                Err(HandshakeAttemptError::BeforeServerInfo {
                    error: CoreError::offline("Daemon sent binary frame before server_info."),
                    remember_split: false,
                })
            }
            Incoming::Closed { code, reason } => Err(HandshakeAttemptError::BeforeServerInfo {
                error: CoreError::offline(format!(
                    "Connection closed before server_info ({code}): {reason}"
                )),
                remember_split: false,
            }),
        }
    }

    fn from_parts(
        layout: ChannelLayout,
        hello: ServerHello,
        negotiated_all: Vec<String>,
        used_split_mode: bool,
        remember_split: bool,
    ) -> Self {
        Self {
            inner: Rc::new(RefCell::new(ConnectionState {
                layout,
                hello,
                negotiated_all,
                used_split_mode,
                remember_split,
                closed: false,
                close_error: None,
                next_chunk_id: 1,
                pending: HashMap::new(),
                chunk_acks: HashMap::new(),
                upload_acks: HashMap::new(),
                downloads: HashMap::new(),
                subscription_channels: HashMap::new(),
                events: EventQueue::default(),
                event_sinks: Vec::new(),
            })),
            driven: Rc::new(Cell::new(false)),
        }
    }

    /// Daemon handshake metadata.
    #[must_use]
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    pub(crate) fn server_hello(&self) -> ServerHello {
        self.inner.borrow().hello.clone()
    }

    /// Daemon [`ServerInfo`].
    #[must_use]
    pub(crate) fn server_info(&self) -> ServerInfo {
        self.inner.borrow().hello.info.clone()
    }

    /// The role of a guest as the handshake told it (`custom` for a custom grant), and the
    /// methods the grant allows. aitd filters `implemented_capabilities` to those; a role this
    /// client does not know allows none.
    pub(crate) fn guest_grant(&self) -> (Option<String>, Vec<String>) {
        let state = self.inner.borrow();
        let Some(grant) = state.hello.share_permission.as_ref() else {
            return (None, Vec::new());
        };
        let (role, known) = match grant.as_str() {
            Some(role) => (
                role,
                matches!(role, "viewer" | "submitter" | "collaborator" | "operate"),
            ),
            None => ("custom", grant.get("custom").is_some()),
        };
        let allows = if known {
            state.hello.info.implemented_capabilities.clone()
        } else {
            Vec::new()
        };
        (Some(role.to_owned()), allows)
    }

    /// Whether this connection negotiated 5-channel split mode.
    #[must_use]
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    pub(crate) fn is_split_mode(&self) -> bool {
        self.inner.borrow().used_split_mode
    }

    /// Whether this endpoint should remember split mode for future reconnects.
    #[must_use]
    pub(crate) fn should_remember_split(&self) -> bool {
        self.inner.borrow().remember_split
    }

    /// Whether this connection is closed.
    #[must_use]
    pub(crate) fn is_closed(&self) -> bool {
        self.inner.borrow().closed
    }

    /// Whether this connection negotiated and the daemon implements `method`.
    #[must_use]
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    pub(crate) fn supports_method(&self, method: &str) -> bool {
        let state = self.inner.borrow();
        state.hello.info.implements(method) && state.negotiated_all.iter().any(|cap| cap == method)
    }

    /// Drives the inbound reader loop across all channels until the connection closes.
    ///
    /// Must be spawned or polled concurrently while sending requests or awaiting events.
    pub(crate) fn drive(&self) -> LocalFuture<'static, CoreError> {
        let inner = self.inner.clone();
        let already = self.driven.replace(true);
        Box::pin(async move {
            if already {
                return CoreError::connection_lost("Connection driver already running.");
            }
            let count = inner.borrow().layout.channel_count();
            if count == 1 {
                let socket = inner.borrow().layout.socket(0).clone();
                drive_channel(inner.clone(), 0, socket).await;
            } else {
                // Poll all 5 split channels concurrently in one local task.
                let mut futs: Vec<LocalFuture<'static, ()>> = (0..count)
                    .map(|idx| {
                        let socket = inner.borrow().layout.socket(idx).clone();
                        let state = inner.clone();
                        let fut: LocalFuture<'static, ()> =
                            Box::pin(drive_channel(state, idx, socket));
                        fut
                    })
                    .collect();
                poll_fn(move |cx| {
                    let mut all_done = true;
                    for fut in &mut futs {
                        if fut.as_mut().poll(cx).is_pending() {
                            all_done = false;
                        }
                    }
                    if all_done {
                        Poll::Ready(())
                    } else {
                        Poll::Pending
                    }
                })
                .await;
            }

            inner
                .borrow()
                .close_error
                .clone()
                .unwrap_or_else(|| CoreError::connection_lost("Connection closed."))
        })
    }

    /// Closes the connection and fails all pending in-flight operations with `core_connection_lost`.
    pub(crate) fn close(&self, reason: &str) {
        self.inner
            .borrow_mut()
            .fail_all(CoreError::connection_lost(reason));
    }

    /// Awaits the next inbound [`DaemonEvent`] on the primary event stream.
    pub(crate) fn next_event(&self) -> LocalFuture<'_, DaemonEvent> {
        let inner = self.inner.clone();
        Box::pin(poll_fn(move |cx| {
            let mut guard = inner.borrow_mut();
            if let Some(ev) = guard.events.items.pop_front() {
                return Poll::Ready(ev);
            }
            if let Some(ref err) = guard.events.closed {
                return Poll::Ready(DaemonEvent::Closed(err.clone()));
            }
            guard.events.waker = Some(cx.waker().clone());
            Poll::Pending
        }))
    }

    /// Creates a secondary subscriber queue that receives a copy of all future [`DaemonEvent`]s.
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    pub(crate) fn subscribe_events(&self) -> ConnectionEventReader {
        let queue = Rc::new(RefCell::new(EventQueue::default()));
        {
            let mut guard = self.inner.borrow_mut();
            if let Some(ref err) = guard.close_error {
                queue.borrow_mut().push(DaemonEvent::Closed(err.clone()));
            } else {
                guard.event_sinks.push(queue.clone());
            }
        }
        ConnectionEventReader { queue }
    }

    /// Sends a protocol request with strict retry and timeout enforcement (`ait_wire::retry`).
    ///
    /// - Admission retries (`resource_exhausted` + `retryable`) follow `100 ms * 2^n` up to 5
    ///   retries when `spec.retries_admission()` is true.
    /// - Timeouts NEVER resend; returns `core_timeout` (`OutcomeUnknown`).
    /// - Disconnects fail with `core_connection_lost` (`OutcomeUnknown`); callers decide whether to
    ///   replay `replay_safe()` queries on a new connection.
    pub(crate) async fn request(
        &self,
        method: &str,
        params: Value,
        timeout_override: Option<Duration>,
    ) -> Result<Value, CoreError> {
        let spec = methods::lookup(method).ok_or_else(|| {
            CoreError::unsupported(format!("Unknown protocol method `{method}`."))
        })?;
        let params_map = value_to_map(params)?;
        let effective_timeout = timeout_override.or_else(|| spec.timeout(&params_map));
        let channel_idx = self.resolve_channel(method, &params_map);

        let mut retries: u32 = 0;
        loop {
            let (outgoing, rx) = {
                let mut guard = self.inner.borrow_mut();
                if guard.closed {
                    return Err(CoreError::offline("Host connection is closed."));
                }
                if guard.pending.len() >= MAX_PENDING_REQUESTS {
                    return Err(CoreError::new(
                        "resource_exhausted",
                        "Too many pending requests on connection.",
                        true,
                    ));
                }
                let host_info = guard.hello.info.clone();
                let encoded = encode_message(method, None, params_map.clone(), &host_info)
                    .map_err(|err| CoreError::invalid_input(err.to_string()))?;
                let req_id = encoded
                    .request_id
                    .clone()
                    .ok_or_else(|| CoreError::invalid_input("Request has no request_id."))?;
                let (tx, rx) = Oneshot::channel();
                guard.pending.insert(req_id, tx);
                (encoded, rx)
            };

            let req_id = outgoing
                .request_id
                .clone()
                .ok_or_else(|| CoreError::invalid_input("Request has no request_id."))?;

            if let Err(err) = self.send_json_text(channel_idx, outgoing.text).await {
                self.inner.borrow_mut().pending.remove(&req_id);
                return Err(err);
            }

            let outcome = if let Some(limit) = effective_timeout {
                match time::timeout(limit, rx.recv()).await {
                    Ok(Some(out)) => out,
                    Ok(None) => PendingOutcome::TransportLost(CoreError::connection_lost(
                        "Connection closed while waiting for response.",
                    )),
                    Err(()) => {
                        self.inner.borrow_mut().pending.remove(&req_id);
                        // Verify policy: timeout ALWAYS yields OutcomeUnknown and NEVER resends.
                        debug_assert_eq!(
                            decide(spec, Failure::TimedOut, retries),
                            Decision::OutcomeUnknown
                        );
                        return Err(CoreError::timeout(format!(
                            "Request `{method}` timed out after {} ms.",
                            limit.as_millis()
                        )));
                    }
                }
            } else {
                match rx.recv().await {
                    Some(out) => out,
                    None => PendingOutcome::TransportLost(CoreError::connection_lost(
                        "Connection closed while waiting for response.",
                    )),
                }
            };

            match outcome {
                PendingOutcome::Ok(result) => {
                    // Remember channel ownership for subscriptions so release travels on same channel.
                    if let Some(sub_id) = result.get("subscriptionId").and_then(Value::as_str) {
                        self.inner
                            .borrow_mut()
                            .subscription_channels
                            .insert(sub_id.to_owned(), channel_idx);
                    }
                    if method == RELEASE
                        && let Some(sub_id) =
                            params_map.get("subscriptionId").and_then(Value::as_str)
                    {
                        self.inner.borrow_mut().subscription_channels.remove(sub_id);
                    }
                    return Ok(result);
                }
                PendingOutcome::WireError(reply) => {
                    match decide(spec, Failure::Refused(&reply), retries) {
                        Decision::RetryAfter(delay) => {
                            retries = retries.saturating_add(1);
                            time::sleep(delay).await;
                        }
                        Decision::Fail | Decision::OutcomeUnknown | Decision::AskAgain => {
                            return Err(CoreError::from_wire(&reply));
                        }
                    }
                }
                PendingOutcome::TransportLost(err) => {
                    // Check wire retry policy; never resend transparently on the dead socket.
                    let _ = decide(spec, Failure::ConnectionLost, retries);
                    return Err(err);
                }
            }
        }
    }

    /// Sends a one-way protocol event.
    pub(crate) fn send_event(&self, method: &str, params: Value) -> Result<(), CoreError> {
        let params_map = value_to_map(params)?;
        let (channel_idx, outgoing, socket) = {
            let guard = self.inner.borrow();
            if guard.closed {
                return Err(CoreError::offline("Host connection is closed."));
            }
            let encoded = encode_message(method, None, params_map, &guard.hello.info)
                .map_err(|err| CoreError::invalid_input(err.to_string()))?;
            let idx = guard.layout.index_for_channel(encoded.spec.channel());
            let sock = guard.layout.socket(idx).clone();
            (idx, encoded, sock)
        };
        if needs_chunks(&outgoing.text) {
            return Err(CoreError::invalid_input(format!(
                "Event `{method}` exceeds 1 MiB single-frame limit on channel {channel_idx}."
            )));
        }
        socket
            .send(Outgoing::Text(outgoing.text))
            .map_err(|_| CoreError::offline("Host connection is closed."))
    }

    /// Sends a response answering a daemon [`HostCall`] (such as
    /// `browser.automation.execute.response`).
    pub(crate) fn answer_host_call(
        &self,
        request_id: &str,
        method: &str,
        params: Value,
    ) -> Result<(), CoreError> {
        let params_map = value_to_map(params)?;
        let (outgoing, socket) = {
            let guard = self.inner.borrow();
            if guard.closed {
                return Err(CoreError::offline("Host connection is closed."));
            }
            let encoded = encode_message(method, Some(request_id), params_map, &guard.hello.info)
                .map_err(|err| CoreError::invalid_input(err.to_string()))?;
            let idx = guard.layout.index_for_channel(encoded.spec.channel());
            let sock = guard.layout.socket(idx).clone();
            (encoded, sock)
        };
        socket
            .send(Outgoing::Text(outgoing.text))
            .map_err(|_| CoreError::offline("Host connection is closed."))
    }

    /// Sends a binary terminal frame (`0x01..0x05`) on `Channel::Workspaces` (or single socket).
    pub(crate) fn send_terminal_frame(&self, frame: &TerminalFrame<'_>) -> Result<(), CoreError> {
        let socket = {
            let guard = self.inner.borrow();
            if guard.closed {
                return Err(CoreError::offline("Host connection is closed."));
            }
            let idx = guard
                .layout
                .index_for_channel(Channel::of_binary(frame.opcode as u8));
            guard.layout.socket(idx).clone()
        };
        socket
            .send(Outgoing::Binary(frame.encode()))
            .map_err(|_| CoreError::offline("Host connection is closed."))
    }

    /// Measures round-trip latency via `connection.ping`.
    pub(crate) async fn ping(&self, timeout: Duration) -> Result<u32, CoreError> {
        let started = now_ms();
        #[expect(
            clippy::cast_possible_truncation,
            reason = "epoch milliseconds fit in i64"
        )]
        let params = serde_json::json!({ "clientSentAt": started as i64 });
        let _ = self
            .request("connection.ping", params, Some(timeout))
            .await?;
        let elapsed = (now_ms() - started).max(0.0);
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "elapsed latency is clamped to non-negative milliseconds"
        )]
        Ok((elapsed as u64).min(u64::from(u32::MAX)) as u32)
    }

    /// Reads a workspace file via `fs.explorer.request` and binary file frames (`0x10..0x12`).
    pub(crate) async fn read_file(&self, params: Value) -> Result<HostFile, CoreError> {
        let params_map = value_to_map(params)?;
        let max_bytes = params_map.get("maxBytes").and_then(Value::as_u64);
        let req_id = new_id();
        let (tx, dl_rx) = Oneshot::channel();
        let (rpc_tx, rpc_rx) = Oneshot::channel();

        let (channel_idx, outgoing) = {
            let mut guard = self.inner.borrow_mut();
            if guard.closed {
                return Err(CoreError::offline("Host connection is closed."));
            }
            let encoded = encode_message(
                "fs.explorer.request",
                Some(&req_id),
                params_map,
                &guard.hello.info,
            )
            .map_err(|err| CoreError::invalid_input(err.to_string()))?;
            let idx = guard.layout.index_for_channel(encoded.spec.channel());
            guard.pending.insert(req_id.clone(), rpc_tx);
            guard.downloads.insert(
                req_id.clone(),
                PendingDownload {
                    metadata: None,
                    bytes: Vec::new(),
                    max_bytes,
                    exceeded: false,
                    tx: Some(tx),
                },
            );
            (idx, encoded)
        };

        if let Err(err) = self.send_json_text(channel_idx, outgoing.text).await {
            let mut guard = self.inner.borrow_mut();
            guard.pending.remove(&req_id);
            guard.downloads.remove(&req_id);
            return Err(err);
        }

        // Wait for either the binary stream completion or the JSON response/error.
        let mut dl_fut = std::pin::pin!(dl_rx.recv());
        let mut rpc_fut = std::pin::pin!(rpc_rx.recv());
        let mut timer = std::pin::pin!(time::sleep(DEFAULT_REQUEST_TIMEOUT));
        let mut rpc_result: Option<Result<Value, CoreError>> = None;

        let file_res = poll_fn(|cx| {
            if let Poll::Ready(Some(file_outcome)) = dl_fut.as_mut().poll(cx) {
                return Poll::Ready(file_outcome);
            }
            if rpc_result.is_none()
                && let Poll::Ready(opt) = rpc_fut.as_mut().poll(cx)
            {
                match opt {
                    Some(PendingOutcome::Ok(val)) => {
                        if let Some(error) = val.get("error").and_then(Value::as_str)
                            && !error.is_empty()
                        {
                            return Poll::Ready(Err(CoreError::new(
                                "file_read_failed",
                                error,
                                false,
                            )));
                        }
                        // If daemon returned inline file payload without binary frames, decode it.
                        if let Some(inline) = decode_inline_host_file(&val) {
                            if max_bytes.is_some_and(|limit| {
                                u64::try_from(inline.bytes.len()).unwrap_or(u64::MAX) > limit
                            }) {
                                return Poll::Ready(Err(file_too_large_error()));
                            }
                            return Poll::Ready(Ok(inline));
                        }
                        rpc_result = Some(Ok(val));
                    }
                    Some(PendingOutcome::WireError(reply)) => {
                        return Poll::Ready(Err(CoreError::from_wire(&reply)));
                    }
                    Some(PendingOutcome::TransportLost(err)) => {
                        return Poll::Ready(Err(err));
                    }
                    None => {
                        return Poll::Ready(Err(CoreError::connection_lost(
                            "Connection closed during file read.",
                        )));
                    }
                }
            }
            if timer.as_mut().poll(cx).is_ready() {
                return Poll::Ready(Err(CoreError::timeout("Timed out reading file from host.")));
            }
            Poll::Pending
        })
        .await;

        let mut guard = self.inner.borrow_mut();
        guard.pending.remove(&req_id);
        guard.downloads.remove(&req_id);
        file_res
    }

    /// Uploads a file using `file.upload.request` and acknowledged `0x40..0x42` binary frames.
    #[expect(
        clippy::too_many_lines,
        reason = "one state machine step; split with its protocol fixes"
    )]
    pub(crate) async fn upload(
        &self,
        file: UploadInput,
        on_progress: Option<UploadProgressCallback>,
    ) -> Result<Value, CoreError> {
        let req_id = new_id();
        let total = file.bytes.len();
        #[expect(
            clippy::cast_precision_loss,
            reason = "file sizes fit cleanly in IEEE-754 f64 safe integer range"
        )]
        let total_f64 = total as f64;
        let encoding = if std::str::from_utf8(&file.bytes).is_ok() {
            FileEncoding::Utf8
        } else {
            FileEncoding::Binary
        };
        let metadata = FileMetadata {
            mime: if file.mime.is_empty() {
                "application/octet-stream".to_owned()
            } else {
                file.mime.clone()
            },
            size: u64::try_from(total).unwrap_or(u64::MAX),
            encoding,
            modified_at: format_rfc3339(now_ms()),
            revision: None,
            file_name: Some(file.name.clone()),
        };

        let mut params_map = Map::new();
        params_map.insert("fileName".to_owned(), Value::String(file.name.clone()));
        params_map.insert("mimeType".to_owned(), Value::String(metadata.mime.clone()));
        params_map.insert("size".to_owned(), Value::from(metadata.size));
        params_map.insert(
            "modifiedAt".to_owned(),
            Value::String(metadata.modified_at.clone()),
        );

        let (rpc_tx, rpc_rx) = Oneshot::channel();
        let (channel_idx, outgoing, socket, acknowledged) = {
            let mut guard = self.inner.borrow_mut();
            if guard.closed {
                return Err(CoreError::offline("Host connection is closed."));
            }
            let ack = guard
                .hello
                .info
                .has_feature(capabilities::server::CLIENT_MESSAGE_CHUNKS);
            let encoded = encode_message(
                "file.upload.request",
                Some(&req_id),
                params_map,
                &guard.hello.info,
            )
            .map_err(|err| CoreError::invalid_input(err.to_string()))?;
            let idx = guard.layout.index_for_channel(encoded.spec.channel());
            let sock = guard.layout.socket(idx).clone();
            guard.pending.insert(req_id.clone(), rpc_tx);
            (idx, encoded, sock, ack)
        };

        // 1. Send the JSON request announcing the upload.
        if let Err(err) = self.send_json_text(channel_idx, outgoing.text).await {
            self.inner.borrow_mut().pending.remove(&req_id);
            return Err(err);
        }

        // 2. Send Begin frame (0x40 when acknowledged, 0x10 otherwise).
        let begin_frame = FileFrame {
            request_id: &req_id,
            acknowledged,
            body: FileBody::Begin(metadata),
        };
        if let Err(err) = self
            .send_file_frame(&socket, &req_id, &begin_frame, acknowledged)
            .await
        {
            self.inner.borrow_mut().pending.remove(&req_id);
            return Err(err);
        }

        // 3. Stream Data frames (0x41 / 0x11) in <= 256 KiB chunks with progress notifications.
        let mut sent: usize = 0;
        for chunk in file.bytes.chunks(MAX_FILE_CHUNK_BYTES) {
            let data_frame = FileFrame {
                request_id: &req_id,
                acknowledged,
                body: FileBody::Data(chunk),
            };
            if let Err(err) = self
                .send_file_frame(&socket, &req_id, &data_frame, acknowledged)
                .await
            {
                self.inner.borrow_mut().pending.remove(&req_id);
                return Err(err);
            }
            sent = sent.saturating_add(chunk.len());
            if let Some(ref cb) = on_progress {
                #[expect(
                    clippy::cast_precision_loss,
                    reason = "byte counts fit in IEEE-754 f64 safe integer range"
                )]
                cb(TransferProgress {
                    done: sent as f64,
                    total: total_f64,
                });
            }
        }

        // 4. Send End frame (0x42 / 0x12).
        let end_frame = FileFrame {
            request_id: &req_id,
            acknowledged,
            body: FileBody::End,
        };
        if let Err(err) = self
            .send_file_frame(&socket, &req_id, &end_frame, acknowledged)
            .await
        {
            self.inner.borrow_mut().pending.remove(&req_id);
            return Err(err);
        }

        if sent == 0
            && let Some(ref cb) = on_progress
        {
            cb(TransferProgress {
                done: 0.0,
                total: total_f64,
            });
        }

        // 5. Await the daemon's final JSON response.
        let upload_timeout = Duration::from_mins(30);
        match time::timeout(upload_timeout, rpc_rx.recv()).await {
            Ok(Some(PendingOutcome::Ok(val))) => Ok(val),
            Ok(Some(PendingOutcome::WireError(reply))) => Err(CoreError::from_wire(&reply)),
            Ok(Some(PendingOutcome::TransportLost(err))) => Err(err),
            Ok(None) => Err(CoreError::connection_lost(
                "Connection closed before upload completed.",
            )),
            Err(()) => {
                self.inner.borrow_mut().pending.remove(&req_id);
                Err(CoreError::timeout("File upload timed out."))
            }
        }
    }

    async fn send_file_frame(
        &self,
        socket: &Rc<dyn Socket>,
        req_id: &str,
        frame: &FileFrame<'_>,
        acknowledged: bool,
    ) -> Result<(), CoreError> {
        let encoded = frame
            .encode()
            .map_err(|err| CoreError::invalid_input(err.to_string()))?;
        let ack_rx = if acknowledged {
            let (tx, rx) = Oneshot::channel();
            self.inner
                .borrow_mut()
                .upload_acks
                .insert((req_id.to_owned(), frame.opcode()), tx);
            Some(rx)
        } else {
            None
        };

        if socket.send(Outgoing::Binary(encoded)).is_err() {
            self.inner
                .borrow_mut()
                .upload_acks
                .remove(&(req_id.to_owned(), frame.opcode()));
            return Err(CoreError::connection_lost(
                "Connection closed while sending upload frame.",
            ));
        }

        if let Some(rx) = ack_rx {
            match time::timeout(ACK_TIMEOUT, rx.recv()).await {
                Ok(Some(Ok(()))) => Ok(()),
                Ok(Some(Err(err))) => Err(err),
                Ok(None) => Err(CoreError::connection_lost(
                    "Connection closed while waiting for upload acknowledgement.",
                )),
                Err(()) => {
                    self.inner
                        .borrow_mut()
                        .upload_acks
                        .remove(&(req_id.to_owned(), frame.opcode()));
                    Err(CoreError::timeout(
                        "Timed out waiting for connection.upload.ack.",
                    ))
                }
            }
        } else {
            Ok(())
        }
    }

    async fn send_json_text(&self, channel_idx: usize, text: String) -> Result<(), CoreError> {
        if !needs_chunks(&text) {
            let socket = {
                let guard = self.inner.borrow();
                if guard.closed {
                    return Err(CoreError::offline("Host connection is closed."));
                }
                guard.layout.socket(channel_idx).clone()
            };
            return socket
                .send(Outgoing::Text(text))
                .map_err(|_| CoreError::connection_lost("Connection closed while sending frame."));
        }

        // Large message > 1 MiB: requires `client-message-chunks-v1` and sends `0x30` chunks on
        // the EXACT same channel as the original method.
        let (chunk_id, socket) = {
            let mut guard = self.inner.borrow_mut();
            if guard.closed {
                return Err(CoreError::offline("Host connection is closed."));
            }
            if !guard
                .hello
                .info
                .has_feature(capabilities::server::CLIENT_MESSAGE_CHUNKS)
            {
                return Err(CoreError::unsupported(
                    "Host does not support chunked messages (client-message-chunks-v1).",
                ));
            }
            let id = guard.next_chunk_id;
            guard.next_chunk_id = guard.next_chunk_id.wrapping_add(1).max(1);
            let sock = guard.layout.socket(channel_idx).clone();
            (id, sock)
        };

        let mut sender = ChunkSender::new(chunk_id, text)
            .map_err(|err| CoreError::invalid_input(err.to_string()))?;

        while let Some(frame) = sender.next_frame() {
            let expected_offset = {
                // Decode frame header to get the offset after this chunk.
                let decoded = ait_wire::frames::chunk::ChunkFrame::decode(&frame)
                    .map_err(|err| CoreError::invalid_input(err.to_string()))?;
                decoded
                    .offset
                    .saturating_add(u32::try_from(decoded.bytes.len()).unwrap_or(0))
            };
            let (tx, rx) = Oneshot::channel();
            self.inner
                .borrow_mut()
                .chunk_acks
                .insert((chunk_id, expected_offset), tx);

            if socket.send(Outgoing::Binary(frame)).is_err() {
                self.inner
                    .borrow_mut()
                    .chunk_acks
                    .remove(&(chunk_id, expected_offset));
                return Err(CoreError::connection_lost(
                    "Connection closed while sending message chunk.",
                ));
            }

            match time::timeout(ACK_TIMEOUT, rx.recv()).await {
                Ok(Some(Ok(()))) => {
                    sender
                        .acknowledge(chunk_id, expected_offset)
                        .map_err(|err| CoreError::connection_lost(err.to_string()))?;
                }
                Ok(Some(Err(err))) => return Err(err),
                Ok(None) => {
                    return Err(CoreError::connection_lost(
                        "Connection closed while awaiting connection.chunk.ack.",
                    ));
                }
                Err(()) => {
                    self.inner
                        .borrow_mut()
                        .chunk_acks
                        .remove(&(chunk_id, expected_offset));
                    return Err(CoreError::timeout(
                        "Timed out waiting for connection.chunk.ack.",
                    ));
                }
            }
        }
        Ok(())
    }

    fn resolve_channel(&self, method: &str, params: &Map<String, Value>) -> usize {
        let guard = self.inner.borrow();
        if !guard.layout.is_split() {
            return 0;
        }
        if method == RELEASE
            && let Some(sub_id) = params.get("subscriptionId").and_then(Value::as_str)
            && let Some(&idx) = guard.subscription_channels.get(sub_id)
        {
            return idx;
        }
        let spec_channel = methods::lookup(method).and_then(methods::MethodSpec::channel);
        guard.layout.index_for_channel(spec_channel)
    }
}

/// Secondary reader for [`DaemonEvent`]s produced by a [`DaemonConnection`].
#[derive(Clone)]
#[expect(dead_code, reason = "for the web client or tests; not wired yet")]
pub(crate) struct ConnectionEventReader {
    queue: Rc<RefCell<EventQueue>>,
}

impl ConnectionEventReader {
    /// Awaits the next [`DaemonEvent`].
    #[expect(dead_code, reason = "for the web client or tests; not wired yet")]
    pub(crate) fn next(&self) -> LocalFuture<'_, DaemonEvent> {
        let queue = self.queue.clone();
        Box::pin(poll_fn(move |cx| {
            let mut guard = queue.borrow_mut();
            if let Some(ev) = guard.items.pop_front() {
                return Poll::Ready(ev);
            }
            if let Some(ref err) = guard.closed {
                return Poll::Ready(DaemonEvent::Closed(err.clone()));
            }
            guard.waker = Some(cx.waker().clone());
            Poll::Pending
        }))
    }
}

async fn drive_channel(
    inner: Rc<RefCell<ConnectionState>>,
    channel_idx: usize,
    socket: Rc<dyn Socket>,
) {
    let mut assembler = ChunkAssembler::default();
    loop {
        match socket.next().await {
            Incoming::Text(text) => {
                if let Err(err) = handle_text_message(&inner, &text) {
                    inner.borrow_mut().fail_all(err);
                    return;
                }
            }
            Incoming::Binary(bytes) => {
                match handle_binary_message(&inner, channel_idx, &socket, &mut assembler, &bytes) {
                    Ok(()) => {}
                    Err(err) => {
                        inner.borrow_mut().fail_all(err);
                        return;
                    }
                }
            }
            Incoming::Closed { code, reason } => {
                let err = CoreError::connection_lost(format!(
                    "Daemon connection closed ({code}): {reason}"
                ));
                inner.borrow_mut().fail_all(err);
                return;
            }
        }
    }
}

fn handle_text_message(inner: &Rc<RefCell<ConnectionState>>, text: &str) -> Result<(), CoreError> {
    let msg = decode_message(text)
        .map_err(|err| CoreError::connection_lost(format!("Malformed daemon envelope: {err}")))?;
    let mut guard = inner.borrow_mut();
    match msg {
        ServerMessage::Hello(_) => {
            // Unexpected duplicate server_info after handshake; ignore safely.
        }
        ServerMessage::Response { request_id, result } => {
            if let Some(tx) = guard.pending.remove(&request_id) {
                tx.send(PendingOutcome::Ok(result));
            }
        }
        ServerMessage::Error(reply) => {
            if let Some(ref req_id) = reply.request_id
                && let Some(tx) = guard.pending.remove(req_id)
            {
                tx.send(PendingOutcome::WireError(reply));
            }
        }
        ServerMessage::Event { method, params } => {
            guard.emit(DaemonEvent::Event { method, params });
        }
        ServerMessage::HostCall(call) => {
            guard.emit(DaemonEvent::HostCall(call));
        }
        ServerMessage::ChunkAck { id, offset } => {
            if let Some(tx) = guard.chunk_acks.remove(&(id, offset)) {
                tx.send(Ok(()));
            }
        }
        ServerMessage::UploadAck { request_id, opcode } => {
            if let Some(tx) = guard.upload_acks.remove(&(request_id, opcode)) {
                tx.send(Ok(()));
            }
        }
    }
    Ok(())
}

fn handle_binary_message(
    inner: &Rc<RefCell<ConnectionState>>,
    _channel_idx: usize,
    socket: &Rc<dyn Socket>,
    assembler: &mut ChunkAssembler,
    bytes: &[u8],
) -> Result<(), CoreError> {
    let frame = BinaryFrame::decode(bytes)
        .map_err(|err| CoreError::connection_lost(format!("Malformed binary frame: {err}")))?;
    match frame {
        BinaryFrame::Terminal(term) => {
            inner
                .borrow_mut()
                .emit(DaemonEvent::Terminal(IncomingTerminalFrame {
                    opcode: term.opcode,
                    slot: term.slot,
                    payload: term.payload.to_vec(),
                }));
        }
        BinaryFrame::File(file_frame) => {
            let mut guard = inner.borrow_mut();
            if let Some(dl) = guard.downloads.get_mut(file_frame.request_id) {
                match file_frame.body {
                    FileBody::Begin(meta) => {
                        dl.exceeded = dl.max_bytes.is_some_and(|limit| meta.size > limit);
                        dl.metadata = Some(meta);
                        dl.bytes.clear();
                    }
                    FileBody::Data(data) => {
                        if dl.exceeded {
                            return Ok(());
                        }
                        let next_len = u64::try_from(dl.bytes.len())
                            .unwrap_or(u64::MAX)
                            .saturating_add(u64::try_from(data.len()).unwrap_or(u64::MAX));
                        if dl.max_bytes.is_some_and(|limit| next_len > limit) {
                            dl.exceeded = true;
                            dl.bytes.clear();
                            return Ok(());
                        }
                        dl.bytes.extend_from_slice(data);
                    }
                    FileBody::End => {
                        if let Some(tx) = dl.tx.take() {
                            if dl.exceeded {
                                dl.metadata = None;
                                dl.bytes.clear();
                                tx.send(Err(file_too_large_error()));
                                return Ok(());
                            }
                            let Some(meta) = dl.metadata.take() else {
                                tx.send(Err(CoreError::connection_lost(
                                    "Received file End frame before Begin metadata.",
                                )));
                                return Ok(());
                            };
                            let bytes_out = std::mem::take(&mut dl.bytes);
                            #[expect(
                                clippy::cast_precision_loss,
                                reason = "file size fits in IEEE-754 f64 safe integer range"
                            )]
                            let size = meta.size as f64;
                            let encoding = match meta.encoding {
                                FileEncoding::Utf8 => "utf-8".to_owned(),
                                FileEncoding::Binary => "binary".to_owned(),
                            };
                            tx.send(Ok(HostFile {
                                mime: meta.mime,
                                size,
                                encoding,
                                revision: meta.revision,
                                modified_at: meta.modified_at,
                                file_name: meta.file_name,
                                bytes: bytes_out,
                            }));
                        }
                    }
                }
            }
        }
        BinaryFrame::Chunk(chunk) => {
            let piece = assembler.push(chunk).map_err(|err| {
                CoreError::connection_lost(format!("Out-of-order chunk frame: {err}"))
            })?;
            // Acknowledge on the same channel that received the chunk.
            let ack = serde_json::json!({
                "type": "event",
                "method": "connection.chunk.ack",
                "params": {
                    "id": piece.id,
                    "offset": piece.offset,
                }
            });
            let _ = socket.send(Outgoing::Text(ack.to_string()));
            if let Some(full_bytes) = piece.message {
                let text = String::from_utf8(full_bytes).map_err(|_| {
                    CoreError::connection_lost("Assembled chunk payload is not valid UTF-8.")
                })?;
                handle_text_message(inner, &text)?;
            }
        }
    }
    Ok(())
}

fn file_too_large_error() -> CoreError {
    CoreError::new("file_too_large", "File is too large to display", false)
}

fn value_to_map(value: Value) -> Result<Map<String, Value>, CoreError> {
    match value {
        Value::Object(map) => Ok(map),
        Value::Null => Ok(Map::new()),
        _ => Err(CoreError::invalid_input(
            "Protocol parameters must be a JSON object.",
        )),
    }
}

fn decode_inline_host_file(val: &Value) -> Option<HostFile> {
    let val = val
        .get("file")
        .filter(|file| file.is_object())
        .unwrap_or(val);
    let content = val.get("content").and_then(Value::as_str)?;
    let mime = val
        .get("mime")
        .or_else(|| val.get("mimeType"))
        .and_then(Value::as_str)
        .unwrap_or("text/plain")
        .to_owned();
    let encoding = val
        .get("encoding")
        .and_then(Value::as_str)
        .unwrap_or("utf-8")
        .to_owned();
    let bytes = if encoding == "binary" {
        crate::time::base64_decode(content)?
    } else {
        content.as_bytes().to_vec()
    };
    #[expect(
        clippy::cast_precision_loss,
        reason = "file size fits in IEEE-754 f64 safe integer range"
    )]
    let size = val
        .get("size")
        .and_then(Value::as_f64)
        .unwrap_or(bytes.len() as f64);
    let modified_at = val
        .get("modifiedAt")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let revision = val
        .get("revision")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let file_name = val
        .get("fileName")
        .or_else(|| val.get("name"))
        .and_then(Value::as_str)
        .map(str::to_owned);
    Some(HostFile {
        mime,
        size,
        encoding,
        revision,
        modified_at,
        file_name,
        bytes,
    })
}

fn encode_dedicated_hello(
    client_id: &str,
    capabilities: &[&str],
    required: &[&str],
) -> Result<String, CoreError> {
    if !valid_id(client_id) {
        return Err(CoreError::invalid_input(format!(
            "Invalid client id `{client_id}`."
        )));
    }
    let mut caps: Vec<&str> = capabilities.to_vec();
    let mut req: Vec<&str> = required.to_vec();
    if !req.contains(&SINGLE_CONNECTION_CAPABILITY) {
        req.push(SINGLE_CONNECTION_CAPABILITY);
    }
    for &r in &req {
        if r != SINGLE_CONNECTION_CAPABILITY && !caps.contains(&r) {
            caps.push(r);
        }
    }
    if caps.len().max(req.len()) > MAX_SINGLE_CAPABILITIES {
        return Err(CoreError::invalid_input(
            "Dedicated connection declares too many capabilities.",
        ));
    }
    if let Some(&bad) = caps.iter().chain(&req).find(|name| !valid_id(name)) {
        return Err(CoreError::invalid_input(format!(
            "Invalid capability name `{bad}`."
        )));
    }
    // Use `Hello::dedicated` when the sets match; otherwise serialize exact wire format.
    if caps.len() + 1 == req.len() && caps.iter().all(|c| req.contains(c)) {
        return Hello::dedicated(client_id, &caps)
            .encode()
            .map_err(|err| CoreError::invalid_input(err.to_string()));
    }
    let json = serde_json::json!({
        "type": "hello",
        "client_id": client_id,
        "protocol": PROTOCOL_OFFER,
        "capabilities": caps,
        "required_capabilities": req,
    });
    Ok(json.to_string())
}

enum HandshakeAttemptError {
    DialFailed(CoreError),
    ProtocolRejected(CoreError),
    BeforeServerInfo {
        error: CoreError,
        remember_split: bool,
    },
}

impl HandshakeAttemptError {
    fn into_core_error(self) -> CoreError {
        match self {
            Self::DialFailed(err)
            | Self::ProtocolRejected(err)
            | Self::BeforeServerInfo { error: err, .. } => err,
        }
    }
}

#[cfg(test)]
mod tests;
