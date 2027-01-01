//! Abstract WebSocket transport trait and in-memory bidirectional socket pair for deterministic
//! tests across both native and `wasm32` targets.

use std::cell::{Cell, RefCell};
use std::collections::VecDeque;
use std::future::poll_fn;
use std::rc::Rc;
use std::task::{Poll, Waker};

use crate::CoreError;
use crate::bridge::{LocalFuture, Secret};

/// An outgoing WebSocket frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Outgoing {
    /// A UTF-8 text message (JSON envelope).
    Text(String),
    /// A binary message (daemon frame or Hub frame).
    Binary(Vec<u8>),
    /// A clean close frame.
    Close {
        /// RFC 6455 close code.
        code: u16,
        /// UTF-8 close reason.
        reason: String,
    },
}

impl Outgoing {
    /// Approximate payload byte length for buffer accounting.
    #[must_use]
    pub(crate) fn byte_len(&self) -> usize {
        match self {
            Self::Text(text) => text.len(),
            Self::Binary(bytes) => bytes.len(),
            Self::Close { reason, .. } => reason.len() + 2,
        }
    }
}

/// An incoming WebSocket frame or terminal closure event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Incoming {
    /// A UTF-8 text message.
    Text(String),
    /// A binary message.
    Binary(Vec<u8>),
    /// The socket closed.
    Closed {
        /// RFC 6455 close code (1006 on abrupt drop).
        code: u16,
        /// Human diagnostic reason.
        reason: String,
    },
}

/// Error returned when sending on a closed socket.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("socket is closed")]
pub(crate) struct SocketClosed;

/// One logical or physical WebSocket connection.
///
/// `ait-wire` never sees sockets, and `sync/` never sees raw WebSocket frames.
pub(crate) trait Socket {
    /// Enqueues a frame to send. Fails immediately with [`SocketClosed`] if closed.
    fn send(&self, message: Outgoing) -> Result<(), SocketClosed>;

    /// Awaits the next incoming frame or [`Incoming::Closed`].
    fn next(&self) -> LocalFuture<'_, Incoming>;

    /// Bytes currently buffered waiting to flush.
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "only tests watch how much waits to be sent")
    )]
    fn buffered(&self) -> usize;
}

/// Opens fresh sockets to an endpoint (direct TCP/TLS, Unix socket, named pipe, SSH, Hub, or
/// testkit in-memory fake daemon).
pub(crate) trait SocketDialer {
    /// Opens one WebSocket connection with optional subprotocols.
    fn dial(&self, subprotocols: &[String]) -> LocalFuture<'_, Result<Rc<dyn Socket>, CoreError>>;
}

/// Target address description used to construct a [`SocketDialer`].
#[derive(Clone)]
pub(crate) enum DialConfig {
    /// Direct TCP (`ws://` or `wss://`).
    Tcp {
        /// Full WebSocket URL (`ws://host:port/v1/ws` or `wss://...`).
        url: String,
        /// Optional bearer token (sent via `Authorization` header on native or ws-ticket on web).
        token: Option<Secret>,
        /// Optional extra subprotocols.
        subprotocols: Vec<String>,
    },
    /// Unix domain socket path.
    UnixSocket {
        /// Filesystem socket path.
        path: String,
        /// Optional bearer token.
        token: Option<Secret>,
    },
    /// Windows named pipe path.
    NamedPipe {
        /// Pipe path (`\\.\pipe\...`).
        path: String,
        /// Optional bearer token.
        token: Option<Secret>,
    },
    /// Remote host via registered SSH [`crate::bridge::Connector`].
    Ssh {
        /// `user@host` or SSH config host alias.
        target: String,
        /// Optional SSH server port.
        ssh_port: Option<u16>,
        /// Daemon port on the remote host.
        daemon_port: u16,
        /// Daemon bearer token.
        token: Secret,
    },
    /// Custom injectable dialer (Hub session or `testkit::FakeDaemon`).
    Custom(Rc<dyn SocketDialer>),
}

impl std::fmt::Debug for DialConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Tcp { url, .. } => f.debug_struct("Tcp").field("url", url).finish(),
            Self::UnixSocket { path, .. } => {
                f.debug_struct("UnixSocket").field("path", path).finish()
            }
            Self::NamedPipe { path, .. } => {
                f.debug_struct("NamedPipe").field("path", path).finish()
            }
            Self::Ssh {
                target,
                ssh_port,
                daemon_port,
                ..
            } => f
                .debug_struct("Ssh")
                .field("target", target)
                .field("ssh_port", ssh_port)
                .field("daemon_port", daemon_port)
                .finish(),
            Self::Custom(_) => f.write_str("Custom(..)"),
        }
    }
}

impl DialConfig {
    /// Builds a [`SocketDialer`] for this configuration.
    #[must_use]
    pub(crate) fn into_dialer(self) -> Rc<dyn SocketDialer> {
        match self {
            Self::Custom(dialer) => dialer,
            other => Rc::new(PlatformDialer { config: other }),
        }
    }
}

struct PlatformDialer {
    config: DialConfig,
}

impl SocketDialer for PlatformDialer {
    fn dial(&self, subprotocols: &[String]) -> LocalFuture<'_, Result<Rc<dyn Socket>, CoreError>> {
        let config = self.config.clone();
        let extra = subprotocols.to_vec();
        Box::pin(async move {
            #[cfg(not(target_arch = "wasm32"))]
            {
                crate::net::native::dial(config, &extra).await
            }
            #[cfg(target_arch = "wasm32")]
            {
                crate::net::web::dial(config, &extra).await
            }
        })
    }
}

/// Shared queue state for one direction of a [`MemorySocket`] pair.
#[derive(Default)]
#[cfg_attr(
    not(any(test, feature = "testkit")),
    expect(dead_code, reason = "for the web client or tests; not wired yet")
)]
struct MemoryQueue {
    items: VecDeque<Incoming>,
    closed: Option<(u16, String)>,
    waker: Option<Waker>,
}

impl MemoryQueue {
    #[cfg_attr(
        not(any(test, feature = "testkit")),
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    fn push(&mut self, item: Incoming) -> Result<(), SocketClosed> {
        if self.closed.is_some() {
            return Err(SocketClosed);
        }
        if let Incoming::Closed { code, ref reason } = item {
            self.closed = Some((code, reason.clone()));
        }
        self.items.push_back(item);
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
        Ok(())
    }

    fn close(&mut self, code: u16, reason: String) {
        if self.closed.is_some() {
            return;
        }
        self.closed = Some((code, reason.clone()));
        self.items.push_back(Incoming::Closed { code, reason });
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
    }
}

/// One end of an in-memory bidirectional [`Socket`] pair.
#[derive(Clone)]
#[cfg_attr(
    not(any(test, feature = "testkit")),
    expect(dead_code, reason = "for the web client or tests; not wired yet")
)]
pub(crate) struct MemorySocket {
    inbox: Rc<RefCell<MemoryQueue>>,
    outbox: Rc<RefCell<MemoryQueue>>,
    local_closed: Rc<Cell<bool>>,
}

impl MemorySocket {
    /// Forces an abrupt close on both ends of the socket pair.
    #[cfg_attr(
        not(any(test, feature = "testkit")),
        expect(dead_code, reason = "for the web client or tests; not wired yet")
    )]
    pub(crate) fn force_close(&self, code: u16, reason: &str) {
        self.local_closed.set(true);
        self.inbox.borrow_mut().close(code, reason.to_owned());
        self.outbox.borrow_mut().close(code, reason.to_owned());
    }
}

impl Drop for MemorySocket {
    fn drop(&mut self) {
        // When the last handle to this side drops, notify the peer if not yet closed.
        if Rc::strong_count(&self.inbox) == 2 {
            self.outbox
                .borrow_mut()
                .close(1006, "peer dropped".to_owned());
        }
    }
}

impl Socket for MemorySocket {
    fn send(&self, message: Outgoing) -> Result<(), SocketClosed> {
        if self.local_closed.get() {
            return Err(SocketClosed);
        }
        let mut out = self.outbox.borrow_mut();
        match message {
            Outgoing::Text(text) => out.push(Incoming::Text(text)),
            Outgoing::Binary(bytes) => out.push(Incoming::Binary(bytes)),
            Outgoing::Close { code, reason } => {
                self.local_closed.set(true);
                out.close(code, reason.clone());
                self.inbox.borrow_mut().close(code, reason);
                Ok(())
            }
        }
    }

    fn next(&self) -> LocalFuture<'_, Incoming> {
        let inbox = self.inbox.clone();
        Box::pin(poll_fn(move |cx| {
            let mut guard = inbox.borrow_mut();
            if let Some(item) = guard.items.pop_front() {
                return Poll::Ready(item);
            }
            if let Some((code, ref reason)) = guard.closed {
                return Poll::Ready(Incoming::Closed {
                    code,
                    reason: reason.clone(),
                });
            }
            guard.waker = Some(cx.waker().clone());
            Poll::Pending
        }))
    }

    fn buffered(&self) -> usize {
        self.outbox
            .borrow()
            .items
            .iter()
            .map(|msg| match msg {
                Incoming::Text(t) => t.len(),
                Incoming::Binary(b) => b.len(),
                Incoming::Closed { .. } => 0,
            })
            .sum()
    }
}

/// Creates a connected pair of [`MemorySocket`]s (`client`, `server`).
#[must_use]
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "for the web client or tests; not wired yet")
)]
pub(crate) fn memory_socket_pair() -> (Rc<MemorySocket>, Rc<MemorySocket>) {
    let a_to_b = Rc::new(RefCell::new(MemoryQueue::default()));
    let b_to_a = Rc::new(RefCell::new(MemoryQueue::default()));
    let a = Rc::new(MemorySocket {
        inbox: b_to_a.clone(),
        outbox: a_to_b.clone(),
        local_closed: Rc::new(Cell::new(false)),
    });
    let b = Rc::new(MemorySocket {
        inbox: a_to_b,
        outbox: b_to_a,
        local_closed: Rc::new(Cell::new(false)),
    });
    (a, b)
}
