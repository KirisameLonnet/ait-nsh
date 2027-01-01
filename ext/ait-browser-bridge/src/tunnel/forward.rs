//! One port of this device and the target it leads to.

use std::cell::{Cell, RefCell};
use std::future::poll_fn;
use std::net::Ipv4Addr;
use std::rc::{Rc, Weak};
use std::task::Poll;
use std::time::Duration;

use ait_client_core::CoreError;
use ait_wire::types::tunnel::TunnelOpen;
use nsh_core::prelude::Instance;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::time::sleep;

use super::pool::{Health, Pool};
use super::{Tunnels, stream};
use crate::error::{INVALID_INPUT, permanent};
use crate::{ForwardState, ForwardView, PortForward};

/// The most connections of one forward, those that wait for a stream included.
const MAX_CONNECTIONS: u32 = 256;
/// Listeners hear at most one change in this time.
const CHANGE_INTERVAL: Duration = Duration::from_millis(16);
/// How long accepting pauses when the system refuses, which it does when files run out.
const ACCEPT_PAUSE: Duration = Duration::from_millis(100);

/// Hears a forward's changes.
type Listener = Rc<dyn Fn(ForwardView)>;

/// Where the streams of a forward go.
#[derive(Debug)]
pub(super) struct Target {
    host: String,
    port: u16,
    /// The addresses to try in turn.
    routes: Vec<TunnelOpen>,
    /// The route that worked last.
    preferred: Cell<usize>,
}

/// A port of this device.
pub(crate) struct Forward {
    target: Target,
    local_port: u16,
    pool: Rc<Pool>,
    tunnels: Weak<Tunnels>,
    /// `None` once closed: dropping it is what frees the port.
    listener: RefCell<Option<TcpListener>>,
    closed: watch::Sender<bool>,
    streams: Cell<u32>,
    /// Why the last connection failed, until one works.
    trouble: RefCell<Option<String>>,
    changes: watch::Sender<()>,
    listeners: RefCell<Vec<(u64, Listener)>>,
    last_listener: Cell<u64>,
    /// The object TSX holds, the same at every call.
    object: RefCell<Option<Instance<PortForward>>>,
}

/// Counts a connection while it lasts.
pub(super) struct OpenConnection(Rc<Forward>);

impl Target {
    /// Checks a target.
    ///
    /// # Errors
    ///
    /// `core_invalid_input` for port 0 and hosts that are neither a name nor an address.
    pub(super) fn new(host: &str, port: u16) -> Result<Self, CoreError> {
        let routes = match host {
            // Where servers print these, they listen on every address.
            "0.0.0.0" => vec!["127.0.0.1"],
            "::" => vec!["::1"],
            // The daemon takes the name for 127.0.0.1, but servers that ask the system for it
            // may listen on ::1 alone, as Vite does.
            _ if is_localhost(host) => vec![host, "::1"],
            _ => vec![host],
        };
        let routes = routes
            .into_iter()
            .map(|route| TunnelOpen::new(route, port))
            .collect::<Result<_, _>>()
            .map_err(|error| permanent(INVALID_INPUT, error.to_string()))?;
        Ok(Self {
            host: host.to_owned(),
            port,
            routes,
            preferred: Cell::new(0),
        })
    }

    /// The routes and their indexes, the one that worked last first.
    pub(super) fn routes(&self) -> impl Iterator<Item = (usize, &TunnelOpen)> {
        let count = self.routes.len();
        let first = self.preferred.get();
        (0..count).map(move |offset| {
            let index = (first + offset) % count;
            (index, &self.routes[index])
        })
    }

    /// Notes that a route worked.
    pub(super) fn prefer(&self, route: usize) {
        self.preferred.set(route);
    }
}

impl std::fmt::Display for Target {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} port {}", self.host, self.port)
    }
}

fn is_localhost(host: &str) -> bool {
    host.rsplit('.')
        .next()
        .is_some_and(|label| label.eq_ignore_ascii_case("localhost"))
}

impl Forward {
    /// Takes a free port and serves it.
    ///
    /// # Errors
    ///
    /// `core_unsupported` when the system lets this app listen nowhere.
    pub(super) fn listen(
        tunnels: &Rc<Tunnels>,
        pool: Rc<Pool>,
        target: Target,
    ) -> Result<Rc<Self>, CoreError> {
        let (listener, local_port) = bind().map_err(|error| CoreError {
            code: crate::error::UNSUPPORTED.to_owned(),
            message: format!("this device refused a local port: {error}"),
            retryable: true,
        })?;
        let forward = Rc::new(Self {
            target,
            local_port,
            pool,
            tunnels: Rc::downgrade(tunnels),
            listener: RefCell::new(Some(listener)),
            closed: watch::Sender::new(false),
            streams: Cell::new(0),
            trouble: RefCell::default(),
            changes: watch::Sender::new(()),
            listeners: RefCell::default(),
            last_listener: Cell::new(0),
            object: RefCell::default(),
        });
        forward.pool.add_forward(&forward);
        forward.pool.spawn(forward.clone().accept());
        let changes = forward.changes.subscribe();
        // Seen now, not when the task first runs: a close may come before that.
        let told = forward.view();
        forward.pool.spawn(forward.clone().tell(changes, told));
        Ok(forward)
    }

    /// The port on this device.
    pub(crate) const fn local_port(&self) -> u16 {
        self.local_port
    }

    /// The forward now.
    pub(crate) fn view(&self) -> ForwardView {
        let (state, error) = if *self.closed.borrow() {
            (ForwardState::Closed, None)
        } else {
            match self.pool.health() {
                Health::Reachable => (ForwardState::Open, self.trouble.borrow().clone()),
                Health::Away(error) => (ForwardState::Reconnecting, Some(error.message)),
                Health::Refused(error) => (ForwardState::Failed, Some(error.message)),
            }
        };
        ForwardView {
            origin: format!("http://127.0.0.1:{}", self.local_port),
            local_port: self.local_port,
            remote_host: self.target.host.clone(),
            remote_port: self.target.port,
            state,
            streams: self.streams.get(),
            error,
        }
    }

    /// The object TSX holds for this forward.
    pub(crate) fn object(self: &Rc<Self>) -> Instance<PortForward> {
        self.object
            .borrow_mut()
            .get_or_insert_with(|| Instance::new(PortForward::new(self.clone())))
            .clone()
    }

    /// Calls `listener` with every change from now on; returns what [`Forward::unlisten`] takes.
    pub(crate) fn listen_changes(&self, listener: Listener) -> u64 {
        let id = self.last_listener.get() + 1;
        self.last_listener.set(id);
        self.listeners.borrow_mut().push((id, listener));
        id
    }

    /// Ends what [`Forward::listen_changes`] began.
    pub(crate) fn unlisten(&self, id: u64) {
        self.listeners.borrow_mut().retain(|(kept, _)| *kept != id);
    }

    /// Frees the port and ends its streams. Closing twice does nothing.
    pub(crate) fn close(&self) {
        if self.closed.send_replace(true) {
            return;
        }
        self.listener.take();
        self.pool.remove_forward(self);
        if let Some(tunnels) = self.tunnels.upgrade() {
            tunnels.forget(self);
        }
        self.changed();
        // Last: it may hold the only other handle of this forward.
        let object = self.object.take();
        drop(object);
    }

    /// Resolves when the forward is closed.
    pub(super) async fn until_closed(&self) {
        let mut closed = self.closed.subscribe();
        // The sender is this forward's own, so it cannot be gone.
        let _ = closed.wait_for(|closed| *closed).await;
    }

    /// Lets the listeners know that the view may differ.
    pub(super) fn changed(&self) {
        self.changes.send_replace(());
    }

    pub(super) const fn target(&self) -> &Target {
        &self.target
    }

    pub(super) const fn pool(&self) -> &Rc<Pool> {
        &self.pool
    }

    /// Records how a connection fared: `None` when it reached its target.
    pub(super) fn note_trouble(&self, trouble: Option<String>) {
        if *self.trouble.borrow() != trouble {
            self.trouble.replace(trouble);
            self.changed();
        }
    }

    async fn accept(self: Rc<Self>) {
        loop {
            let accepted = tokio::select! {
                biased;
                () = self.until_closed() => return,
                accepted = self.next_connection() => accepted,
            };
            match accepted {
                Some(Ok(socket)) if self.streams.get() < MAX_CONNECTIONS => {
                    let connection = OpenConnection::new(self.clone());
                    self.pool.spawn(stream::serve(connection, socket));
                }
                // More than any page opens: the connection is refused by dropping it.
                Some(Ok(_)) => {}
                Some(Err(_)) => tokio::select! {
                    () = self.until_closed() => return,
                    () = sleep(ACCEPT_PAUSE) => {}
                },
                None => return,
            }
        }
    }

    async fn next_connection(&self) -> Option<std::io::Result<TcpStream>> {
        poll_fn(|cx| match &*self.listener.borrow() {
            Some(listener) => listener
                .poll_accept(cx)
                .map(|accepted| Some(accepted.map(|(socket, _)| socket))),
            None => Poll::Ready(None),
        })
        .await
    }

    /// Tells the listeners, many changes at once, until the forward is closed.
    async fn tell(self: Rc<Self>, mut changes: watch::Receiver<()>, mut told: ForwardView) {
        // The sender is this forward's own, so waiting cannot fail before `Closed` is told.
        while changes.changed().await.is_ok() {
            let view = self.view();
            if view != told {
                // Outside the borrow: a listener may stop itself or another.
                let listeners = self.listeners.borrow().clone();
                for (_, listener) in listeners {
                    listener(view.clone());
                }
            }
            if view.state == ForwardState::Closed {
                self.listeners.take();
                return;
            }
            told = view;
            sleep(CHANGE_INTERVAL).await;
        }
    }
}

fn bind() -> std::io::Result<(TcpListener, u16)> {
    let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    Ok((TcpListener::from_std(listener)?, port))
}

impl OpenConnection {
    fn new(forward: Rc<Forward>) -> Self {
        forward.streams.set(forward.streams.get() + 1);
        forward.changed();
        Self(forward)
    }

    /// The forward it belongs to.
    pub(super) const fn forward(&self) -> &Rc<Forward> {
        &self.0
    }
}

impl std::ops::Deref for OpenConnection {
    type Target = Forward;

    fn deref(&self) -> &Forward {
        &self.0
    }
}

impl Drop for OpenConnection {
    fn drop(&mut self) {
        self.0.streams.set(self.0.streams.get() - 1);
        self.0.changed();
    }
}
