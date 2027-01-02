use nsh_core::prelude::*;

use crate::core::runtime::{CoreRuntime, Environment, default_preferences, signals};
use crate::tasks;
use crate::tree::TreeState;
use crate::{HostInput, HostProbe, HostSession, HostView, TreePatch, TreeSnapshot};

pub(crate) mod runtime;

/// An error as state (a rejected Promise carries the same `code`).
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CoreError {
    /// A stable code: the daemon's or Hub's own, or one of the core's `core_*`.
    pub code: String,
    /// For people; never matched on.
    pub message: String,
    /// Whether the same action may succeed later.
    pub retryable: bool,
}

/// How the core starts.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(exact)]
pub struct CoreOptions {
    /// The app's version, sent as the client's version.
    pub client_version: String,
    /// The name this device registers with (the system's when left out).
    pub device_name: Option<String>,
}

/// What Enter does while an agent runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum SendBehavior {
    /// Stops the running turn and starts one with the message.
    Interrupt,
    /// Sends the message into the running turn.
    Steer,
    /// Leaves the message for the next turn.
    Queue,
}

/// How much of the tool calls shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ToolDetailLevel {
    /// Calls in a row become one closed group.
    Overview,
    /// Every call has a row of its own.
    Detailed,
}

/// The settings the core's state machines read.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct CorePreferences {
    /// Default `steer`.
    pub send_behavior: SendBehavior,
    /// Default `overview`.
    pub tool_detail_level: ToolDetailLevel,
    /// Default `false`.
    pub auto_expand_reasoning: bool,
    /// Lines a terminal keeps, default 10000 (0 to 1000000).
    pub terminal_scrollback: u32,
}

/// What the user looks at: `session.heartbeat` and the Hub's `state` come from it.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct Presence {
    /// The app is in the foreground.
    pub visible: bool,
    /// The host of the focused agent or terminal.
    pub server_id: Option<String>,
    /// The focused agent.
    pub agent_id: Option<String>,
    /// The focused terminal.
    pub terminal_id: Option<String>,
}

/// Why an agent asks for attention.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AttentionReason {
    /// Its turn ended.
    Finished,
    /// Its turn failed.
    Error,
    /// It waits for an answer.
    Permission,
}

/// An agent asks for the user's attention.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AttentionNotice {
    /// The agent's host.
    pub server_id: String,
    /// The agent.
    pub agent_id: String,
    /// Its workspace.
    #[prop(nullable)]
    pub workspace_id: Option<String>,
    /// Why it asks.
    pub reason: AttentionReason,
    /// The host decided a system notification is due.
    pub should_notify: bool,
    /// The title of a notification.
    pub title: String,
    /// The text of a notification.
    pub body: String,
    /// Epoch milliseconds.
    pub at_ms: f64,
}

/// The headless core: hosts, the state tree, preferences.
#[module]
pub struct Core;

#[module]
impl Core {
    /// Selects the Host-side scope for an explicitly opened file.
    ///
    /// Relative paths keep `workspace_root`. Absolute paths outside it use their filesystem
    /// root, matching Ait's file preview. The caller keeps the workspace's Host, which still
    /// enforces its permissions and protected directories. No local filesystem is consulted.
    ///
    /// # Arguments
    /// `workspace_root` is the workspace directory on the selected Host. `path` is the file
    /// explicitly opened on that Host.
    ///
    /// # Returns
    /// The Host-side scope and requested path, without accessing a filesystem.
    ///
    /// # Errors
    /// Returns `core_invalid_input` for invalid paths or relative paths without a rooted workspace.
    pub fn file_target(workspace_root: String, path: String) -> Result<crate::FileTarget, JsError> {
        Ok(crate::files::resolve(&workspace_root, &path)?)
    }

    /// Loads the saved hosts and connects them. A second call does nothing.
    pub fn start(options: CoreOptions, cx: CallCx<'_>) -> Later<()> {
        // A reload ended the task everything runs in: begin again.
        if let Some(core) = CoreRuntime::current()
            && !tasks::running()
        {
            core.shutdown();
        }
        if CoreRuntime::current().is_none() {
            cx.start(tasks::drive());
        }
        let (core, fresh) = CoreRuntime::install(options, Environment::platform());
        Later::new(async move {
            if fresh {
                core.load().await;
            } else {
                core.loaded().await;
            }
            Ok::<(), JsError>(())
        })
    }

    /// Closes every connection; `start` begins again.
    #[expect(
        clippy::unused_async,
        clippy::unused_async_trait_impl,
        reason = "TSX is given a Promise"
    )]
    pub async fn shutdown() {
        if let Some(core) = CoreRuntime::current() {
            core.shutdown();
        }
    }

    /// The hosts, local first.
    pub fn hosts() -> Vec<HostView> {
        CoreRuntime::current().map_or_else(Vec::new, |core| core.hosts())
    }

    /// Hears every change of the hosts, whole.
    pub fn on_hosts(#[args(hosts)] listener: Callback<Vec<HostView>>) -> Stop {
        signals().hosts.add_callback(listener)
    }

    /// Adds a host, or another connection of one it knows (same server id).
    pub async fn add_host(input: HostInput) -> Result<HostView, JsError> {
        let core = CoreRuntime::require()?;
        Ok(core.add_host(input).await?)
    }

    /// Connects once, tells what answered, keeps nothing.
    pub async fn probe_host(input: HostInput) -> Result<HostProbe, JsError> {
        let core = CoreRuntime::require()?;
        Ok(core.probe_host(input).await?)
    }

    /// Names a host on this device.
    #[expect(
        clippy::unused_async,
        clippy::unused_async_trait_impl,
        reason = "TSX is given a Promise"
    )]
    pub async fn rename_host(server_id: String, label: String) -> Result<(), JsError> {
        Ok(CoreRuntime::require()?.rename_host(&server_id, &label)?)
    }

    /// Forgets a host, or only one of its connections.
    pub async fn remove_host(
        server_id: String,
        connection_id: Option<String>,
    ) -> Result<(), JsError> {
        let core = CoreRuntime::require()?;
        Ok(core
            .remove_host(&server_id, connection_id.as_deref())
            .await?)
    }

    /// The session of a host; the same object at every call. Throws `core_unknown_host`.
    pub fn host(server_id: String) -> Result<Instance<HostSession>, JsError> {
        Ok(CoreRuntime::require()?.session(&server_id)?)
    }

    /// The projects, workspaces and agents of every host.
    pub fn tree() -> TreeSnapshot {
        CoreRuntime::current().map_or_else(|| TreeState::default().snapshot(), |core| core.tree())
    }

    /// Hears the tree's changes, at most one per frame.
    pub fn on_tree(#[args(patch)] listener: Callback<TreePatch>) -> Stop {
        signals().tree.add_callback(listener)
    }

    /// Hears agents asking for attention.
    pub fn on_attention(#[args(notice)] listener: Callback<AttentionNotice>) -> Stop {
        signals().attention.add_callback(listener)
    }

    /// The preferences in use.
    pub fn preferences() -> CorePreferences {
        CoreRuntime::current().map_or_else(default_preferences, |core| core.preferences())
    }

    /// Replaces the preferences; open sessions follow in their next patch.
    pub fn set_preferences(preferences: CorePreferences) {
        if let Some(core) = CoreRuntime::current() {
            core.set_preferences(preferences);
        }
    }

    /// Tells the core what the user looks at.
    pub fn set_presence(presence: Presence) {
        if let Some(core) = CoreRuntime::current() {
            core.set_presence(presence);
        }
    }
}
