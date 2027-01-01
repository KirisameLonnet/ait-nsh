//! The connections of one host that carry tunnels, and whether the host can be reached.

use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};
use std::time::Duration;

use ait_client_core::CoreError;
use ait_client_core::bridge::{HostLink, LinkEvent};
use ait_wire::types::tunnel::MAX_STREAMS;
use nsh_core::JsonValue;
use tokio::sync::{Notify, OnceCell, watch};
use tokio::task::LocalSet;
use tokio::time::sleep;

use super::Opener;
use super::forward::Forward;
use crate::error::UNKNOWN_HOST;
use crate::retry::{Backoff, is_transient};

/// The most connections to one host. A stream more than they carry waits for one to end.
const MAX_LINKS: usize = 4;
/// How long a connection without streams stays open for the next one.
const IDLE_LIMIT: Duration = Duration::from_secs(60);

/// Whether tunnels to the host work.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Health {
    /// The last attempt to connect succeeded.
    Reachable,
    /// The host is away; the pool tries again by itself.
    Away(CoreError),
    /// The host refused. Only a new connection of the browser tries again.
    Refused(CoreError),
}

/// The connections of one host.
pub(super) struct Pool {
    server_id: String,
    opener: Opener,
    tasks: Weak<LocalSet>,
    links: RefCell<Vec<Rc<Link>>>,
    /// Told when a stream may have become possible.
    freed: Notify,
    health: RefCell<Health>,
    forwards: RefCell<Vec<Weak<Forward>>>,
    recovering: Cell<bool>,
}

/// One connection and the streams it carries.
struct Link {
    remote: OnceCell<Rc<dyn HostLink>>,
    /// Why it never opened, for everyone who waited for it.
    failure: RefCell<Option<CoreError>>,
    streams: Cell<usize>,
    /// Told when `streams` or `retired` change.
    used: Notify,
    /// It takes no more streams: the host's count of them may differ from ours.
    retired: Cell<bool>,
    lost: watch::Sender<bool>,
}

/// The right to one stream of a connection; dropping it gives the right back.
struct Slot {
    pool: Rc<Pool>,
    link: Rc<Link>,
}

/// One stream's place on an open connection.
pub(super) struct Lease {
    slot: Slot,
    remote: Rc<dyn HostLink>,
}

impl Pool {
    pub(super) fn new(server_id: &str, opener: Opener, tasks: Weak<LocalSet>) -> Rc<Self> {
        Rc::new(Self {
            server_id: server_id.to_owned(),
            opener,
            tasks,
            links: RefCell::default(),
            freed: Notify::new(),
            health: RefCell::new(Health::Reachable),
            forwards: RefCell::default(),
            recovering: Cell::new(false),
        })
    }

    /// Runs `task` beside the others of the tunnels.
    pub(super) fn spawn(&self, task: impl Future<Output = ()> + 'static) {
        if let Some(tasks) = self.tasks.upgrade() {
            tasks.spawn_local(task);
        }
    }

    /// Whether tunnels work now.
    pub(super) fn health(&self) -> Health {
        self.health.borrow().clone()
    }

    /// Tells `forward` of changes from now on. A connection lost while it was being made is
    /// noticed here.
    pub(super) fn add_forward(self: &Rc<Self>, forward: &Rc<Forward>) {
        self.forwards.borrow_mut().push(Rc::downgrade(forward));
        if matches!(self.health(), Health::Away(_)) {
            self.recover();
        }
    }

    /// Stops telling `forward`.
    pub(super) fn remove_forward(&self, forward: &Forward) {
        self.forwards
            .borrow_mut()
            .retain(|kept| !std::ptr::eq(kept.as_ptr(), forward));
    }

    /// Makes sure a connection is open.
    ///
    /// # Errors
    ///
    /// Why the host cannot be reached.
    pub(super) async fn connect(self: &Rc<Self>) -> Result<(), CoreError> {
        self.lease().await.map(drop)
    }

    /// Finds room for one stream: on an open connection, else on a new one, else by waiting.
    ///
    /// # Errors
    ///
    /// Why the host cannot be reached, when no connection is left that could get room.
    pub(super) async fn lease(self: &Rc<Self>) -> Result<Lease, CoreError> {
        let mut failure = None;
        loop {
            // After one failed connection, only those that work are left to wait for.
            let Some(slot) = self.reserve(failure.is_none()) else {
                if let Some(error) = &failure
                    && self.links.borrow().is_empty()
                {
                    return Err(CoreError::clone(error));
                }
                self.freed.notified().await;
                continue;
            };
            match self.open(&slot.link).await {
                Ok(remote) => return Ok(Lease { slot, remote }),
                Err(error) => failure = Some(error),
            }
        }
    }

    fn reserve(self: &Rc<Self>, may_connect: bool) -> Option<Slot> {
        let mut links = self.links.borrow_mut();
        // The first with room, so that the later ones fall idle and close.
        let link = links
            .iter()
            .find(|link| !link.retired.get() && link.streams.get() < MAX_STREAMS)
            .cloned();
        let link = match link {
            Some(link) => link,
            None if may_connect && links.len() < MAX_LINKS => {
                let link = Rc::new(Link::new());
                links.push(link.clone());
                link
            }
            None => return None,
        };
        link.streams.set(link.streams.get() + 1);
        link.used.notify_one();
        Some(Slot {
            pool: self.clone(),
            link,
        })
    }

    async fn open(self: &Rc<Self>, link: &Rc<Link>) -> Result<Rc<dyn HostLink>, CoreError> {
        link.remote
            .get_or_try_init(|| async {
                if let Some(error) = link.failure.borrow().clone() {
                    return Err(error);
                }
                match (self.opener)(&self.server_id).await {
                    Ok(remote) => {
                        self.spawn(watch(Rc::downgrade(self), link.clone(), remote.clone()));
                        self.set_health(Health::Reachable);
                        Ok(remote)
                    }
                    Err(error) => {
                        link.failure.replace(Some(error.clone()));
                        self.discard(link);
                        self.unreachable(error.clone());
                        Err(error)
                    }
                }
            })
            .await
            .cloned()
    }

    /// Takes `link` out: it carries no new stream, and closes with its last one.
    fn discard(&self, link: &Rc<Link>) {
        self.links
            .borrow_mut()
            .retain(|kept| !Rc::ptr_eq(kept, link));
        self.freed.notify_waiters();
    }

    /// Settles what a failed or lost connection means for the forwards.
    fn unreachable(self: &Rc<Self>, error: CoreError) {
        if !self.links.borrow().is_empty() {
            return;
        }
        if error.code == UNKNOWN_HOST {
            // The user removed the host: nothing will answer on these ports again.
            for forward in self.live_forwards() {
                forward.close();
            }
        } else if is_transient(&error) {
            self.set_health(Health::Away(error));
            self.recover();
        } else {
            self.set_health(Health::Refused(error));
        }
    }

    /// Tries to connect until it works, the host refuses, or no forward needs it.
    fn recover(self: &Rc<Self>) {
        if self.live_forwards().is_empty() || self.recovering.replace(true) {
            return;
        }
        let pool = Rc::downgrade(self);
        self.spawn(async move {
            let mut backoff = Backoff::new();
            loop {
                backoff.wait().await;
                let Some(pool) = pool.upgrade() else { return };
                let done = pool.live_forwards().is_empty()
                    || match pool.connect().await {
                        Ok(()) => true,
                        Err(error) => !is_transient(&error),
                    };
                if done {
                    pool.recovering.set(false);
                    return;
                }
            }
        });
    }

    fn set_health(&self, health: Health) {
        if self.health.replace(health.clone()) != health {
            for forward in self.live_forwards() {
                forward.changed();
            }
        }
    }

    fn live_forwards(&self) -> Vec<Rc<Forward>> {
        self.forwards
            .borrow()
            .iter()
            .filter_map(Weak::upgrade)
            .collect()
    }
}

/// Hears the connection until it is lost or was idle for long, then takes it out of the pool.
async fn watch(pool: Weak<Pool>, link: Rc<Link>, remote: Rc<dyn HostLink>) {
    let lost = {
        let mut next = remote.next();
        loop {
            tokio::select! {
                event = &mut next => match event {
                    LinkEvent::Closed(error) => break Some(error),
                    LinkEvent::Event { .. } | LinkEvent::Callback { .. } => next = remote.next(),
                },
                () = link.idle() => break None,
            }
        }
    };
    link.retired.set(true);
    link.lost.send_replace(lost.is_some());
    let Some(pool) = pool.upgrade() else { return };
    pool.discard(&link);
    if let Some(error) = lost {
        pool.unreachable(error);
    }
}

impl Link {
    fn new() -> Self {
        Self {
            remote: OnceCell::new(),
            failure: RefCell::default(),
            streams: Cell::new(0),
            used: Notify::new(),
            retired: Cell::new(false),
            lost: watch::Sender::new(false),
        }
    }

    /// Resolves when no stream will need the connection.
    async fn idle(&self) {
        loop {
            if self.streams.get() > 0 {
                self.used.notified().await;
                continue;
            }
            if self.retired.get() {
                return;
            }
            tokio::select! {
                () = sleep(IDLE_LIMIT) => if self.streams.get() == 0 {
                    return;
                },
                () = self.used.notified() => {}
            }
        }
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.link.streams.set(self.link.streams.get() - 1);
        self.link.used.notify_one();
        self.pool.freed.notify_one();
    }
}

impl Lease {
    /// Sends a request of the stream.
    ///
    /// # Errors
    ///
    /// The host's error, or the core's when no answer came.
    pub(super) async fn request(
        &self,
        method: &str,
        params: JsonValue,
        timeout: Duration,
    ) -> Result<JsonValue, CoreError> {
        self.remote.request(method, params, timeout).await
    }

    /// Resolves when the connection is lost.
    pub(super) async fn lost(&self) {
        let mut lost = self.slot.link.lost.subscribe();
        // The sender lives in the link this lease holds, so it cannot be gone.
        let _ = lost.wait_for(|lost| *lost).await;
    }

    /// Puts no more streams on this connection: the host may hold one we do not know of.
    pub(super) fn retire(&self) {
        self.slot.link.retired.set(true);
        self.slot.link.used.notify_one();
    }
}
