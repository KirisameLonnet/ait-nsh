//! The core of the engine thread: saved hosts, the tree, preferences.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::rc::Rc;
use std::time::Duration;

use nsh_core::prelude::Instance;
use serde::{Deserialize, Serialize};

use crate::account::{AccountEnvironment, AccountRuntime};
use crate::bridge::{self, LocalDaemon, Secret};
use crate::host::route::Route;
use crate::host::runtime::{ConnectionSpec, HostRuntime};
use crate::listeners::{Changes, Listeners};
use crate::net::{ConnectMode, DaemonConnection, SocketDialer};
use crate::store::kv::KvStore;
use crate::store::secrets::SecretStore;
use crate::time::{self, now_ms};
use crate::tree::TreeState;
use crate::{
    AccountView, AgentView, AttentionNotice, CoreError, CoreOptions, CorePreferences, HostInput,
    HostProbe, HostSession, HostShare, HostView, Presence, SendBehavior, SharePermission,
    ToolDetailLevel, TreePatch, TreeSnapshot,
};

const CLIENT_ID_KEY: &str = "ait.core.client_id";
const HOSTS_KEY: &str = "ait.core.hosts";
const PREFERENCES_KEY: &str = "ait.core.preferences";
/// Changes of a frame are told together.
const FRAME: Duration = Duration::from_millis(16);
/// How long a probe may take.
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_SCROLLBACK: u32 = 1_000_000;

/// Opens the sockets of a way; tests give a scripted daemon.
pub(crate) type Dialers = Rc<dyn Fn(&Route, Option<Secret>) -> Rc<dyn SocketDialer>>;

/// What the core needs of its platform.
pub(crate) struct Environment {
    pub(crate) kv: KvStore,
    pub(crate) secrets: SecretStore,
    pub(crate) dialers: Dialers,
    pub(crate) account: AccountEnvironment,
}

/// A host the account's Hub reaches.
pub(crate) struct RelayHost {
    pub(crate) server_id: String,
    pub(crate) label: String,
    pub(crate) route: Route,
    /// The grant, for a host shared with the account.
    pub(crate) share: Option<HostShare>,
}

/// The dialers of the platform.
pub(crate) fn platform_dialers() -> Dialers {
    Rc::new(|route, token| route.dial(token).into_dialer())
}

impl Environment {
    pub(crate) fn platform() -> Self {
        Self {
            kv: KvStore::platform(),
            secrets: SecretStore::platform(),
            dialers: platform_dialers(),
            account: AccountEnvironment::platform(),
        }
    }
}

/// Listeners of the core: they outlive a `shutdown`.
#[derive(Default)]
pub(crate) struct Signals {
    pub(crate) hosts: Listeners<Vec<HostView>>,
    pub(crate) tree: Listeners<TreePatch>,
    pub(crate) attention: Listeners<AttentionNotice>,
    pub(crate) account: Listeners<AccountView>,
}

thread_local! {
    static SIGNALS: Rc<Signals> = Rc::default();
    static CURRENT: RefCell<Option<Rc<CoreRuntime>>> = const { RefCell::new(None) };
}

/// The listeners of this engine thread.
pub(crate) fn signals() -> Rc<Signals> {
    SIGNALS.with(Clone::clone)
}

/// The preferences nobody changed.
pub(crate) fn default_preferences() -> CorePreferences {
    CorePreferences {
        send_behavior: SendBehavior::Steer,
        tool_detail_level: ToolDetailLevel::Overview,
        auto_expand_reasoning: false,
        terminal_scrollback: 10_000,
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedPreferences {
    send_behavior: String,
    detailed_tools: bool,
    auto_expand_reasoning: bool,
    terminal_scrollback: u32,
}

impl SavedPreferences {
    fn of(preferences: &CorePreferences) -> Self {
        Self {
            send_behavior: match preferences.send_behavior {
                SendBehavior::Interrupt => "interrupt",
                SendBehavior::Steer => "steer",
                SendBehavior::Queue => "queue",
            }
            .to_owned(),
            detailed_tools: preferences.tool_detail_level == ToolDetailLevel::Detailed,
            auto_expand_reasoning: preferences.auto_expand_reasoning,
            terminal_scrollback: preferences.terminal_scrollback,
        }
    }

    fn preferences(&self) -> CorePreferences {
        CorePreferences {
            send_behavior: match self.send_behavior.as_str() {
                "interrupt" => SendBehavior::Interrupt,
                "queue" => SendBehavior::Queue,
                _ => SendBehavior::Steer,
            },
            tool_detail_level: if self.detailed_tools {
                ToolDetailLevel::Detailed
            } else {
                ToolDetailLevel::Overview
            },
            auto_expand_reasoning: self.auto_expand_reasoning,
            terminal_scrollback: self.terminal_scrollback.min(MAX_SCROLLBACK),
        }
    }
}

/// A host as it is saved: never a token.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SavedHost {
    server_id: String,
    label: String,
    #[serde(default)]
    share: Option<String>,
    #[serde(default)]
    last_success: Option<String>,
    connections: Vec<Route>,
}

fn token_account(server_id: &str, route: &Route) -> String {
    format!("host:{server_id}:{}", route.connection_id())
}

/// Runs a blocking call (key store, HTTPS) off the engine thread.
pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if tokio::runtime::Handle::try_current().is_ok() {
            return tokio::task::spawn_blocking(work).await.ok();
        }
        if nsh_core::prelude::try_os().is_some() {
            return nsh_core::prelude::background(async move {
                tokio::task::spawn_blocking(work).await.ok()
            })
            .await
            .ok()
            .flatten();
        }
    }
    Some(work())
}

/// What a probe learned.
struct Probed {
    server_id: String,
    version: String,
    hostname: Option<String>,
    latency_ms: u32,
}

/// The headless core of one engine thread.
pub(crate) struct CoreRuntime {
    account: Rc<AccountRuntime>,
    client_id: String,
    kv: KvStore,
    secrets: SecretStore,
    dialers: Dialers,
    signals: Rc<Signals>,
    hosts: RefCell<BTreeMap<String, Rc<HostRuntime>>>,
    sessions: RefCell<HashMap<String, Instance<HostSession>>>,
    tree: RefCell<TreeState>,
    preferences: RefCell<CorePreferences>,
    presence: RefCell<Option<Presence>>,
    visible_since_ms: Cell<f64>,
    changed_hosts: RefCell<BTreeSet<String>>,
    hosts_flush: Cell<bool>,
    tree_flush: Cell<bool>,
    loaded: Cell<bool>,
    loading: Changes,
}

impl CoreRuntime {
    /// The started core.
    pub(crate) fn current() -> Option<Rc<Self>> {
        CURRENT.with(|current| current.borrow().clone())
    }

    /// The started core, or `core_not_started`.
    pub(crate) fn require() -> Result<Rc<Self>, CoreError> {
        Self::current().ok_or_else(CoreError::not_started)
    }

    /// Installs a core; `false` with the one there is when it was started already. The caller
    /// of a new one runs [`Self::load`].
    pub(crate) fn install(options: CoreOptions, environment: Environment) -> (Rc<Self>, bool) {
        if let Some(current) = Self::current() {
            return (current, false);
        }
        let Environment {
            kv,
            secrets,
            dialers,
            account,
        } = environment;
        let client_id = kv
            .get_json::<String>(CLIENT_ID_KEY)
            .filter(|id| ait_wire::id::valid_id(id))
            .unwrap_or_else(|| {
                let id = uuid::Uuid::new_v4().to_string();
                kv.set_json(CLIENT_ID_KEY, &id);
                id
            });
        let preferences = kv
            .get_json::<SavedPreferences>(PREFERENCES_KEY)
            .map_or_else(default_preferences, |saved| saved.preferences());
        let signals = signals();
        let core = Rc::new_cyclic(|core| Self {
            account: AccountRuntime::new(
                core.clone(),
                options,
                account,
                kv.clone(),
                secrets.clone(),
                signals.account.clone(),
            ),
            client_id,
            kv,
            secrets,
            dialers,
            signals,
            hosts: RefCell::default(),
            sessions: RefCell::default(),
            tree: RefCell::default(),
            preferences: RefCell::new(preferences),
            presence: RefCell::new(None),
            visible_since_ms: Cell::new(now_ms()),
            changed_hosts: RefCell::default(),
            hosts_flush: Cell::new(false),
            tree_flush: Cell::new(false),
            loaded: Cell::new(false),
            loading: Changes::default(),
        });
        CURRENT.with(|current| *current.borrow_mut() = Some(core.clone()));
        (core, true)
    }

    /// Brings up the saved hosts and the daemon of this machine.
    pub(crate) async fn load(self: &Rc<Self>) {
        let saved: Vec<SavedHost> = self.kv.get_json(HOSTS_KEY).unwrap_or_default();
        for host in saved {
            let mut connections = Vec::with_capacity(host.connections.len());
            for route in host.connections {
                let secrets = self.secrets.clone();
                let account = token_account(&host.server_id, &route);
                // A key store that cannot be read leaves the host without its token.
                let token = blocking(move || secrets.get_string(&account).ok().flatten())
                    .await
                    .flatten()
                    .map(|token| Secret::new(&token));
                connections.push(ConnectionSpec {
                    route,
                    token,
                    announced: false,
                });
            }
            if !self.is_installed() {
                return;
            }
            let share = match host.share.as_deref() {
                Some("view") => Some(SharePermission::View),
                Some("edit") => Some(SharePermission::Edit),
                _ => None,
            };
            self.create_host(
                host.server_id,
                host.label,
                share,
                connections,
                host.last_success,
            );
        }
        let core = Rc::downgrade(self);
        bridge::set_local_daemon_hook(Some(Rc::new(move |daemon| {
            if let Some(core) = core.upgrade() {
                core.apply_local(daemon);
            }
        })));
        if let Some(daemon) = bridge::local_daemon() {
            self.apply_local(Some(daemon));
        }
        self.account.restore().await;
        self.loaded.set(true);
        self.loading.notify();
    }

    /// Waits for [`Self::load`].
    pub(crate) async fn loaded(&self) {
        while !self.loaded.get() {
            self.loading.after(self.loading.version()).await;
        }
    }

    fn is_installed(self: &Rc<Self>) -> bool {
        Self::current().is_some_and(|current| Rc::ptr_eq(&current, self))
    }

    /// Closes every connection and forgets the runtime.
    pub(crate) fn shutdown(&self) {
        bridge::set_local_daemon_hook(None);
        self.account.shutdown();
        CURRENT.with(|current| current.borrow_mut().take());
        let hosts = std::mem::take(&mut *self.hosts.borrow_mut());
        for (server_id, host) in &hosts {
            host.stop();
            self.tree.borrow_mut().remove_host(server_id);
        }
        self.sessions.borrow_mut().clear();
        self.loaded.set(true);
        self.loading.notify();
        let patch = self.tree.borrow_mut().flush_patch();
        if let Some(patch) = patch {
            self.signals.tree.emit(&patch);
        }
        self.signals.hosts.emit(&Vec::new());
    }

    /// The identity of this client at every daemon.
    pub(crate) fn client_id(&self) -> &str {
        &self.client_id
    }

    /// The account.
    pub(crate) fn account(&self) -> &Rc<AccountRuntime> {
        &self.account
    }

    /// How to reach `route`.
    pub(crate) fn dialer(&self, route: &Route, token: Option<Secret>) -> Rc<dyn SocketDialer> {
        match route {
            Route::AccountRelay { node_id, share, .. } => {
                self.account.relay_dialer(node_id, share.as_deref())
            }
            _ => (self.dialers)(route, token),
        }
    }

    /// Makes the relay connections of the hosts exactly `desired`; direct ones stay. A host in
    /// `offline` (server id and name) stays listed with no relay connection; any other host
    /// left without a connection is removed.
    pub(crate) fn apply_relays(
        self: &Rc<Self>,
        desired: Vec<RelayHost>,
        offline: Vec<(String, String)>,
    ) {
        for host in self.all_hosts() {
            let listed = offline.iter().any(|(id, _)| id == host.server_id());
            for spec in host.connections() {
                let id = spec.route.connection_id();
                let kept = desired.iter().any(|relay| {
                    relay.server_id == host.server_id() && relay.route.connection_id() == id
                });
                if spec.route.is_relay() && !kept {
                    let (_, empty) = host.remove_connection(&id);
                    if empty && !listed {
                        self.drop_host(host.server_id());
                    }
                }
            }
            // One listed while offline has no connection to lose when the account forgets it.
            if !listed
                && host.connections().is_empty()
                && self.host(host.server_id()).is_ok()
                && !desired
                    .iter()
                    .any(|relay| relay.server_id == host.server_id())
            {
                self.drop_host(host.server_id());
            }
        }
        for (server_id, label) in offline {
            if self.host(&server_id).is_err() {
                self.create_host(server_id, label, None, Vec::new(), None);
            }
        }
        for relay in desired {
            let spec = ConnectionSpec {
                route: relay.route,
                token: None,
                // Never saved: the account brings it again.
                announced: true,
            };
            match self.host(&relay.server_id) {
                Ok(host) => {
                    if !host
                        .connections()
                        .iter()
                        .any(|known| known.route == spec.route)
                    {
                        host.add_connection(spec);
                    }
                }
                Err(_) => {
                    self.create_host(relay.server_id.clone(), relay.label, None, vec![spec], None);
                }
            }
            if let Some(share) = relay.share
                && let Ok(host) = self.host(&relay.server_id)
            {
                host.set_share(share);
            }
        }
    }

    fn create_host(
        self: &Rc<Self>,
        server_id: String,
        label: String,
        share: Option<SharePermission>,
        connections: Vec<ConnectionSpec>,
        last_success: Option<String>,
    ) -> Rc<HostRuntime> {
        let host = HostRuntime::new(
            self,
            server_id.clone(),
            label,
            share,
            connections,
            last_success,
        );
        self.hosts
            .borrow_mut()
            .insert(server_id.clone(), host.clone());
        host.start();
        self.host_changed(&server_id);
        host
    }

    /// The runtime of a host.
    pub(crate) fn host(&self, server_id: &str) -> Result<Rc<HostRuntime>, CoreError> {
        self.hosts
            .borrow()
            .get(server_id)
            .cloned()
            .ok_or_else(|| CoreError::unknown_host(server_id))
    }

    fn all_hosts(&self) -> Vec<Rc<HostRuntime>> {
        self.hosts.borrow().values().cloned().collect()
    }

    /// The session object of a host, the same at every call.
    pub(crate) fn session(&self, server_id: &str) -> Result<Instance<HostSession>, CoreError> {
        let host = self.host(server_id)?;
        let mut sessions = self.sessions.borrow_mut();
        if let Some(session) = sessions.get(server_id)
            && !session.is_disposed()
        {
            return Ok(session.clone());
        }
        let session = Instance::new(HostSession::new(&host));
        sessions.insert(server_id.to_owned(), session.clone());
        Ok(session)
    }

    /// The hosts, local first.
    pub(crate) fn hosts(&self) -> Vec<HostView> {
        let mut views: Vec<HostView> = self.all_hosts().iter().map(|host| host.view()).collect();
        views.sort_by(|a, b| {
            (!a.is_local, &a.label, &a.server_id).cmp(&(!b.is_local, &b.label, &b.server_id))
        });
        views
    }

    /// Records that a host changed; its listeners hear it in the next frame.
    pub(crate) fn host_changed(self: &Rc<Self>, server_id: &str) {
        self.changed_hosts.borrow_mut().insert(server_id.to_owned());
        if self.hosts_flush.replace(true) {
            return;
        }
        let core = self.clone();
        time::spawn_local(async move {
            time::sleep(FRAME).await;
            core.hosts_flush.set(false);
            let changed = std::mem::take(&mut *core.changed_hosts.borrow_mut());
            if !core.is_installed() {
                return;
            }
            for server_id in changed {
                if let Ok(host) = core.host(&server_id) {
                    host.emit_view();
                }
            }
            if !core.signals.hosts.is_empty() {
                core.signals.hosts.emit(&core.hosts());
            }
        });
    }

    /// Changes the tree; its listeners hear one patch a frame.
    pub(crate) fn edit_tree<R>(self: &Rc<Self>, edit: impl FnOnce(&mut TreeState) -> R) -> R {
        let result = edit(&mut self.tree.borrow_mut());
        if !self.tree_flush.replace(true) {
            let core = self.clone();
            time::spawn_local(async move {
                time::sleep(FRAME).await;
                core.tree_flush.set(false);
                let patch = core.tree.borrow_mut().flush_patch();
                if let Some(patch) = patch
                    && core.is_installed()
                {
                    core.signals.tree.emit(&patch);
                }
            });
        }
        result
    }

    /// The tree now.
    pub(crate) fn tree(&self) -> TreeSnapshot {
        self.tree.borrow().snapshot()
    }

    /// One agent of the tree.
    pub(crate) fn tree_agent(&self, server_id: &str, agent_id: &str) -> Option<AgentView> {
        self.tree.borrow().agent(server_id, agent_id)
    }

    /// Tells the listeners that an agent asks for the user.
    pub(crate) fn attention(&self, notice: &AttentionNotice) {
        self.signals.attention.emit(notice);
    }

    /// The preferences in use.
    pub(crate) fn preferences(&self) -> CorePreferences {
        self.preferences.borrow().clone()
    }

    /// Replaces the preferences.
    pub(crate) fn set_preferences(&self, mut preferences: CorePreferences) {
        preferences.terminal_scrollback = preferences.terminal_scrollback.min(MAX_SCROLLBACK);
        self.kv
            .set_json(PREFERENCES_KEY, &SavedPreferences::of(&preferences));
        *self.preferences.borrow_mut() = preferences;
        for host in self.all_hosts() {
            host.preferences_changed();
        }
    }

    /// Records what the user looks at and tells every host.
    pub(crate) fn set_presence(&self, presence: Presence) {
        let was_visible = self.presence.borrow().as_ref().map(|p| p.visible);
        if was_visible != Some(presence.visible) {
            self.visible_since_ms.set(now_ms());
        }
        *self.presence.borrow_mut() = Some(presence.clone());
        let visible = presence.visible;
        self.account.set_presence(presence);
        for host in self.all_hosts() {
            self.send_presence_to(&host);
            if visible {
                host.reload_failed();
            }
        }
    }

    /// Tells one host what the user looks at.
    pub(crate) fn send_presence_to(&self, host: &HostRuntime) {
        let presence = self.presence.borrow().clone();
        if let Some(presence) = presence {
            host.send_presence(&presence, self.visible_since_ms.get());
        }
    }

    /// Saves the connection that worked.
    pub(crate) fn host_connected(&self, host: &HostRuntime) {
        if host.connections().iter().any(|spec| !spec.announced) {
            self.persist();
        }
    }

    fn persist(&self) {
        let saved: Vec<SavedHost> = self
            .all_hosts()
            .iter()
            .filter_map(|host| {
                let connections: Vec<Route> = host
                    .connections()
                    .into_iter()
                    .filter(|spec| !spec.announced)
                    .map(|spec| spec.route)
                    .collect();
                if connections.is_empty() {
                    return None;
                }
                let (label, share, last_success) = host.saved();
                Some(SavedHost {
                    server_id: host.server_id().to_owned(),
                    label,
                    share: share.map(|share| match share {
                        SharePermission::View => "view".to_owned(),
                        SharePermission::Edit => "edit".to_owned(),
                    }),
                    last_success,
                    connections,
                })
            })
            .collect();
        self.kv.set_json(HOSTS_KEY, &saved);
    }

    async fn probe(&self, route: &Route, token: Option<Secret>) -> Result<Probed, CoreError> {
        let dialer = self.dialer(route, token);
        let conn = time::timeout(
            PROBE_TIMEOUT,
            DaemonConnection::connect(
                dialer.as_ref(),
                &self.client_id,
                ConnectMode::Auto {
                    prefer_split: false,
                },
            ),
        )
        .await
        .map_err(|()| CoreError::offline("Connecting to the host took too long."))??;
        let drive = conn.drive();
        time::spawn_local(async move {
            let _ = drive.await;
        });
        let latency = conn.ping(PROBE_TIMEOUT).await;
        let info = conn.server_info();
        conn.close("probed");
        Ok(Probed {
            latency_ms: latency?,
            hostname: info
                .extra
                .get("hostname")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned),
            version: info.version.unwrap_or_default(),
            server_id: info.server_id,
        })
    }

    /// Connects once, tells what answered, keeps nothing.
    pub(crate) async fn probe_host(&self, input: HostInput) -> Result<HostProbe, CoreError> {
        let (route, token) = Route::from_input(input)?;
        let probed = self.probe(&route, token).await?;
        Ok(HostProbe {
            known: self.hosts.borrow().contains_key(&probed.server_id),
            server_id: probed.server_id,
            version: probed.version,
            latency_ms: probed.latency_ms,
        })
    }

    /// Adds a host, or another connection of one it knows.
    pub(crate) async fn add_host(self: &Rc<Self>, input: HostInput) -> Result<HostView, CoreError> {
        let (route, token) = Route::from_input(input)?;
        let probed = self.probe(&route, token.clone()).await?;
        if !self.is_installed() {
            return Err(CoreError::not_started());
        }
        let secrets = self.secrets.clone();
        let account = token_account(&probed.server_id, &route);
        let value = token.as_ref().map(|token| token.expose().to_owned());
        // Without a key store the token stays in memory until the app ends.
        blocking(move || match value {
            Some(value) => secrets.set_string(&account, &value),
            None => secrets.delete(&account),
        })
        .await;
        let spec = ConnectionSpec {
            route,
            token,
            announced: false,
        };
        let host = if let Ok(host) = self.host(&probed.server_id) {
            host.add_connection(spec);
            host
        } else {
            let label = probed.hostname.unwrap_or_else(|| spec.route.display());
            self.create_host(probed.server_id, label, None, vec![spec], None)
        };
        self.persist();
        Ok(host.view())
    }

    /// Names a host on this device.
    pub(crate) fn rename_host(&self, server_id: &str, label: &str) -> Result<(), CoreError> {
        let label = label.trim();
        if label.is_empty() {
            return Err(CoreError::invalid_input("`label` is empty."));
        }
        self.host(server_id)?.set_label(label.to_owned());
        self.persist();
        Ok(())
    }

    fn drop_host(self: &Rc<Self>, server_id: &str) {
        let removed = self.hosts.borrow_mut().remove(server_id);
        if let Some(host) = removed {
            host.stop();
        }
        self.sessions.borrow_mut().remove(server_id);
        self.edit_tree(|tree| tree.remove_host(server_id));
        self.host_changed(server_id);
    }

    async fn forget_token(&self, server_id: &str, route: &Route) {
        let secrets = self.secrets.clone();
        let account = token_account(server_id, route);
        // A key store that cannot delete keeps an entry nothing reads.
        blocking(move || secrets.delete(&account)).await;
    }

    /// Forgets a host, or only one of its connections.
    pub(crate) async fn remove_host(
        self: &Rc<Self>,
        server_id: &str,
        connection_id: Option<&str>,
    ) -> Result<(), CoreError> {
        let host = self.host(server_id)?;
        let (removed, empty) = match connection_id {
            Some(id) => {
                let (removed, empty) = host.remove_connection(id);
                let removed = removed
                    .ok_or_else(|| CoreError::invalid_input("The host has no such connection."))?;
                (vec![removed], empty)
            }
            None => (host.connections(), true),
        };
        if empty {
            self.drop_host(server_id);
        }
        self.persist();
        for spec in removed {
            self.forget_token(server_id, &spec.route).await;
        }
        Ok(())
    }

    /// Takes the announcement of this machine's daemon.
    fn apply_local(self: &Rc<Self>, daemon: Option<LocalDaemon>) {
        let announced = daemon.as_ref().and_then(|daemon| {
            let (host, port) = daemon.connect_address.rsplit_once(':')?;
            Some(ConnectionSpec {
                route: Route::DirectTcp {
                    host: host.trim_matches(['[', ']']).to_owned(),
                    port: port.parse().ok()?,
                    tls: false,
                },
                token: Some(daemon.token.clone()),
                announced: true,
            })
        });
        let server_id = daemon.map(|daemon| daemon.server_id);
        // What an earlier announcement added and this one does not is gone.
        for host in self.all_hosts() {
            let kept = announced
                .as_ref()
                .filter(|_| server_id.as_deref() == Some(host.server_id()))
                .map(|spec| spec.route.connection_id());
            for spec in host.connections() {
                let id = spec.route.connection_id();
                if spec.announced && !spec.route.is_relay() && kept.as_deref() != Some(id.as_str())
                {
                    let (_, empty) = host.remove_connection(&id);
                    if empty {
                        self.drop_host(host.server_id());
                    }
                }
            }
        }
        let (Some(spec), Some(server_id)) = (announced, server_id) else {
            return;
        };
        match self.host(&server_id) {
            Ok(host) => host.add_connection(spec),
            Err(_) => {
                self.create_host(
                    server_id,
                    "This computer".to_owned(),
                    None,
                    vec![spec],
                    None,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests;
