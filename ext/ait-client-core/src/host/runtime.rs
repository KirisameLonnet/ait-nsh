//! The runtime of one host: its connection supervisor, state and sessions.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::rc::{Rc, Weak};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ait_wire::frames::terminal::TerminalFrame;
use ait_wire::handshake::ServerInfo;
use nsh_core::JsonValue;
use nsh_core::prelude::{Callback, Instance, Stop};
use serde_json::{Value, json};

use super::directory::{Change, Checkpoint, Directory, ListOptions};
use super::features;
use super::route::Route;
use crate::agent::AgentRuntime;
use crate::bridge::{Secret, register_host_bridge, unregister_host_bridge};
use crate::composer::ComposerRuntime;
use crate::core::runtime::CoreRuntime;
use crate::listeners::{Changes, Listeners};
use crate::net::{
    ConnectMode, DaemonConnection, EndpointSelector, IncomingTerminalFrame, ReconnectBackoff,
    UploadProgressCallback, endpoint::EndpointCandidate,
};
use crate::terminal::TerminalRuntime;
use crate::time::{self, format_rfc3339, now_ms};
use crate::tree::{parse_agent_view, parse_project_view, parse_workspace_view};
use crate::{
    AgentSession, AgentView, ComposerModel, CoreError, CorePreferences, DownloadedArtifact,
    DraftConfig, HostConnectionView, HostFile, HostShare, HostStatus, HostView, Presence,
    SharePermission, TerminalSession, TransferProgress, UploadInput,
};

mod events;
mod subscription;

use subscription::Subscriptions;

/// How long one connection attempt may take.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
/// How often the connection in use is pinged.
const PING_INTERVAL: Duration = Duration::from_secs(10);
/// How long a ping may take.
const PING_TIMEOUT: Duration = Duration::from_secs(15);
/// Pings in a row that may fail before the connection is given up.
const PING_FAILURES: u32 = 2;
/// The other connections are measured every this many pings (30 s).
const PROBE_EVERY: u32 = 3;
/// A connection that lasted less than this is retried with backoff.
const STABLE_AFTER: Duration = Duration::from_secs(10);
/// How long a replaced connection lives on for its requests in flight.
const RETIRE_AFTER: Duration = Duration::from_secs(60);
/// How long a creation whose answer was lost is asked about.
const CREATION_DEADLINE: Duration = Duration::from_secs(120);
/// Terminal frames kept while their subscription's answer is on its way.
const STRAY_FRAMES: usize = 64;

/// The events of the session the core asks every host for.
const SESSION_EVENTS: &[&str] = &[
    "project.update",
    "provider.snapshot.update",
    "agent.attention.required",
    "agent.permission.request",
    "agent.permission.resolved",
    "checkout.status.update",
    "script_status_update",
    "workspace.setup.progress",
    "workspace_setup_status",
    "agent.provider_subagents.update",
    "terminal.attention.required",
    "status.server_info",
    "status.daemon_config_changed",
    "activity.log",
];

/// A point in time that a paused test clock moves.
#[derive(Clone, Copy)]
struct Stamp {
    #[cfg(not(target_arch = "wasm32"))]
    at: tokio::time::Instant,
    #[cfg(target_arch = "wasm32")]
    at: f64,
}

impl Stamp {
    fn now() -> Self {
        Self {
            #[cfg(not(target_arch = "wasm32"))]
            at: tokio::time::Instant::now(),
            #[cfg(target_arch = "wasm32")]
            at: now_ms(),
        }
    }

    fn elapsed(self) -> Duration {
        #[cfg(not(target_arch = "wasm32"))]
        {
            self.at.elapsed()
        }
        #[cfg(target_arch = "wasm32")]
        {
            Duration::from_secs_f64((now_ms() - self.at).max(0.0) / 1000.0)
        }
    }
}

/// One way to a host, as it is given to the runtime.
#[derive(Debug, Clone)]
pub(crate) struct ConnectionSpec {
    pub(crate) route: Route,
    pub(crate) token: Option<Secret>,
    /// Announced by the desktop host: its token is never saved.
    pub(crate) announced: bool,
}

impl ConnectionSpec {
    /// Whether it goes to this machine.
    pub(crate) fn is_local(&self) -> bool {
        match &self.route {
            Route::AccountRelay { .. } => false,
            _ if self.announced => true,
            Route::DirectSocket { .. } | Route::DirectPipe { .. } => true,
            Route::DirectTcp { host, .. } => {
                matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1")
            }
            Route::RemoteSsh { .. } => false,
        }
    }
}

struct Way {
    spec: ConnectionSpec,
    status: HostStatus,
    latency_ms: Option<u32>,
    prefer_split: bool,
}

#[derive(Clone)]
struct Active {
    conn: DaemonConnection,
    id: String,
    epoch: u64,
}

struct State {
    label: String,
    /// What the user may do over the connection in use.
    share_permission: Option<SharePermission>,
    /// The saved share of the host, which direct connections have.
    base_share: Option<SharePermission>,
    /// The grant the account announced, if the host is shared with it.
    shared: Option<HostShare>,
    /// The role of the last guest handshake.
    role: Option<String>,
    /// For a guest, the only methods it may call; none while the owner is connected.
    allows: Option<Vec<String>>,
    ways: Vec<Way>,
    last_success: Option<String>,
    status: HostStatus,
    error: Option<CoreError>,
    next_retry_at_ms: Option<f64>,
    active: Option<Active>,
    epoch: u64,
    info: Option<ServerInfo>,
    features: Vec<String>,
    retired: Vec<DaemonConnection>,
    /// The agents whose timelines are watched, with their watchers.
    timelines: BTreeMap<String, u32>,
    stray_frames: VecDeque<IncomingTerminalFrame>,
    stopped: bool,
    retry: bool,
}

#[derive(Default)]
struct Sessions {
    agents: HashMap<String, Rc<AgentRuntime>>,
    agent_objects: HashMap<String, Instance<AgentSession>>,
    drafts: HashMap<String, Instance<ComposerModel>>,
    terminals: HashMap<String, Rc<TerminalRuntime>>,
    terminal_objects: HashMap<String, Instance<TerminalSession>>,
}

/// The connection of one host and everything bound to it.
pub(crate) struct HostRuntime {
    core: Weak<CoreRuntime>,
    server_id: String,
    state: RefCell<State>,
    /// Wakes the supervisor: the connection closed, a retry, the end.
    wake: Rc<Changes>,
    /// Told on every change of the status.
    changed: Rc<Changes>,
    directories: RefCell<[Checkpoint; 3]>,
    sessions: RefCell<Sessions>,
    subscriptions: RefCell<Subscriptions>,
    listeners: Listeners<HostView>,
    event_listeners: RefCell<HashMap<String, Listeners<JsonValue>>>,
    downloads: RefCell<HashMap<String, Arc<AtomicBool>>>,
    links: RefCell<Vec<Weak<subscription::MainLink>>>,
    creating: Cell<u32>,
    /// Counts the timeline subscriptions begun: only the latest may go on.
    timeline_syncs: Rc<Cell<u64>>,
}

/// Why a connection stopped being the one in use.
enum Ended {
    Stopped,
    Lost(CoreError),
    Switched(DaemonConnection, String),
}

/// Whether trying again cannot change the outcome.
fn fatal(error: &CoreError) -> bool {
    matches!(
        error.code.as_str(),
        "unauthorized"
            | "forbidden"
            | "unsupported_protocol"
            | "core_server_mismatch"
            | "core_unsupported_transport"
            | "core_invalid_input"
    )
}

fn directory_index(directory: Directory) -> usize {
    match directory {
        Directory::Projects => 0,
        Directory::Workspaces => 1,
        Directory::Agents => 2,
    }
}

fn start_driving(conn: &DaemonConnection) {
    let drive = conn.drive();
    time::spawn_local(async move {
        let _ = drive.await;
    });
}

/// Subscribes `conn` to `ids`. If a narrowed guest grant refuses one id (or one disappeared),
/// falls back to the admitted subset so allowed agents continue streaming. Every request replaces
/// the whole set, so once a later call has raised `latest` past `turn` this one stops.
async fn sync_timeline_set(
    conn: DaemonConnection,
    ids: Vec<String>,
    latest: Rc<Cell<u64>>,
    turn: u64,
) {
    const METHOD: &str = "agent.timeline.set_subscription.request";
    match conn
        .request(METHOD, json!({ "agentIds": &ids }), None)
        .await
    {
        Ok(_) => return,
        Err(error)
            if ids.len() > 1 && matches!(error.code.as_str(), "forbidden" | "agent_not_found") => {}
        Err(_) => return,
    }
    let mut kept = Vec::new();
    for id in ids {
        if latest.get() != turn {
            return;
        }
        if conn
            .request(METHOD, json!({ "agentIds": [&id] }), None)
            .await
            .is_ok()
        {
            kept.push(id);
        }
    }
    if !kept.is_empty() && latest.get() == turn {
        let _ = conn
            .request(METHOD, json!({ "agentIds": kept }), None)
            .await;
    }
}

impl HostRuntime {
    /// A runtime that does nothing until [`Self::start`].
    pub(crate) fn new(
        core: &Rc<CoreRuntime>,
        server_id: String,
        label: String,
        share_permission: Option<SharePermission>,
        connections: Vec<ConnectionSpec>,
        last_success: Option<String>,
    ) -> Rc<Self> {
        Self::build(
            Rc::downgrade(core),
            server_id,
            label,
            share_permission,
            connections,
            last_success,
        )
    }

    fn build(
        core: Weak<CoreRuntime>,
        server_id: String,
        label: String,
        share_permission: Option<SharePermission>,
        connections: Vec<ConnectionSpec>,
        last_success: Option<String>,
    ) -> Rc<Self> {
        // Until the handshake tells, a host known only through a share is read-only.
        let guest_only =
            !connections.is_empty() && connections.iter().all(|spec| spec.route.share().is_some());
        let effective = if guest_only {
            Some(SharePermission::View)
        } else {
            share_permission
        };
        let ways = connections
            .into_iter()
            .map(|spec| Way {
                spec,
                status: HostStatus::Idle,
                latency_ms: None,
                prefer_split: false,
            })
            .collect();
        Rc::new(Self {
            core,
            server_id,
            state: RefCell::new(State {
                label,
                share_permission: effective,
                base_share: share_permission,
                shared: None,
                role: None,
                allows: guest_only.then(Vec::new),
                ways,
                last_success,
                status: HostStatus::Idle,
                error: None,
                next_retry_at_ms: None,
                active: None,
                epoch: 0,
                info: None,
                features: Vec::new(),
                retired: Vec::new(),
                timelines: BTreeMap::new(),
                stray_frames: VecDeque::new(),
                stopped: false,
                retry: false,
            }),
            wake: Rc::default(),
            changed: Rc::default(),
            directories: RefCell::default(),
            sessions: RefCell::default(),
            subscriptions: RefCell::default(),
            listeners: Listeners::default(),
            event_listeners: RefCell::default(),
            downloads: RefCell::default(),
            links: RefCell::default(),
            creating: Cell::new(0),
            timeline_syncs: Rc::default(),
        })
    }

    /// A host that was removed: it has no core and no connection.
    pub(crate) fn detached(server_id: &str) -> Rc<Self> {
        Self::build(
            Weak::new(),
            server_id.to_owned(),
            String::new(),
            None,
            Vec::new(),
            None,
        )
    }

    /// Connects and keeps connected.
    pub(crate) fn start(self: &Rc<Self>) {
        register_host_bridge(
            &self.server_id,
            Rc::new(subscription::BridgeHandle(Rc::downgrade(self))),
        );
        time::spawn_local(supervise(Rc::downgrade(self), self.wake.clone()));
    }

    /// Ends the connection and drops every session.
    pub(crate) fn stop(&self) {
        unregister_host_bridge(&self.server_id);
        self.state.borrow_mut().stopped = true;
        // Their owner asked for the end: they hear nothing of it.
        self.subscriptions.borrow_mut().clear();
        let active = self.suspend(&CoreError::connection_lost("The host was closed."));
        let retired = {
            let mut state = self.state.borrow_mut();
            state.status = HostStatus::Idle;
            state.next_retry_at_ms = None;
            std::mem::take(&mut state.retired)
        };
        for conn in active.into_iter().chain(retired) {
            conn.close("The host was closed.");
        }
        let sessions = std::mem::take(&mut *self.sessions.borrow_mut());
        drop(sessions);
        self.event_listeners.borrow_mut().clear();
        for flag in self.downloads.borrow_mut().drain() {
            flag.1.store(true, Ordering::Relaxed);
        }
        self.links.borrow_mut().clear();
        self.wake.notify();
        self.changed.notify();
        self.listeners.clear();
    }

    pub(crate) fn stopped(&self) -> bool {
        self.state.borrow().stopped
    }

    /// Its lasting identity.
    pub(crate) fn server_id(&self) -> &str {
        &self.server_id
    }

    /// The state of its connection.
    pub(crate) fn status(&self) -> HostStatus {
        self.state.borrow().status
    }

    /// The preferences of the core.
    pub(crate) fn preferences(&self) -> CorePreferences {
        self.core
            .upgrade()
            .map_or_else(crate::core::runtime::default_preferences, |core| {
                core.preferences()
            })
    }

    /// Whether the user may only look.
    pub(crate) fn is_read_only(&self) -> bool {
        self.state.borrow().share_permission == Some(SharePermission::View)
    }

    /// Whether the host has a derived feature.
    pub(crate) fn supports_feature(&self, feature: &str) -> bool {
        self.state
            .borrow()
            .features
            .iter()
            .any(|name| name == feature)
    }

    /// Whether this client is connected as a guest through a share.
    pub(crate) fn is_guest(&self) -> bool {
        self.state.borrow().allows.is_some()
    }

    /// Whether this client may call `method` to write. A guest may only when its grant names
    /// it; nothing unknown is allowed.
    pub(crate) fn may(&self, method: &str) -> bool {
        let state = self.state.borrow();
        match &state.allows {
            Some(allows) => allows.iter().any(|allowed| allowed == method),
            None => state.share_permission != Some(SharePermission::View),
        }
    }

    /// Whether the host implements a method.
    pub(crate) fn implements_method(&self, method: &str) -> bool {
        self.state
            .borrow()
            .info
            .as_ref()
            .is_some_and(|info| info.implements(method))
    }

    /// The host as TSX sees it.
    pub(crate) fn view(&self) -> HostView {
        let state = self.state.borrow();
        let active = state.active.as_ref().map(|active| active.id.as_str());
        let connections = state
            .ways
            .iter()
            .map(|way| {
                let connection_id = way.spec.route.connection_id();
                let in_use = active == Some(connection_id.as_str());
                HostConnectionView {
                    transport: way.spec.route.transport(),
                    display: way.spec.route.display(),
                    status: if in_use { state.status } else { way.status },
                    latency_ms: way.latency_ms,
                    active: in_use,
                    connection_id,
                }
            })
            .collect();
        let info = state.info.as_ref();
        HostView {
            server_id: self.server_id.clone(),
            label: state.label.clone(),
            is_local: state.ways.iter().any(|way| way.spec.is_local()),
            status: state.status,
            connections,
            share_permission: state.share_permission,
            share: state
                .share_permission
                .and(state.shared.clone())
                .map(|share| {
                    // Without a live handshake nothing is known about the role.
                    let (role, allows) = match state.status {
                        HostStatus::Online => {
                            (state.role.clone(), state.allows.clone().unwrap_or_default())
                        }
                        _ => (None, Vec::new()),
                    };
                    HostShare {
                        role,
                        can_send_message: allows
                            .iter()
                            .any(|method| method == "agent.message.send.request"),
                        allows,
                        ..share
                    }
                }),
            version: info.and_then(|info| info.version.clone()),
            instance_id: info.and_then(|info| info.instance_id.clone()),
            features: state.features.clone(),
            error: state.error.clone(),
            next_retry_at_ms: state.next_retry_at_ms,
        }
    }

    /// Hears the host's changes.
    pub(crate) fn on_change(&self, listener: Callback<HostView>) -> Stop {
        self.listeners.add_callback(listener)
    }

    /// Tells the host's own listeners its view.
    pub(crate) fn emit_view(&self) {
        if !self.listeners.is_empty() {
            self.listeners.emit(&self.view());
        }
    }

    fn publish(&self) {
        self.changed.notify();
        if let Some(core) = self.core.upgrade() {
            core.host_changed(&self.server_id);
        }
    }

    /// Its name on this device.
    pub(crate) fn set_label(&self, label: String) {
        self.state.borrow_mut().label = label;
        self.publish();
    }

    /// Keeps what the account says is shared.
    pub(crate) fn set_share(&self, share: HostShare) {
        if self.state.borrow().shared.as_ref() == Some(&share) {
            return;
        }
        self.state.borrow_mut().shared = Some(share);
        self.publish();
    }

    /// Adds a way to it, or replaces the one of the same id.
    pub(crate) fn add_connection(&self, spec: ConnectionSpec) {
        {
            let mut state = self.state.borrow_mut();
            let id = spec.route.connection_id();
            if let Some(way) = state
                .ways
                .iter_mut()
                .find(|way| way.spec.route.connection_id() == id)
            {
                // A way the user saved stays saved when it is announced too.
                let announced = way.spec.announced && spec.announced;
                way.spec = ConnectionSpec { announced, ..spec };
            } else {
                state.ways.push(Way {
                    spec,
                    status: HostStatus::Idle,
                    latency_ms: None,
                    prefer_split: false,
                });
            }
        }
        if self.status() != HostStatus::Online {
            self.retry();
        }
        self.publish();
    }

    /// Forgets one way; returns it and whether none is left.
    pub(crate) fn remove_connection(&self, id: &str) -> (Option<ConnectionSpec>, bool) {
        let (removed, empty, active) = {
            let mut state = self.state.borrow_mut();
            let position = state
                .ways
                .iter()
                .position(|way| way.spec.route.connection_id() == id);
            let removed = position.map(|position| state.ways.remove(position).spec);
            let active = state
                .active
                .as_ref()
                .filter(|active| active.id == id)
                .map(|active| active.conn.clone());
            (removed, state.ways.is_empty(), active)
        };
        if let Some(conn) = active {
            conn.close("The connection was removed.");
            self.wake.notify();
        } else if empty {
            self.wake.notify();
        }
        self.publish();
        (removed, empty)
    }

    /// Every way to it.
    pub(crate) fn connections(&self) -> Vec<ConnectionSpec> {
        self.state
            .borrow()
            .ways
            .iter()
            .map(|way| way.spec.clone())
            .collect()
    }

    /// What is saved of it: label, share, the last connection that worked.
    pub(crate) fn saved(&self) -> (String, Option<SharePermission>, Option<String>) {
        let state = self.state.borrow();
        (
            state.label.clone(),
            state.base_share,
            state.last_success.clone(),
        )
    }

    /// Connects now instead of at the next retry.
    pub(crate) fn retry(&self) {
        self.state.borrow_mut().retry = true;
        self.wake.notify();
    }

    fn connection(&self) -> Result<DaemonConnection, CoreError> {
        self.state
            .borrow()
            .active
            .as_ref()
            .map(|active| active.conn.clone())
            .ok_or_else(|| CoreError::offline("The host is not connected."))
    }

    fn is_current(&self, epoch: u64) -> bool {
        self.state
            .borrow()
            .active
            .as_ref()
            .is_some_and(|active| active.epoch == epoch)
    }

    /// Calls a method of the protocol.
    pub(crate) async fn request(
        &self,
        method: &str,
        params: Value,
        timeout: Option<Duration>,
    ) -> Result<Value, CoreError> {
        let conn = self.connection()?;
        let refused = self.state.borrow().allows.is_some() && !self.may(method);
        if refused {
            return Err(CoreError::read_only("This share does not allow that."));
        }
        conn.request(method, params, timeout).await
    }

    /// Sends a one-way event.
    pub(crate) fn send_event(&self, method: &str, params: Value) -> Result<(), CoreError> {
        self.connection()?.send_event(method, params)
    }

    /// Sends a binary terminal frame.
    pub(crate) fn send_terminal_frame(&self, frame: &TerminalFrame<'_>) -> Result<(), CoreError> {
        self.connection()?.send_terminal_frame(frame)
    }

    /// Reads a file of a workspace.
    pub(crate) async fn read_file(&self, params: Value) -> Result<HostFile, CoreError> {
        let conn = self.connection()?;
        conn.read_file(params).await
    }

    /// Sends a file.
    pub(crate) async fn upload(
        &self,
        file: UploadInput,
        on_progress: Option<UploadProgressCallback>,
    ) -> Result<Value, CoreError> {
        let conn = self.connection()?;
        conn.upload(file, on_progress).await
    }

    /// Streams a single-use download artifact over HTTP to the local download directory.
    pub(crate) async fn download_artifact(
        &self,
        download_id: &str,
        token: &str,
        file_name: &str,
        expected_size: f64,
        on_progress: Option<Rc<dyn Fn(TransferProgress)>>,
    ) -> Result<DownloadedArtifact, CoreError> {
        let target = {
            let state = self.state.borrow();
            let active = state
                .active
                .as_ref()
                .ok_or_else(|| CoreError::offline("The host is not connected."))?;
            let way = state
                .ways
                .iter()
                .find(|w| w.spec.route.connection_id() == active.id)
                .ok_or_else(|| CoreError::offline("The host is not connected."))?;
            super::download::artifact_target(
                &way.spec.route,
                way.spec.token.as_ref(),
                token,
                file_name,
                expected_size,
            )?
        };
        let cancelled = Arc::new(AtomicBool::new(false));
        self.downloads
            .borrow_mut()
            .insert(download_id.to_owned(), Arc::clone(&cancelled));
        let flag = Arc::clone(&cancelled);
        let result = {
            #[cfg(not(target_arch = "wasm32"))]
            {
                let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<TransferProgress>();
                let dir = super::download::resolve_download_dir();
                let work = crate::core::runtime::blocking(move || {
                    super::download::download_to_dir(&target, &dir, &flag, |progress| {
                        let _ = tx.send(progress);
                    })
                });
                let drain = on_progress.as_ref().map(|cb| {
                    let cb = Rc::clone(cb);
                    async move {
                        while let Some(progress) = rx.recv().await {
                            cb(progress);
                        }
                    }
                });
                match drain {
                    Some(drain) => {
                        let (res, ()) = futures_util::future::join(work, drain).await;
                        res.unwrap_or_else(|| {
                            Err(CoreError::new("core_io", "Download task failed.", false))
                        })
                    }
                    None => work.await.unwrap_or_else(|| {
                        Err(CoreError::new("core_io", "Download task failed.", false))
                    }),
                }
            }
            #[cfg(target_arch = "wasm32")]
            {
                let _ = (flag, on_progress, target);
                Err(CoreError::unsupported(
                    "Saving downloaded exports directly is not supported on web.",
                ))
            }
        };
        self.downloads.borrow_mut().remove(download_id);
        result
    }

    /// Cancels an active artifact download by id.
    pub(crate) fn cancel_download(&self, download_id: &str) {
        if let Some(flag) = self.downloads.borrow().get(download_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    /// Adds a watcher of an agent's timeline.
    pub(crate) fn watch_timeline(&self, agent_id: &str) {
        let added = {
            let mut state = self.state.borrow_mut();
            let count = state.timelines.entry(agent_id.to_owned()).or_insert(0);
            *count += 1;
            *count == 1
        };
        if added {
            self.send_timeline_set();
        }
    }

    /// Removes a watcher of an agent's timeline.
    pub(crate) fn unwatch_timeline(&self, agent_id: &str) {
        let removed = {
            let mut state = self.state.borrow_mut();
            match state.timelines.get_mut(agent_id) {
                Some(count) if *count > 1 => {
                    *count -= 1;
                    false
                }
                Some(_) => state.timelines.remove(agent_id).is_some(),
                None => false,
            }
        };
        if removed {
            self.send_timeline_set();
        }
    }

    fn timeline_ids(&self) -> Vec<String> {
        self.state.borrow().timelines.keys().cloned().collect()
    }

    fn send_timeline_set(&self) {
        let Ok(conn) = self.connection() else { return };
        // A lost connection sends the whole set again when it returns.
        time::spawn_local(self.sync_timelines(conn, self.timeline_ids()));
    }

    fn sync_timelines(
        &self,
        conn: DaemonConnection,
        ids: Vec<String>,
    ) -> impl Future<Output = ()> + 'static {
        let turn = self.timeline_syncs.get().wrapping_add(1);
        self.timeline_syncs.set(turn);
        sync_timeline_set(conn, ids, Rc::clone(&self.timeline_syncs), turn)
    }

    /// Takes the frames that came for `slot` before its terminal knew it.
    pub(crate) fn take_frames(&self, slot: u8) -> Vec<IncomingTerminalFrame> {
        let mut state = self.state.borrow_mut();
        let (taken, kept) = std::mem::take(&mut state.stray_frames)
            .into_iter()
            .partition::<Vec<_>, _>(|frame| frame.slot == slot);
        state.stray_frames = kept.into();
        taken
    }

    /// Tells the host what the user looks at.
    pub(crate) fn send_presence(&self, presence: &Presence, visible_since_ms: f64) {
        if self.status() != HostStatus::Online {
            return;
        }
        let here = presence.server_id.as_deref() == Some(self.server_id.as_str());
        let params = json!({
            "deviceType": if cfg!(any(target_os = "ios", target_os = "android")) {
                "mobile"
            } else {
                "web"
            },
            "focusedAgentId": presence.agent_id.as_ref().filter(|_| here),
            "focusedTerminalId": presence.terminal_id.as_ref().filter(|_| here),
            "lastActivityAt": format_rfc3339(now_ms()),
            "appVisible": presence.visible,
            "appVisibilityChangedAt": format_rfc3339(visible_since_ms),
        });
        // Presence is repeated on the next change and on reconnect.
        let _ = self.send_event("session.heartbeat", params);
    }

    // -----------------------------------------------------------------------
    // Sessions
    // -----------------------------------------------------------------------

    pub(crate) fn agent_runtime(
        self: &Rc<Self>,
        key: &str,
        build: impl FnOnce() -> Rc<AgentRuntime>,
    ) -> Rc<AgentRuntime> {
        self.sessions
            .borrow_mut()
            .agents
            .entry(key.to_owned())
            .or_insert_with(build)
            .clone()
    }

    fn agent_object(&self, key: &str, runtime: Rc<AgentRuntime>) -> Instance<AgentSession> {
        let mut sessions = self.sessions.borrow_mut();
        if let Some(object) = sessions.agent_objects.get(key)
            && !object.is_disposed()
        {
            return object.clone();
        }
        let object = Instance::new(AgentSession::from_runtime(runtime));
        sessions
            .agent_objects
            .insert(key.to_owned(), object.clone());
        object
    }

    /// The session of an agent.
    pub(crate) fn agent(self: &Rc<Self>, agent_id: &str) -> Instance<AgentSession> {
        let view = self.tree_agent(agent_id);
        let runtime = self.agent_runtime(agent_id, || {
            AgentRuntime::new(self.clone(), agent_id.to_owned(), None, false, view)
        });
        self.agent_object(agent_id, runtime)
    }

    /// The session of a sub-agent the provider runs by itself.
    pub(crate) fn provider_subagent(
        self: &Rc<Self>,
        parent_agent_id: &str,
        subagent_id: &str,
    ) -> Instance<AgentSession> {
        let key = format!("{parent_agent_id}/{subagent_id}");
        let runtime = self.agent_runtime(&key, || {
            AgentRuntime::new(
                self.clone(),
                subagent_id.to_owned(),
                Some(parent_agent_id.to_owned()),
                true,
                None,
            )
        });
        self.agent_object(&key, runtime)
    }

    /// The composer of a draft.
    pub(crate) fn draft(
        self: &Rc<Self>,
        draft_id: &str,
        config: DraftConfig,
    ) -> Instance<ComposerModel> {
        let mut sessions = self.sessions.borrow_mut();
        if let Some(draft) = sessions.drafts.get(draft_id)
            && !draft.is_disposed()
        {
            draft.with_mut(|composer| composer.configure(config));
            return draft.clone();
        }
        let draft = Instance::new(ComposerModel::from_runtime(ComposerRuntime::for_draft(
            self.clone(),
            draft_id.to_owned(),
            config,
        )));
        sessions.drafts.insert(draft_id.to_owned(), draft.clone());
        draft
    }

    fn terminal_runtime(self: &Rc<Self>, terminal_id: &str) -> Rc<TerminalRuntime> {
        let existing = self.sessions.borrow().terminals.get(terminal_id).cloned();
        existing.unwrap_or_else(|| {
            // Built outside the borrow: it asks the host and subscribes.
            let runtime = TerminalRuntime::new(self.clone(), terminal_id.to_owned());
            self.sessions
                .borrow_mut()
                .terminals
                .insert(terminal_id.to_owned(), runtime.clone());
            runtime
        })
    }

    /// The session of a terminal.
    pub(crate) fn terminal(self: &Rc<Self>, terminal_id: &str) -> Instance<TerminalSession> {
        let runtime = self.terminal_runtime(terminal_id);
        let mut sessions = self.sessions.borrow_mut();
        if let Some(object) = sessions.terminal_objects.get(terminal_id)
            && !object.is_disposed()
        {
            return object.clone();
        }
        let object = Instance::new(TerminalSession::from_runtime(runtime));
        sessions
            .terminal_objects
            .insert(terminal_id.to_owned(), object.clone());
        object
    }

    fn agent_runtimes(&self) -> Vec<Rc<AgentRuntime>> {
        self.sessions.borrow().agents.values().cloned().collect()
    }

    fn terminal_runtimes(&self) -> Vec<Rc<TerminalRuntime>> {
        self.sessions.borrow().terminals.values().cloned().collect()
    }

    /// Lets the sessions project themselves again.
    pub(crate) fn preferences_changed(&self) {
        for agent in self.agent_runtimes() {
            agent.on_preferences_changed();
        }
    }

    fn tree_agent(&self, agent_id: &str) -> Option<AgentView> {
        self.core
            .upgrade()
            .and_then(|core| core.tree_agent(&self.server_id, agent_id))
    }

    // -----------------------------------------------------------------------
    // Creating agents
    // -----------------------------------------------------------------------

    /// Creates an agent. A lost answer is asked about, never sent again.
    pub(crate) async fn create_agent(
        self: &Rc<Self>,
        mut params: Value,
    ) -> Result<AgentView, CoreError> {
        let Some(object) = params.as_object_mut() else {
            return Err(CoreError::invalid_input("`params` must be an object."));
        };
        let key = object
            .entry("idempotencyKey")
            .or_insert_with(|| Value::String(uuid::Uuid::new_v4().to_string()))
            .as_str()
            .ok_or_else(|| CoreError::invalid_input("`idempotencyKey` must be a string."))?
            .to_owned();
        let conn = self.connection()?;
        let tracked = self.supports_feature("creationLifecycle");
        match conn.request("agent.create.request", params, None).await {
            Ok(answer) => self.created(&answer),
            Err(error)
                if tracked
                    && matches!(error.code.as_str(), "core_connection_lost" | "core_timeout") =>
            {
                self.creating.set(self.creating.get() + 1);
                let outcome = self.find_creation(&key, error).await;
                self.creating.set(self.creating.get() - 1);
                outcome
            }
            Err(error) => Err(error),
        }
    }

    fn created(self: &Rc<Self>, answer: &Value) -> Result<AgentView, CoreError> {
        let agent = answer
            .get("agent")
            .and_then(|agent| parse_agent_view(&self.server_id, agent));
        if let Some(agent) = agent {
            return Ok(self.put_created(agent));
        }
        let message = answer
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("The host created no agent.");
        let code = answer
            .get("creation")
            .and_then(|creation| creation.get("errorCode"))
            .and_then(Value::as_str)
            .unwrap_or("agent_create_failed");
        Err(CoreError::new(code, message, false))
    }

    /// Asks what became of the creation of `key`.
    async fn find_creation(
        self: &Rc<Self>,
        key: &str,
        lost: CoreError,
    ) -> Result<AgentView, CoreError> {
        let since = Stamp::now();
        let changed = self.changed.clone();
        loop {
            if self.stopped() || since.elapsed() >= CREATION_DEADLINE {
                return Err(lost);
            }
            let version = changed.version();
            let params = json!({ "kind": "agent", "idempotencyKey": key, "subscribe": false });
            match self
                .request("creation.subscribe.request", params, None)
                .await
            {
                Ok(answer) => {
                    let Some(snapshot) = answer.get("snapshot").filter(|value| value.is_object())
                    else {
                        // The host never saw it: nothing was created.
                        return Err(lost);
                    };
                    if let Some(agent) = snapshot
                        .get("agent")
                        .and_then(|agent| parse_agent_view(&self.server_id, agent))
                    {
                        return Ok(self.put_created(agent));
                    }
                    let phase = snapshot.get("phase").and_then(Value::as_str);
                    if phase == Some("failed") {
                        let text = |key: &str| snapshot.get(key).and_then(Value::as_str);
                        return Err(CoreError::new(
                            text("errorCode").unwrap_or("agent_create_failed"),
                            text("error").unwrap_or("The host could not create the agent."),
                            false,
                        ));
                    }
                    if phase == Some("completed")
                        && let Some(id) = snapshot.get("agentId").and_then(Value::as_str)
                    {
                        let answer = self
                            .request("agent.get.request", json!({ "agentId": id }), None)
                            .await?;
                        return self.created(&answer);
                    }
                    // Still in the making.
                    time::sleep(Duration::from_secs(1)).await;
                }
                Err(error)
                    if matches!(
                        error.code.as_str(),
                        "core_offline" | "core_connection_lost" | "core_timeout"
                    ) =>
                {
                    let left = CREATION_DEADLINE.saturating_sub(since.elapsed());
                    // A second without a change asks again: the loop checks the deadline.
                    let _ = time::timeout(left.min(Duration::from_secs(1)), changed.after(version))
                        .await;
                }
                Err(error) => return Err(error),
            }
        }
    }

    // -----------------------------------------------------------------------
    // The tree
    // -----------------------------------------------------------------------

    /// Adds the agent a creation answered with. Updates can overtake that answer (a first turn
    /// may already have ended), so a copy that is in the tree already is newer and stays.
    fn put_created(&self, agent: AgentView) -> AgentView {
        let known = self
            .core
            .upgrade()
            .and_then(|core| core.tree_agent(&self.server_id, &agent.agent_id));
        known.unwrap_or_else(|| {
            self.put_agent(agent.clone());
            agent
        })
    }

    /// Shows a status learned from an agent's own stream, which says nothing of what is pending
    /// or queued.
    pub(crate) fn put_agent_status(&self, agent: AgentView) {
        let runtime = self.sessions.borrow().agents.get(&agent.agent_id).cloned();
        if let Some(core) = self.core.upgrade() {
            core.edit_tree(|tree| tree.upsert_agent(agent.clone()));
        }
        if let Some(runtime) = runtime {
            runtime.update_agent_status(agent);
        }
    }

    pub(crate) fn put_agent(&self, agent: AgentView) {
        let runtime = self.sessions.borrow().agents.get(&agent.agent_id).cloned();
        if let Some(core) = self.core.upgrade() {
            core.edit_tree(|tree| tree.upsert_agent(agent.clone()));
        }
        if let Some(runtime) = runtime {
            runtime.update_agent_view(agent);
        }
    }

    fn apply(&self, directory: Directory, change: Change) {
        let Some(core) = self.core.upgrade() else {
            return;
        };
        let server = self.server_id.as_str();
        let read_only = self.is_read_only();
        match change {
            Change::Replace(rows) => match directory {
                Directory::Projects => {
                    let next = rows
                        .iter()
                        .filter_map(|row| parse_project_view(server, row))
                        .collect();
                    core.edit_tree(|tree| tree.replace_host_projects(server, next));
                }
                Directory::Workspaces => {
                    let next = rows
                        .iter()
                        .filter_map(|row| parse_workspace_view(server, row, read_only))
                        .collect();
                    core.edit_tree(|tree| tree.replace_host_workspaces(server, next));
                }
                Directory::Agents => {
                    let next: Vec<AgentView> = rows
                        .iter()
                        .filter_map(|row| parse_agent_view(server, row))
                        .collect();
                    core.edit_tree(|tree| tree.replace_host_agents(server, next.clone()));
                    for agent in next {
                        let runtime = self.sessions.borrow().agents.get(&agent.agent_id).cloned();
                        if let Some(runtime) = runtime {
                            runtime.update_agent_view(agent);
                        }
                    }
                }
            },
            Change::Upsert(value) => match directory {
                Directory::Projects => {
                    if let Some(project) = parse_project_view(server, &value) {
                        core.edit_tree(|tree| tree.upsert_project(project));
                    }
                }
                Directory::Workspaces => {
                    if let Some(workspace) = parse_workspace_view(server, &value, read_only) {
                        core.edit_tree(|tree| tree.upsert_workspace(workspace));
                    }
                }
                Directory::Agents => {
                    if let Some(agent) = parse_agent_view(server, &value) {
                        self.put_agent(agent);
                    }
                }
            },
            Change::Remove(id) => {
                let key = format!("{server}/{id}");
                core.edit_tree(|tree| {
                    let mut current = tree.snapshot();
                    match directory {
                        Directory::Projects => {
                            current
                                .projects
                                .retain(|row| row.server_id == server && row.key != key);
                            tree.replace_host_projects(server, current.projects)
                        }
                        Directory::Workspaces => {
                            current
                                .workspaces
                                .retain(|row| row.server_id == server && row.key != key);
                            tree.replace_host_workspaces(server, current.workspaces)
                        }
                        Directory::Agents => {
                            current
                                .agents
                                .retain(|row| row.server_id == server && row.key != key);
                            tree.replace_host_agents(server, current.agents)
                        }
                    }
                });
            }
        }
    }

    /// Begins a list of `directory`: updates are held from now on.
    fn begin_list(&self, directory: Directory) -> Value {
        // Real aitd refuses directory subscriptions on guest listings because they describe
        // whole-host streams.
        let options = ListOptions {
            sync: self.supports_feature("directorySync"),
            subscribe: !self.is_guest(),
            observed: self.supports_feature("unifiedSubagentAgents"),
        };
        self.directories.borrow_mut()[directory_index(directory)].begin(directory, options)
    }

    async fn list(&self, epoch: u64, directory: Directory, params: Value) {
        let Ok(conn) = self.connection() else { return };
        let mut answer = conn.request(directory.method(), params.clone(), None).await;
        // A host that numbers no changes answers a page at a time.
        while let Ok(first) = &mut answer {
            let page = first.get("pageInfo");
            let cursor = page
                .filter(|page| page.get("hasMore").and_then(Value::as_bool) == Some(true))
                .and_then(|page| page.get("nextCursor"))
                .and_then(Value::as_str);
            let Some(cursor) = cursor else { break };
            let mut next_params = params.clone();
            if let Some(map) = next_params.as_object_mut() {
                map.remove("subscribe");
                map.insert("page".to_owned(), json!({ "limit": 200, "cursor": cursor }));
            }
            match conn.request(directory.method(), next_params, None).await {
                Ok(mut next) => {
                    let mut entries = first
                        .get_mut("entries")
                        .and_then(Value::as_array_mut)
                        .map(std::mem::take)
                        .unwrap_or_default();
                    if let Some(more) = next.get_mut("entries").and_then(Value::as_array_mut) {
                        entries.append(more);
                    }
                    next["entries"] = Value::Array(entries);
                    answer = Ok(next);
                }
                Err(error) => answer = Err(error),
            }
        }
        if !self.is_current(epoch) {
            return;
        }
        let index = directory_index(directory);
        match answer {
            Ok(answer) => {
                let changes = self.directories.borrow_mut()[index].finish(directory, &answer);
                for change in changes {
                    self.apply(directory, change);
                }
                let listed = [Directory::Workspaces, Directory::Agents]
                    .into_iter()
                    .all(|one| self.directories.borrow()[directory_index(one)].loaded());
                if listed && let Some(core) = self.core.upgrade() {
                    core.edit_tree(|tree| tree.set_listed(&self.server_id));
                }
            }
            Err(_) => self.directories.borrow_mut()[index].fail(),
        }
    }

    /// Reads again the directories whose list failed. As in the original there is no timer:
    /// a new demand (what the user looks at, the app coming back, `retry`) asks again, and a
    /// new connection lists everything anyway.
    pub(crate) fn reload_failed(self: &Rc<Self>) {
        let Some(epoch) = self
            .state
            .borrow()
            .active
            .as_ref()
            .map(|active| active.epoch)
        else {
            return;
        };
        let lists: Vec<(Directory, Value)> = Directory::ALL
            .into_iter()
            .filter(|directory| self.directories.borrow()[directory_index(*directory)].failed())
            .map(|directory| (directory, self.begin_list(directory)))
            .collect();
        if lists.is_empty() {
            return;
        }
        let host = self.clone();
        time::spawn_local(async move {
            for (directory, params) in lists {
                host.list(epoch, directory, params).await;
                if !host.is_current(epoch) {
                    return;
                }
            }
        });
    }

    // -----------------------------------------------------------------------
    // Connecting
    // -----------------------------------------------------------------------

    /// The ways to try: this machine first, then the one that worked last.
    fn candidates(&self) -> Vec<(ConnectionSpec, bool)> {
        let state = self.state.borrow();
        let mut ways: Vec<&Way> = state.ways.iter().collect();
        ways.sort_by_key(|way| {
            (
                !way.spec.is_local(),
                way.spec.route.is_relay(),
                state.last_success.as_deref() != Some(way.spec.route.connection_id().as_str()),
            )
        });
        ways.into_iter()
            .map(|way| (way.spec.clone(), way.prefer_split))
            .collect()
    }

    /// Connects over one way and checks that the right daemon answered.
    async fn dial(
        &self,
        spec: &ConnectionSpec,
        prefer_split: bool,
    ) -> Result<DaemonConnection, CoreError> {
        let core = self.core.upgrade().ok_or_else(CoreError::not_started)?;
        let dialer = core.dialer(&spec.route, spec.token.clone());
        let conn = time::timeout(
            CONNECT_TIMEOUT,
            DaemonConnection::connect(
                dialer.as_ref(),
                core.client_id(),
                ConnectMode::Auto { prefer_split },
            ),
        )
        .await
        .map_err(|()| CoreError::offline("Connecting to the host took too long."))??;
        if conn.server_info().server_id != self.server_id {
            conn.close("another host answered");
            return Err(CoreError::new(
                "core_server_mismatch",
                "Another host answers at this address.",
                false,
            ));
        }
        Ok(conn)
    }

    fn set_way(&self, id: &str, status: HostStatus, latency_ms: Option<u32>) {
        if let Some(way) = self
            .state
            .borrow_mut()
            .ways
            .iter_mut()
            .find(|way| way.spec.route.connection_id() == id)
        {
            way.status = status;
            way.latency_ms = latency_ms;
        }
    }

    async fn connect_any(&self) -> Result<(DaemonConnection, String), CoreError> {
        {
            let mut state = self.state.borrow_mut();
            state.status = HostStatus::Connecting;
            state.next_retry_at_ms = None;
        }
        self.publish();
        let mut failure: Option<CoreError> = None;
        for (spec, prefer_split) in self.candidates() {
            let id = spec.route.connection_id();
            match self.dial(&spec, prefer_split).await {
                Ok(conn) => return Ok((conn, id)),
                Err(error) => {
                    self.set_way(&id, HostStatus::Offline, None);
                    // One way that may work later keeps the host trying.
                    if failure.as_ref().is_none_or(fatal) {
                        failure = Some(error);
                    }
                }
            }
        }
        Err(failure.unwrap_or_else(|| CoreError::offline("The host has no connection.")))
    }

    /// Makes `conn` the one in use and brings everything up again over it.
    fn activate(self: &Rc<Self>, conn: DaemonConnection, id: String) -> u64 {
        start_driving(&conn);
        let info = conn.server_info();
        let split = conn.should_remember_split();
        let epoch = {
            let mut state = self.state.borrow_mut();
            state.epoch += 1;
            let epoch = state.epoch;
            let guest = state.ways.iter().any(|way| {
                way.spec.route.connection_id() == id && way.spec.route.share().is_some()
            });
            if guest {
                let (role, allows) = conn.guest_grant();
                state.share_permission = Some(match role.as_deref() {
                    Some("collaborator" | "operate") => SharePermission::Edit,
                    _ => SharePermission::View,
                });
                state.role = role;
                state.allows = Some(allows);
            } else {
                state.share_permission = state.base_share;
                state.role = None;
                state.allows = None;
            }
            state.features = features::derive(&info, state.share_permission.is_some());
            state.info = Some(info);
            state.status = HostStatus::Online;
            state.error = None;
            state.next_retry_at_ms = None;
            state.retry = false;
            state.last_success = Some(id.clone());
            for way in &mut state.ways {
                if way.spec.route.connection_id() == id {
                    way.prefer_split = split;
                    way.status = HostStatus::Online;
                }
            }
            state.active = Some(Active {
                conn: conn.clone(),
                id,
                epoch,
            });
            epoch
        };
        time::spawn_local(pump(Rc::downgrade(self), self.wake.clone(), conn, epoch));
        // Held from here, so an update that comes before its list is not lost.
        let lists: Vec<(Directory, Value)> = Directory::ALL
            .into_iter()
            .map(|directory| (directory, self.begin_list(directory)))
            .collect();
        let agents = self.agent_runtimes();
        let terminals = self.terminal_runtimes();
        self.publish();
        if let Some(core) = self.core.upgrade() {
            core.host_connected(self);
        }
        let host = self.clone();
        time::spawn_local(async move {
            host.restore(epoch, lists, agents, terminals).await;
        });
        epoch
    }

    async fn restore(
        self: &Rc<Self>,
        epoch: u64,
        lists: Vec<(Directory, Value)>,
        agents: Vec<Rc<AgentRuntime>>,
        terminals: Vec<Rc<TerminalRuntime>>,
    ) {
        let Ok(conn) = self.connection() else { return };
        let supported: Option<Vec<String>> = conn
            .server_info()
            .extra
            .get("sessionEventTypes")
            .and_then(|types| serde_json::from_value(types.clone()).ok());
        let events: Vec<&str> = SESSION_EVENTS
            .iter()
            .copied()
            .filter(|event| {
                supported
                    .as_ref()
                    .is_none_or(|types| types.iter().any(|kind| kind == event))
            })
            .collect();
        // A host without session events still serves its directories.
        let _ = conn
            .request(
                "session.events.set_subscription.request",
                json!({ "events": events, "notifications": true }),
                None,
            )
            .await;
        if !self.is_current(epoch) {
            return;
        }
        let timeline_ids = self.timeline_ids();
        if !timeline_ids.is_empty() {
            self.sync_timelines(conn.clone(), timeline_ids).await;
        }
        if !self.is_current(epoch) {
            return;
        }
        for agent in agents {
            agent.on_host_reconnected();
        }
        for terminal in terminals {
            terminal.spawn_subscribe(true);
        }
        for (directory, params) in lists {
            self.list(epoch, directory, params).await;
            if !self.is_current(epoch) {
                return;
            }
        }
        self.reopen_subscriptions();
        if let Some(core) = self.core.upgrade() {
            core.send_presence_to(self);
        }
    }

    /// Tells everything bound to the connection that it is gone. The tree stays.
    /// Returns the connection that was in use.
    fn suspend(&self, error: &CoreError) -> Option<DaemonConnection> {
        let had = self.state.borrow_mut().active.take()?;
        self.state.borrow_mut().stray_frames.clear();
        for checkpoint in self.directories.borrow_mut().iter_mut() {
            checkpoint.abandon();
        }
        for agent in self.agent_runtimes() {
            agent.on_host_disconnected();
        }
        for terminal in self.terminal_runtimes() {
            terminal.on_disconnected();
        }
        self.restoring_subscriptions();
        self.close_links(error);
        Some(had.conn)
    }

    fn disconnected(&self, error: CoreError) {
        // It closed already.
        drop(self.suspend(&error));
        {
            let mut state = self.state.borrow_mut();
            state.status = HostStatus::Offline;
            state.error = Some(error);
            for way in &mut state.ways {
                way.status = HostStatus::Idle;
            }
        }
        self.publish();
    }

    fn unreachable(&self) {
        {
            let mut state = self.state.borrow_mut();
            state.status = HostStatus::Offline;
            state.error = Some(CoreError::offline("The host is offline."));
            state.next_retry_at_ms = None;
        }
        self.publish();
    }

    fn failed(&self, error: CoreError, delay: Option<Duration>) {
        {
            let mut state = self.state.borrow_mut();
            state.status = if delay.is_some() {
                HostStatus::Offline
            } else {
                HostStatus::Error
            };
            state.error = Some(error);
            state.next_retry_at_ms = delay.map(|delay| now_ms() + delay.as_secs_f64() * 1000.0);
        }
        self.publish();
    }

    /// Replaces the connection in use; the old one serves what is in flight, then closes.
    fn retire(&self) {
        let replaced = CoreError::connection_lost("A faster connection replaced this one.");
        let Some(old) = self.suspend(&replaced) else {
            return;
        };
        self.state.borrow_mut().retired.push(old.clone());
        time::spawn_local(async move {
            time::sleep(RETIRE_AFTER).await;
            old.close("replaced by a faster connection");
        });
        self.state
            .borrow_mut()
            .retired
            .retain(|conn| !conn.is_closed());
    }

    /// Measures the other ways; a connection to switch to, when one is clearly better.
    async fn probe_others(
        &self,
        selector: &mut EndpointSelector,
    ) -> Option<(DaemonConnection, String)> {
        let (active_id, current_latency, current_local) = {
            let state = self.state.borrow();
            let active = state.active.as_ref()?;
            let way = state
                .ways
                .iter()
                .find(|way| way.spec.route.connection_id() == active.id)?;
            (active.id.clone(), way.latency_ms, way.spec.is_local())
        };
        let mut candidates = vec![EndpointCandidate {
            connection_id: active_id.clone(),
            is_local: current_local,
            online: true,
            latency_ms: current_latency,
        }];
        // Makes the one in use the selector's own.
        let _ = selector.evaluate(&candidates);
        let mut probes = Vec::new();
        for (spec, prefer_split) in self.candidates() {
            let id = spec.route.connection_id();
            if id == active_id {
                continue;
            }
            let mut latency_ms = None;
            if let Ok(conn) = self.dial(&spec, prefer_split).await {
                start_driving(&conn);
                latency_ms = conn.ping(PING_TIMEOUT).await.ok();
                probes.push((id.clone(), conn));
            }
            let status = if latency_ms.is_some() {
                HostStatus::Idle
            } else {
                HostStatus::Offline
            };
            self.set_way(&id, status, latency_ms);
            candidates.push(EndpointCandidate {
                connection_id: id,
                is_local: spec.is_local(),
                online: latency_ms.is_some(),
                latency_ms,
            });
        }
        let chosen = selector.evaluate(&candidates);
        let mut switch = None;
        for (id, conn) in probes {
            if chosen.as_deref() == Some(id.as_str()) {
                switch = Some((conn, id));
            } else {
                conn.close("measured");
            }
        }
        self.publish();
        switch
    }
}

/// Reads the events of one connection until it closes.
async fn pump(host: Weak<HostRuntime>, wake: Rc<Changes>, conn: DaemonConnection, epoch: u64) {
    loop {
        let event = conn.next_event().await;
        let closed = matches!(event, crate::net::DaemonEvent::Closed(_));
        let Some(host) = host.upgrade() else { return };
        if closed {
            wake.notify();
            return;
        }
        // A replaced connection is still read, and what it says is dropped.
        if host.is_current(epoch) {
            host.dispatch(event);
        }
    }
}

/// Keeps a host connected until it is stopped.
async fn supervise(weak: Weak<HostRuntime>, wake: Rc<Changes>) {
    let mut backoff = ReconnectBackoff::new();
    let mut selector = EndpointSelector::new();
    let mut next = None;
    loop {
        let Some(host) = weak.upgrade() else { return };
        if host.stopped() {
            return;
        }
        // No way to it: offline until one is added, which asks for a retry.
        if next.is_none() && host.state.borrow().ways.is_empty() {
            host.unreachable();
            drop(host);
            if wait(&weak, &wake, None).await {
                backoff.reset();
            }
            continue;
        }
        let connected = match next.take() {
            Some(switched) => Ok(switched),
            None => host.connect_any().await,
        };
        if host.stopped() {
            if let Ok((conn, _)) = connected {
                conn.close("The host was closed.");
            }
            return;
        }
        let delay = match connected {
            Ok((conn, id)) => {
                let since = Stamp::now();
                host.activate(conn.clone(), id);
                drop(host);
                let ended = keep(&weak, &wake, &conn, &mut selector).await;
                let Some(host) = weak.upgrade() else { return };
                match ended {
                    Ended::Stopped => return,
                    Ended::Switched(conn, id) => {
                        host.retire();
                        next = Some((conn, id));
                        continue;
                    }
                    Ended::Lost(error) => {
                        if since.elapsed() >= STABLE_AFTER || host.state.borrow().ways.is_empty() {
                            backoff.reset();
                            host.disconnected(error);
                            continue;
                        }
                        let delay = backoff.next_delay();
                        host.disconnected(error.clone());
                        host.failed(error, Some(delay));
                        Some(delay)
                    }
                }
            }
            Err(error) => {
                let delay = (!fatal(&error)).then(|| backoff.next_delay());
                host.failed(error, delay);
                drop(host);
                delay
            }
        };
        if wait(&weak, &wake, delay).await {
            backoff.reset();
        }
    }
}

/// Waits for the delay, a retry or the end. `true` when a retry was asked for.
async fn wait(weak: &Weak<HostRuntime>, wake: &Changes, delay: Option<Duration>) -> bool {
    let since = Stamp::now();
    loop {
        let version = wake.version();
        {
            let Some(host) = weak.upgrade() else {
                return false;
            };
            let mut state = host.state.borrow_mut();
            if state.stopped {
                return false;
            }
            if std::mem::take(&mut state.retry) {
                return true;
            }
            if delay.is_some() && state.ways.is_empty() {
                return false;
            }
        }
        match delay {
            Some(delay) => {
                let left = delay.saturating_sub(since.elapsed());
                if left.is_zero() {
                    return false;
                }
                // Either way the loop looks again.
                let _ = time::timeout(left, wake.after(version)).await;
            }
            None => wake.after(version).await,
        }
    }
}

/// Pings the connection in use until it ends.
async fn keep(
    weak: &Weak<HostRuntime>,
    wake: &Changes,
    conn: &DaemonConnection,
    selector: &mut EndpointSelector,
) -> Ended {
    let lost = || {
        Ended::Lost(CoreError::connection_lost(
            "The connection to the host was lost.",
        ))
    };
    let mut failures = 0;
    let mut round = 0_u32;
    loop {
        let since = Stamp::now();
        loop {
            let version = wake.version();
            if weak.upgrade().is_none_or(|host| host.stopped()) {
                return Ended::Stopped;
            }
            if conn.is_closed() {
                return lost();
            }
            let left = PING_INTERVAL.saturating_sub(since.elapsed());
            if left.is_zero() {
                break;
            }
            // Either way the loop looks again.
            let _ = time::timeout(left, wake.after(version)).await;
        }
        let answer = conn.ping(PING_TIMEOUT).await;
        let Some(host) = weak.upgrade() else {
            return Ended::Stopped;
        };
        if let Ok(latency) = answer {
            failures = 0;
            let id = host.state.borrow().active.as_ref().map(|a| a.id.clone());
            if let Some(id) = id {
                host.set_way(&id, HostStatus::Online, Some(latency));
                host.publish();
            }
        } else {
            failures += 1;
            if failures >= PING_FAILURES {
                conn.close("The host stopped answering.");
            }
            if conn.is_closed() {
                return lost();
            }
        }
        round = round.wrapping_add(1);
        if round.is_multiple_of(PROBE_EVERY)
            && host.state.borrow().ways.len() > 1
            && let Some((conn, id)) = host.probe_others(selector).await
        {
            return Ended::Switched(conn, id);
        }
    }
}

#[cfg(test)]
mod tests;
