//! A core over scripted daemons, on a paused clock.

use serde_json::{Value, json};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::future::Future;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

use tokio::task::LocalSet;

use super::fake_center::{FakeCenter, clock, start_clock};
use super::fake_hub::FakeHub;
use super::{FakeDaemon, FakeDaemonConfig};
use crate::account::AccountEnvironment;
use crate::bridge::{LocalFuture, reset_bridge_for_tests};
use crate::core::runtime::{CoreRuntime, Environment};
use crate::net::SocketDialer;
use crate::net::transport::Socket;
use crate::store::kv::{KvBackend, KvStore, MemoryKv};
use crate::store::secrets::{MemorySecretBackend, SecretStore};
use crate::{CoreError, CoreOptions, HostInput, HostStatus, HostView};

/// Runs a test body where `!Send` tasks can be spawned.
pub(crate) async fn local<F: Future>(body: F) -> F::Output {
    LocalSet::new().run_until(body).await
}

/// Lets the other tasks run until `done`.
pub(crate) async fn until(what: &str, mut done: impl FnMut() -> bool) {
    for _ in 0..10_000 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await; // virtual time
    }
    panic!("never happened: {what}");
}

/// The daemons a test's core can reach, by `host:port`, and its stores.
pub(crate) struct World {
    pub(crate) kv: Arc<MemoryKv>,
    pub(crate) secrets: Arc<MemorySecretBackend>,
    daemons: Rc<RefCell<HashMap<String, FakeDaemon>>>,
    pub(crate) center: FakeCenter,
    pub(crate) hub: FakeHub,
    pub(crate) suspend_in_background: Cell<bool>,
}

struct Unreachable;

impl SocketDialer for Unreachable {
    fn dial(&self, _: &[String]) -> LocalFuture<'_, Result<Rc<dyn Socket>, CoreError>> {
        Box::pin(async { Err(CoreError::offline("unreachable")) })
    }
}

impl World {
    pub(crate) fn new() -> Self {
        reset_bridge_for_tests();
        start_clock();
        let center = FakeCenter::new();
        let hub = FakeHub::new(center.tickets.clone());
        Self {
            center,
            hub,
            suspend_in_background: Cell::new(false),
            kv: MemoryKv::new(),
            secrets: MemorySecretBackend::new(true),
            daemons: Rc::default(),
        }
    }

    /// A daemon that answers at `address`.
    pub(crate) fn daemon(&self, address: &str, server_id: &str) -> FakeDaemon {
        let daemon = FakeDaemon::new(FakeDaemonConfig {
            server_id: server_id.to_owned(),
            ..FakeDaemonConfig::default()
        });
        self.serve(address, daemon.clone());
        daemon
    }

    pub(crate) fn serve(&self, address: &str, daemon: FakeDaemon) {
        self.daemons.borrow_mut().insert(address.to_owned(), daemon);
    }

    /// Takes the daemon at `address` off the network.
    pub(crate) fn unplug(&self, address: &str) {
        let daemon = self.daemons.borrow_mut().remove(address);
        if let Some(daemon) = daemon {
            daemon.drop_all_connections();
        }
    }

    /// The saved hosts, as they are.
    pub(crate) fn kv_hosts(&self) -> Option<String> {
        self.kv.get("ait.core.hosts")
    }

    /// Starts a core over these stores.
    pub(crate) async fn start(&self) -> Rc<CoreRuntime> {
        let daemons = self.daemons.clone();
        let kv: Arc<dyn KvBackend> = self.kv.clone();
        let environment = Environment {
            kv: KvStore::new(kv),
            secrets: SecretStore::new(self.secrets.clone()),
            dialers: Rc::new(move |route, _token| {
                daemons.borrow().get(&route.display()).map_or_else(
                    || Rc::new(Unreachable) as Rc<dyn SocketDialer>,
                    FakeDaemon::dialer,
                )
            }),
            account: AccountEnvironment {
                http: Rc::new(self.center.clone()),
                hub: self.hub.dial(),
                clock: Rc::new(clock),
                suspend_in_background: self.suspend_in_background.get(),
            },
        };
        let options = CoreOptions {
            client_version: "0.0.0-test".to_owned(),
            device_name: None,
        };
        let (core, fresh) = CoreRuntime::install(options, environment);
        if fresh {
            core.load().await;
        }
        core
    }
}

/// `host:port` as a host to add.
pub(crate) fn input(host: &str, port: u16, token: Option<&str>) -> HostInput {
    HostInput::DirectTcp {
        host: host.to_owned(),
        port,
        tls: false,
        token: token.map(str::to_owned),
    }
}

/// The host of `server_id` once it is online.
pub(crate) async fn online(core: &Rc<CoreRuntime>, server_id: &str) -> HostView {
    until("the host is online", || {
        core.host(server_id)
            .is_ok_and(|host| host.status() == HostStatus::Online)
    })
    .await;
    core.hosts()
        .into_iter()
        .find(|host| host.server_id == server_id)
        .expect("the host is listed")
}

/// An agent as the protocol's snapshot writes it, with `fields` laid over it.
pub(crate) fn wire_agent(fields: &Value) -> Value {
    let mut wire = json!({
        "id": "a1", "provider": "claude", "cwd": "/w", "status": "idle", "model": null,
        "title": null, "updatedAt": "2026-01-01T00:00:00Z", "createdAt": "2026-01-01T00:00:00Z",
        "lastUserMessageAt": null, "currentModeId": null, "availableModes": [],
        "pendingPermissions": [], "persistence": null,
        "capabilities": {
            "supportsStreaming": true, "supportsSessionPersistence": true,
            "supportsDynamicModes": false, "supportsMcpServers": false,
            "supportsReasoningStream": true, "supportsToolInvocations": true,
            "supportsRewindConversation": true, "supportsRewindFiles": false,
            "supportsRewindBoth": false
        }
    });
    for (key, value) in fields.as_object().into_iter().flatten() {
        wire[key] = value.clone();
    }
    wire
}
