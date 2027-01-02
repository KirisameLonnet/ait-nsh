use std::rc::{Rc, Weak};
use std::time::Duration;

use nsh_core::{JsonValue, prelude::*};

use crate::{AgentSession, AgentView, ComposerModel, CoreError, DraftConfig, TerminalSession};

use self::runtime::HostRuntime as Runtime;

pub(crate) mod directory;
pub(crate) mod download;
pub(crate) mod features;
pub(crate) mod route;
pub(crate) mod runtime;

pub(crate) use runtime::HostRuntime;

/// How a host is reached.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PropEnum)]
pub enum HostTransport {
    /// A WebSocket to an address.
    DirectTcp,
    /// A Unix domain socket of this machine.
    DirectSocket,
    /// A named pipe of this Windows machine.
    DirectPipe,
    /// A port forwarded by `ssh`.
    RemoteSsh,
    /// The Hub of the account.
    AccountRelay,
}

/// The state of a host's connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum HostStatus {
    /// Nothing asked for a connection.
    Idle,
    /// The first attempt, or another one, runs.
    Connecting,
    /// Connected; requests go through.
    Online,
    /// Not reachable now; the core keeps trying.
    Offline,
    /// Refused in a way that trying again does not change.
    Error,
}

/// One way to reach a host.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HostConnectionView {
    /// What `removeHost` takes.
    pub connection_id: String,
    /// How it goes there.
    pub transport: HostTransport,
    /// `127.0.0.1:7316`, `user@host`, ... never a token.
    pub display: String,
    /// Its state.
    pub status: HostStatus,
    /// The last round trip in milliseconds.
    #[prop(nullable)]
    pub latency_ms: Option<u32>,
    /// The one in use.
    pub active: bool,
}

/// What a share lets the user do.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum SharePermission {
    /// Look, change nothing.
    View,
    /// Work with the agents.
    Edit,
}

/// The grant a shared host is reached through.
#[derive(Debug, Clone, PartialEq, Eq, JsObject)]
pub struct HostShare {
    /// `node`, `project`, `workspace` or `agent`.
    pub resource_kind: String,
    /// The shared resource on its host; empty for a whole node.
    pub resource_key: String,
    /// What the sharer calls it.
    pub display_name: String,
    /// The role the handshake of the connection in use told, or `custom`; none without one.
    #[prop(nullable)]
    pub role: Option<String>,
    /// Whether that handshake lets the guest send messages.
    pub can_send_message: bool,
    /// The methods that handshake allows the guest; none without one.
    pub allows: Vec<String>,
}

/// A host.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HostView {
    /// The lasting identity its daemon gave.
    pub server_id: String,
    /// Its name on this device.
    pub label: String,
    /// It is the daemon of this machine.
    pub is_local: bool,
    /// The state of the connection in use.
    pub status: HostStatus,
    /// Every known way to it.
    pub connections: Vec<HostConnectionView>,
    /// Set when it is shared with the user.
    #[prop(nullable)]
    pub share_permission: Option<SharePermission>,
    /// The grant, while the host is reached as a guest.
    #[prop(nullable)]
    pub share: Option<HostShare>,
    /// The daemon's version, once known.
    #[prop(nullable)]
    pub version: Option<String>,
    /// The daemon's process: another one after a restart.
    #[prop(nullable)]
    pub instance_id: Option<String>,
    /// The derived features the host has (`agentInputQueue`, `rewind`, ...).
    pub features: Vec<String>,
    /// Why it is not online.
    #[prop(nullable)]
    pub error: Option<CoreError>,
    /// When the next attempt runs, in epoch milliseconds.
    #[prop(nullable)]
    pub next_retry_at_ms: Option<f64>,
}

/// A host to add. Tokens go to the secret store and never come back to TSX.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(tag = "kind")]
pub enum HostInput {
    /// A daemon that listens on an address.
    DirectTcp {
        /// A name or an IP address.
        host: String,
        /// The daemon's port.
        port: u16,
        /// Connect with `wss:`.
        tls: bool,
        /// The daemon's token, if it asks for one.
        token: Option<String>,
    },
    /// A daemon behind a Unix domain socket.
    DirectSocket {
        /// The socket's path.
        path: String,
        /// The daemon's token, if it asks for one.
        token: Option<String>,
    },
    /// A daemon behind a named pipe.
    DirectPipe {
        /// The pipe's name.
        path: String,
        /// The daemon's token, if it asks for one.
        token: Option<String>,
    },
    /// A daemon reached through `ssh`.
    RemoteSsh {
        /// `user@host`, or a host of `~/.ssh/config`.
        target: String,
        /// The port of the SSH server.
        ssh_port: Option<u16>,
        /// 7316 when left out.
        daemon_port: Option<u16>,
        /// The daemon's token.
        token: String,
    },
}

/// What answered a probe.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HostProbe {
    /// The lasting identity its daemon gave.
    pub server_id: String,
    /// The daemon's version.
    pub version: String,
    /// The round trip in milliseconds.
    pub latency_ms: u32,
    /// The core already knows this host.
    pub known: bool,
}

/// How a request runs.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
#[prop(exact)]
pub struct RequestOptions {
    /// 60000 when left out.
    pub timeout_ms: Option<u32>,
}

/// What a kept subscription tells.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(tag = "type")]
pub enum SubscriptionEvent {
    /// The first answer, and again after every reconnect: replace what you have.
    Snapshot {
        /// The host's answer.
        result: JsonValue,
    },
    /// An update after the snapshot.
    Update {
        /// The event's method.
        method: String,
        /// Its parameters.
        params: JsonValue,
    },
    /// The connection went; a `snapshot` follows.
    Restoring,
    /// It ended for good.
    Failed {
        /// Why.
        error: CoreError,
    },
}

/// A file from the host.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct HostFile {
    /// Its media type.
    pub mime: String,
    /// Its size in bytes.
    pub size: f64,
    /// Whether the content is text.
    #[prop(ts = "\"utf-8\" | \"binary\"")]
    pub encoding: String,
    /// What a write must name to replace this content.
    #[prop(nullable)]
    pub revision: Option<String>,
    /// When it last changed, as an RFC 3339 time.
    pub modified_at: String,
    /// Its name, when the host gave one.
    #[prop(nullable)]
    pub file_name: Option<String>,
    /// Its content.
    pub bytes: Vec<u8>,
}

/// A file to send.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct UploadInput {
    /// Its file name.
    pub name: String,
    /// Its media type.
    pub mime: String,
    /// Its content.
    pub bytes: Vec<u8>,
}

/// How far a transfer is.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TransferProgress {
    /// Bytes the host has.
    pub done: f64,
    /// Bytes in all.
    pub total: f64,
}

/// A downloaded single-use artifact saved on this device.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DownloadedArtifact {
    /// Where the file was written on disk.
    pub path: String,
    /// Size of the saved file in bytes.
    pub size: f64,
}

/// The connection of one host.
#[class]
pub struct HostSession {
    server_id: String,
    runtime: Weak<Runtime>,
}

impl HostSession {
    pub(crate) fn new(runtime: &Rc<Runtime>) -> Self {
        Self {
            server_id: runtime.server_id().to_owned(),
            runtime: Rc::downgrade(runtime),
        }
    }

    fn runtime(&self) -> Result<Rc<Runtime>, CoreError> {
        self.runtime
            .upgrade()
            .ok_or_else(|| CoreError::unknown_host(&self.server_id))
    }

    /// The runtime for a member that cannot reject.
    fn live(&self) -> Rc<Runtime> {
        match self.runtime() {
            Ok(runtime) => runtime,
            // The host was removed while TSX still held it: a runtime that connects nowhere.
            Err(_) => Runtime::detached(&self.server_id),
        }
    }
}

#[class]
impl HostSession {
    /// The host.
    #[getter]
    pub fn server_id(&self) -> String {
        self.server_id.clone()
    }

    /// The host now.
    pub fn view(&self) -> HostView {
        self.live().view()
    }

    /// Hears the host's changes.
    pub fn on_change(&mut self, #[args(host)] listener: Callback<HostView>) -> Stop {
        self.live().on_change(listener)
    }

    /// Whether the host has a derived feature.
    pub fn supports(&self, feature: String) -> bool {
        self.live().supports_feature(&feature)
    }

    /// Whether the host implements a method.
    pub fn implements(&self, method: String) -> bool {
        self.live().implements_method(&method)
    }

    /// Connects now instead of at the next retry, and reads again what failed to load.
    pub fn retry(&mut self) {
        let host = self.live();
        host.retry();
        host.reload_failed();
    }

    /// Calls any method of the protocol. Writes are never sent twice: a lost connection
    /// rejects with `core_connection_lost`, and the caller asks what happened.
    pub async fn request(
        this: Instance<HostSession>,
        method: String,
        params: JsonValue,
        options: Option<RequestOptions>,
    ) -> Result<JsonValue, JsError> {
        let runtime = this.with(HostSession::runtime)?;
        let timeout = options
            .and_then(|options| options.timeout_ms)
            .map(|ms| Duration::from_millis(u64::from(ms)));
        Ok(runtime.request(&method, params, timeout).await?)
    }

    /// Subscribes, resubscribes after every reconnect, and releases on stop.
    pub fn subscribe(
        &mut self,
        method: String,
        params: JsonValue,
        #[args(event)] listener: Callback<SubscriptionEvent>,
    ) -> Stop {
        Stop::new(
            self.live()
                .subscribe(method, params, Rc::new(move |event| listener.post(event))),
        )
    }

    /// Hears an event of the protocol the core does not model.
    pub fn on_event(
        &mut self,
        method: String,
        #[args(params)] listener: Callback<JsonValue>,
    ) -> Stop {
        self.live().on_event(method, listener)
    }

    /// Reads a file of a workspace (`fs.explorer.request` with binary frames).
    pub async fn read_file(
        this: Instance<HostSession>,
        params: JsonValue,
    ) -> Result<HostFile, JsError> {
        let runtime = this.with(HostSession::runtime)?;
        Ok(runtime.read_file(params).await?)
    }

    /// Sends a file; resolves with the host's answer.
    pub async fn upload(
        this: Instance<HostSession>,
        file: UploadInput,
        #[args(progress)] on_progress: Option<Callback<TransferProgress>>,
    ) -> Result<JsonValue, JsError> {
        let runtime = this.with(HostSession::runtime)?;
        let progress = on_progress.map(|callback| {
            Rc::new(move |progress| callback.post(progress)) as Rc<dyn Fn(TransferProgress)>
        });
        Ok(runtime.upload(file, progress).await?)
    }

    /// Streams a single-use download artifact (such as a timeline export) to disk.
    pub async fn download_artifact(
        this: Instance<HostSession>,
        download_id: String,
        token: String,
        file_name: String,
        expected_size: f64,
        #[args(progress)] on_progress: Option<Callback<TransferProgress>>,
    ) -> Result<DownloadedArtifact, JsError> {
        let runtime = this.with(HostSession::runtime)?;
        let progress = on_progress.map(|callback| {
            std::rc::Rc::new(move |progress| callback.post(progress))
                as std::rc::Rc<dyn Fn(TransferProgress)>
        });
        Ok(runtime
            .download_artifact(&download_id, &token, &file_name, expected_size, progress)
            .await?)
    }

    /// Cancels an in-flight download started with `downloadArtifact`.
    pub fn cancel_download(&self, download_id: String) {
        self.live().cancel_download(&download_id);
    }

    /// The session of an agent; the same object while it is used.
    pub fn agent(&mut self, agent_id: String) -> Instance<AgentSession> {
        self.live().agent(&agent_id)
    }

    /// The read-only session of a sub-agent the provider runs by itself (no composer, no
    /// permissions, no queue: those members throw `core_read_only`).
    pub fn provider_subagent(
        &mut self,
        parent_agent_id: String,
        subagent_id: String,
    ) -> Instance<AgentSession> {
        self.live()
            .provider_subagent(&parent_agent_id, &subagent_id)
    }

    /// The composer of a draft: no agent yet, `cwd` says where `@` looks.
    pub fn draft(&mut self, draft_id: String, config: DraftConfig) -> Instance<ComposerModel> {
        self.live().draft(&draft_id, config)
    }

    /// Creates an agent; the same `idempotencyKey` never creates two.
    pub async fn create_agent(
        this: Instance<HostSession>,
        params: JsonValue,
    ) -> Result<AgentView, JsError> {
        let runtime = this.with(HostSession::runtime)?;
        Ok(runtime.create_agent(params).await?)
    }

    /// Opens a terminal of the host; the same object while it is open.
    pub fn terminal(&mut self, terminal_id: String) -> Instance<TerminalSession> {
        self.live().terminal(&terminal_id)
    }
}
