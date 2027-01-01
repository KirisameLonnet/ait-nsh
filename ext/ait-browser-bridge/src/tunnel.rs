//! Ports of this device that lead to servers of a host's own machine.
//!
//! A [`Forward`] listens on `127.0.0.1` and gives every connection it accepts a stream of
//! `browser.tunnel.*`. The streams of all forwards of one host share its [`pool::Pool`] of
//! connections, which are apart from the host's main one so that a download never delays it.
//!
//! Everything here runs on the engine's thread: links to a host are not `Send`. The tasks live in
//! one [`LocalSet`], which a single task of the engine drives.

mod forward;
mod pool;
mod stream;

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use ait_client_core::CoreError;
use ait_client_core::bridge::{self, HostLink, LocalFuture};
use ait_wire::types::tunnel::CAPABILITIES;
use nsh_core::prelude::spawn;
use tokio::sync::OnceCell;
use tokio::task::LocalSet;

pub(crate) use self::forward::Forward;
use self::forward::Target;
use self::pool::Pool;

/// This platform can listen on `127.0.0.1`.
pub(crate) const SUPPORTED: bool = true;

/// What a tunnel's hello requires: everything it declares, on one connection.
const REQUIRED: [&str; 5] = [
    "connection.single.v1",
    CAPABILITIES[0],
    CAPABILITIES[1],
    CAPABILITIES[2],
    CAPABILITIES[3],
];

/// Opens a connection for tunnels to the host with this server id.
type Opener = Rc<dyn Fn(&str) -> LocalFuture<'static, Result<Rc<dyn HostLink>, CoreError>>>;

thread_local! {
    static TUNNELS: RefCell<Option<Rc<Tunnels>>> = const { RefCell::new(None) };
}

/// The forward to a target, made at the first call and shared after it.
///
/// # Arguments
///
/// * `server_id` - The host.
/// * `host` - A name or an address as the host's daemon resolves it, IPv6 without brackets.
/// * `port` - The server's port.
///
/// # Errors
///
/// `core_invalid_input` for a target nothing can listen at, and what kept the host's connection
/// from opening.
pub(crate) async fn forward(
    server_id: &str,
    host: &str,
    port: u16,
) -> Result<Rc<Forward>, CoreError> {
    current().forward(server_id, host, port).await
}

/// The target behind a port of this device, also after its forward closed.
pub(crate) fn target_of(local_port: u16) -> Option<(String, u16)> {
    TUNNELS.with_borrow(|tunnels| tunnels.as_ref()?.target_of(local_port))
}

/// The tunnels of the running engine. Those of an engine that ended have nobody to drive them, so
/// a new engine on this thread starts over.
fn current() -> Rc<Tunnels> {
    TUNNELS.with_borrow_mut(|slot| {
        if let Some(tunnels) = slot.as_ref().filter(|tunnels| tunnels.is_driven()) {
            return tunnels.clone();
        }
        let tunnels = Tunnels::new(Rc::new(|server_id: &str| {
            bridge::open_link(server_id, &CAPABILITIES, &REQUIRED)
        }));
        spawn(tunnels.drive());
        slot.insert(tunnels).clone()
    })
}

/// A target on a host.
type Key = (String, String, u16);

/// All forwards and the connections they use.
pub(crate) struct Tunnels {
    opener: Opener,
    tasks: Rc<LocalSet>,
    pools: RefCell<HashMap<String, Rc<Pool>>>,
    /// A cell per target, so that callers at the same time share one forward.
    forwards: RefCell<HashMap<Key, Rc<OnceCell<Rc<Forward>>>>>,
    /// What each port led to. Kept after a forward closed: a page may still show its address.
    targets: RefCell<HashMap<u16, (String, u16)>>,
}

impl Tunnels {
    fn new(opener: Opener) -> Rc<Self> {
        Rc::new(Self {
            opener,
            tasks: Rc::new(LocalSet::new()),
            pools: RefCell::default(),
            forwards: RefCell::default(),
            targets: RefCell::default(),
        })
    }

    /// Runs the tasks of the tunnels for as long as it is polled.
    fn drive(&self) -> impl Future<Output = ()> + 'static {
        let tasks = self.tasks.clone();
        async move { tasks.run_until(std::future::pending()).await }
    }

    fn is_driven(&self) -> bool {
        Rc::strong_count(&self.tasks) > 1
    }

    async fn forward(
        self: &Rc<Self>,
        server_id: &str,
        host: &str,
        port: u16,
    ) -> Result<Rc<Forward>, CoreError> {
        let target = Target::new(host, port)?;
        let key = (server_id.to_owned(), host.to_owned(), port);
        let cell = self.forwards.borrow_mut().entry(key).or_default().clone();
        cell.get_or_try_init(|| async {
            let pool = self.pool(server_id);
            // A tunnel that cannot work is an error here, before any page is sent to it.
            pool.connect().await?;
            let forward = Forward::listen(self, pool, target)?;
            self.targets
                .borrow_mut()
                .insert(forward.local_port(), (host.to_owned(), port));
            Ok(forward)
        })
        .await
        .cloned()
    }

    fn pool(&self, server_id: &str) -> Rc<Pool> {
        self.pools
            .borrow_mut()
            .entry(server_id.to_owned())
            .or_insert_with(|| {
                Pool::new(server_id, self.opener.clone(), Rc::downgrade(&self.tasks))
            })
            .clone()
    }

    fn target_of(&self, local_port: u16) -> Option<(String, u16)> {
        self.targets.borrow().get(&local_port).cloned()
    }

    /// Lets go of a closed forward: the next call for its target makes another.
    fn forget(&self, forward: &Forward) {
        self.forwards.borrow_mut().retain(|_, cell| {
            cell.get()
                .is_none_or(|kept| !std::ptr::eq(Rc::as_ptr(kept), forward))
        });
    }
}

#[cfg(test)]
mod tests;
