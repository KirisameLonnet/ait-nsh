use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use nsh_core::{JsonValue, prelude::*};
use serde_json::{Value, json};

use crate::composer::{AttachmentRecord, ComposerRuntime};
use crate::host::HostRuntime;
use crate::time::{self, parse_rfc3339_ms};
use crate::tree::parse_agent_view;
use crate::{
    AgentStatus, AgentView, AttachmentView, ComposerModel, CoreError, QuestionAnswer, QuestionFlow,
    RewindMode, TimelineHits, TimelinePatch, TimelineSnapshot,
};

mod permission;
#[cfg(feature = "testkit")]
mod probe;
mod queue;
mod timeline;
mod wire;

use permission::Resident;
use queue::Waiting;
use timeline::{SyncState, Timeline};
use wire::text;

const SCREEN_BATCH: std::time::Duration = std::time::Duration::from_millis(16);

/// Whether a write may or may not have happened: it is never sent again.
pub(crate) fn outcome_unknown(error: &CoreError) -> bool {
    matches!(error.code.as_str(), "core_connection_lost" | "core_timeout")
}

/// How far the answer to a permission is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AnswerPhase {
    /// Waits for the user.
    Open,
    /// Sent; buttons lock.
    Submitting,
    /// Sent over 5 seconds ago; still locked.
    Slow,
    /// The connection went or no answer came in time: never resent, `checkPermission` asks the
    /// host.
    Uncertain,
    /// The host refused the answer; the user may answer again.
    Rejected,
}

/// What a permission is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PermissionKind {
    /// Running a tool.
    Tool,
    /// Carrying out a plan.
    Plan,
    /// A questionnaire; see `question()`.
    Question,
    /// Switching the agent's mode.
    Mode,
    /// Anything this client does not know.
    Other,
}

/// What a button answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PermissionBehavior {
    /// The agent may go on.
    Allow,
    /// The agent may not.
    Deny,
}

/// How a button looks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum PermissionVariant {
    /// The suggested answer.
    Primary,
    /// One of the other answers.
    Secondary,
    /// An answer with lasting effects.
    Danger,
}

/// Who keeps the queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum QueueOwner {
    /// The host; every client sees the same queue.
    Host,
    /// This device, for a host without queues.
    Local,
}

/// What the host is asked to do with a queued message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum QueueAction {
    /// Replace its text.
    Edit,
    /// Take it out.
    Remove,
    /// Send it into the running turn.
    Steer,
}

/// A button of a permission.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PermissionAction {
    /// What `answerPermission` takes.
    pub id: String,
    /// The text of the button.
    pub label: String,
    /// What pressing it answers.
    pub behavior: PermissionBehavior,
    /// How it looks.
    pub variant: PermissionVariant,
    /// `implement`, `implement_resume` or `dismiss`.
    #[prop(nullable)]
    pub intent: Option<String>,
}

/// A permission an agent waits for.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct PermissionView {
    /// The host's id of the request.
    pub request_id: String,
    /// The agent whose screen shows it.
    pub agent_id: String,
    /// The sub-agent that asks, when it is another.
    #[prop(nullable)]
    pub requesting_agent_id: Option<String>,
    /// What it is about.
    pub kind: PermissionKind,
    /// One line: what the agent wants to do.
    pub title: String,
    /// More about it.
    #[prop(nullable)]
    pub description: Option<String>,
    /// The plan's Markdown, for `plan`.
    #[prop(nullable)]
    pub plan_text: Option<String>,
    /// The tool call it is about, as in a timeline's `detail`.
    #[prop(nullable, ts = "{ type: string; [field: string]: unknown } | null")]
    pub detail: Option<JsonValue>,
    /// Never empty: the host's, or the defaults `accept` and `reject`.
    pub actions: Vec<PermissionAction>,
    /// How far the user's answer is.
    pub phase: AnswerPhase,
    /// Why the host refused the answer.
    #[prop(nullable)]
    pub error: Option<CoreError>,
    /// The host's own request.
    pub wire: JsonValue,
}

/// A message waiting for its turn.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct QueuedMessage {
    /// The message.
    pub message_id: String,
    /// Its text, as the host has it.
    pub text: String,
    /// How many images it carries.
    pub image_count: u32,
    /// How many other attachments it carries.
    pub attachment_count: u32,
    /// The text being edited, while `beginQueueEdit` is open on it.
    #[prop(nullable)]
    pub editing: Option<String>,
    /// Set while the host answers.
    #[prop(nullable)]
    pub pending: Option<QueueAction>,
    /// `2/5` while the host retries starting it.
    #[prop(nullable)]
    pub retry: Option<String>,
}

/// The queue of an agent.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct QueueView {
    /// `host`: every client sees it. `local`: an old host, this device keeps it.
    pub owner: QueueOwner,
    /// The messages, next one first.
    pub items: Vec<QueuedMessage>,
    /// Why the last change of the queue failed.
    #[prop(nullable)]
    pub error: Option<CoreError>,
}

/// A message taken back out of the queue.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct WithdrawnMessage {
    /// Its text; empty when the host had already sent it.
    pub text: String,
    /// The attachments, when this device still has them.
    pub attachments: Vec<AttachmentView>,
}

/// Everything of an agent's screen but its rows.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AgentScreen {
    /// Null until the host sent it.
    #[prop(nullable)]
    pub agent: Option<AgentView>,
    /// What the agent waits for, oldest first.
    pub permissions: Vec<PermissionView>,
    /// The messages waiting for their turn.
    pub queue: QueueView,
}

/// 6-state timeline synchronization machine.

#[derive(Default)]
struct AgentInner {
    agent: Option<AgentView>,
    permissions: Vec<Resident>,
    queue_items: Vec<QueuedMessage>,
    local_queue: Vec<Waiting>,
    attachment_cache: HashMap<String, Vec<AttachmentRecord>>,
    queue_error: Option<CoreError>,
    composer: Option<Instance<ComposerModel>>,
    timeline: Timeline,
    screen_dirty: bool,
    screen_flush_scheduled: bool,
    next_listener_id: u64,
    screen_listeners: Vec<(u64, Callback<AgentScreen>)>,
    timeline_listeners: Vec<(u64, Callback<TimelinePatch>)>,
}

/// One agent session. Its tasks hold it weakly while they wait, so a stopped host ends it.
pub(crate) struct AgentRuntime {
    host: Rc<HostRuntime>,
    agent_id: String,
    parent_agent_id: Option<String>,
    provider_subagent: bool,
    inner: RefCell<AgentInner>,
}

impl AgentRuntime {
    pub(crate) fn new(
        host: Rc<HostRuntime>,
        agent_id: String,
        parent_agent_id: Option<String>,
        provider_subagent: bool,
        initial_agent: Option<AgentView>,
    ) -> Rc<Self> {
        let runtime = Rc::new(Self {
            host,
            agent_id,
            parent_agent_id,
            provider_subagent,
            inner: RefCell::default(),
        });
        if let Some(agent) = initial_agent {
            runtime.update_agent_view(agent);
        }
        if provider_subagent {
            runtime.refresh_subagent();
        }
        runtime
    }

    #[must_use]
    pub(crate) fn agent_id(&self) -> &str {
        &self.agent_id
    }

    fn provider_parent(&self) -> Option<&str> {
        self.parent_agent_id
            .as_deref()
            .filter(|_| self.provider_subagent)
    }

    /// The agent whose timeline subscription carries this session's events.
    fn watched_id(&self) -> &str {
        self.provider_parent().unwrap_or(&self.agent_id)
    }

    #[must_use]
    pub(crate) fn is_read_only(&self) -> bool {
        !self.may("agent.message.send.request")
    }

    /// Whether this session takes the write `method` from this client.
    #[must_use]
    pub(crate) fn may(&self, method: &str) -> bool {
        !self.provider_subagent && self.host.may(method)
    }

    #[must_use]
    pub(crate) fn queue_owner(&self) -> QueueOwner {
        if self.host.supports_feature("agentInputQueue") {
            QueueOwner::Host
        } else {
            QueueOwner::Local
        }
    }

    #[must_use]
    pub(crate) fn screen(&self) -> AgentScreen {
        let owner = self.queue_owner();
        let inner = self.inner.borrow();
        let items = match owner {
            QueueOwner::Host => inner.queue_items.clone(),
            QueueOwner::Local => inner
                .local_queue
                .iter()
                .map(|waiting| waiting.item.clone())
                .collect(),
        };
        AgentScreen {
            agent: inner.agent.clone(),
            permissions: inner
                .permissions
                .iter()
                .map(|resident| resident.view.clone())
                .collect(),
            queue: QueueView {
                owner,
                items,
                error: inner.queue_error.clone(),
            },
        }
    }

    #[must_use]
    pub(crate) fn timeline(&self) -> TimelineSnapshot {
        self.inner.borrow().timeline.snapshot()
    }

    /// Takes a newer snapshot of the agent.
    pub(crate) fn update_agent_view(self: &Rc<Self>, view: AgentView) {
        // Only a whole snapshot says what is pending and queued.
        let pending = view
            .wire
            .get("pendingPermissions")
            .and_then(Value::as_array)
            .cloned();
        let queue = pending.is_some().then(|| {
            view.wire
                .get("inputQueue")
                .cloned()
                .unwrap_or_else(|| json!({ "nextTurn": [] }))
        });
        let status = view.status;
        let was_running = self.replace_view(view);
        if let Some(pending) = pending {
            self.seed_permissions(&pending);
        }
        if let Some(queue) = queue {
            self.set_queue(&queue);
        }
        self.settle_status(was_running, status);
    }

    /// Takes a view whose snapshot is the one already applied: only its status is news.
    pub(crate) fn update_agent_status(self: &Rc<Self>, view: AgentView) {
        let status = view.status;
        let was_running = self.replace_view(view);
        self.settle_status(was_running, status);
    }

    /// Returns whether the view before it was running.
    fn replace_view(&self, view: AgentView) -> bool {
        self.inner
            .borrow_mut()
            .agent
            .replace(view)
            .is_some_and(|agent| agent.status == AgentStatus::Running)
    }

    fn settle_status(self: &Rc<Self>, was_running: bool, status: AgentStatus) {
        self.set_turn_running(status);
        self.schedule_screen_flush();
        if was_running && status == AgentStatus::Idle && self.queue_owner() == QueueOwner::Local {
            self.drain_local_queue();
        }
    }

    /// Reads the descriptor of a provider's sub-agent.
    fn refresh_subagent(self: &Rc<Self>) {
        let Some(parent) = self.provider_parent().map(str::to_owned) else {
            return;
        };
        let runtime = Rc::downgrade(self);
        let host = Rc::clone(&self.host);
        time::spawn_local(async move {
            let params = json!({ "parentAgentId": parent });
            // Without it the session still shows the sub-agent's history.
            let Ok(answer) = host
                .request("agent.provider_subagents.list.request", params, None)
                .await
            else {
                return;
            };
            let Some(agent) = runtime.upgrade() else {
                return;
            };
            let descriptor = answer
                .get("subagents")
                .and_then(Value::as_array)
                .and_then(|all| {
                    all.iter()
                        .find(|one| text(one, "id") == Some(agent.agent_id.as_str()))
                });
            if let Some(descriptor) = descriptor {
                agent.take_descriptor(descriptor);
            }
        });
    }

    fn take_descriptor(self: &Rc<Self>, descriptor: &Value) {
        let status = match text(descriptor, "status") {
            Some("running") => "running",
            Some("failed") => "error",
            _ => "idle",
        };
        let mut wire = descriptor.clone();
        wire["status"] = json!(status);
        wire["parentAgentId"] = json!(self.parent_agent_id);
        if let Some(view) = parse_agent_view(self.host.server_id(), &wire) {
            self.update_agent_view(view);
        }
    }

    /// Takes `agent.provider_subagents.update` for this sub-agent.
    pub(crate) fn on_subagent_update(self: &Rc<Self>, params: &Value) {
        match text(params, "kind") {
            Some("timeline") => self.on_timeline_event(params),
            Some("upsert") => {
                if let Some(descriptor) = params.get("subagent") {
                    self.take_descriptor(descriptor);
                }
            }
            Some("remove") => {
                self.inner.borrow_mut().agent = None;
                self.schedule_screen_flush();
            }
            _ => {}
        }
    }

    pub(crate) fn on_screen(self: &Rc<Self>, listener: Callback<AgentScreen>) -> Stop {
        let id = {
            let mut inner = self.inner.borrow_mut();
            inner.next_listener_id += 1;
            let id = inner.next_listener_id;
            inner.screen_listeners.push((id, listener));
            id
        };
        let runtime = Rc::downgrade(self);
        Stop::new(move || {
            if let Some(runtime) = runtime.upgrade() {
                runtime
                    .inner
                    .borrow_mut()
                    .screen_listeners
                    .retain(|(other, _)| *other != id);
            }
        })
    }

    pub(crate) fn on_timeline(self: &Rc<Self>, listener: Callback<TimelinePatch>) -> Stop {
        let (id, start) = {
            let mut inner = self.inner.borrow_mut();
            inner.next_listener_id += 1;
            let id = inner.next_listener_id;
            inner.timeline_listeners.push((id, listener));
            inner.timeline.release += 1;
            let state = inner.timeline.state;
            (id, matches!(state, SyncState::Idle | SyncState::Failed))
        };
        if start {
            self.start_sync();
        }
        let runtime = Rc::downgrade(self);
        Stop::new(move || {
            let Some(runtime) = runtime.upgrade() else {
                return;
            };
            let release = {
                let mut inner = runtime.inner.borrow_mut();
                inner.timeline_listeners.retain(|(other, _)| *other != id);
                inner.timeline_listeners.is_empty().then(|| {
                    inner.timeline.release += 1;
                    inner.timeline.release
                })
            };
            if let Some(release) = release {
                runtime.schedule_release(release);
            }
        })
    }

    pub(crate) fn composer(self: &Rc<Self>) -> Result<Instance<ComposerModel>, CoreError> {
        if self.is_read_only() {
            return Err(CoreError::read_only(
                "Read-only agent session does not expose a composer.",
            ));
        }
        let mut inner = self.inner.borrow_mut();
        if let Some(composer) = &inner.composer
            && !composer.is_disposed()
        {
            return Ok(composer.clone());
        }
        let runtime = ComposerRuntime::for_agent(Rc::clone(&self.host), self);
        let instance = Instance::new(ComposerModel::from_runtime(runtime));
        inner.composer = Some(instance.clone());
        Ok(instance)
    }

    pub(crate) async fn stop(&self, keep_queue: Option<bool>) -> Result<(), CoreError> {
        if !self.may("agent.cancel.request") {
            return Err(CoreError::read_only(
                "Cannot stop a read-only agent session.",
            ));
        }
        let keep = keep_queue.unwrap_or(false);
        if !keep {
            self.inner.borrow_mut().local_queue.clear();
        }
        let answer = self
            .host
            .request(
                "agent.cancel.request",
                json!({ "agentId": self.agent_id, "keepQueue": keep }),
                None,
            )
            .await?;
        match text(&answer, "error") {
            Some(error) => Err(CoreError::new("cancel_failed", error, false)),
            None => Ok(()),
        }
    }

    pub(crate) async fn rewind(
        &self,
        message_id: String,
        mode: RewindMode,
    ) -> Result<String, CoreError> {
        if !self.may("agent.rewind.request") {
            return Err(CoreError::read_only(
                "Cannot rewind a read-only agent session.",
            ));
        }
        let mode = match mode {
            RewindMode::Conversation => "conversation",
            RewindMode::Files => "files",
            RewindMode::Both => "both",
        };
        // Read first: the host replaces the history as part of the rewind.
        let sent = self.inner.borrow().timeline.message_text(&message_id);
        let answer = self
            .host
            .request(
                "agent.rewind.request",
                json!({ "agentId": self.agent_id, "messageId": message_id, "mode": mode }),
                None,
            )
            .await?;
        if answer.get("ok").and_then(Value::as_bool) != Some(true) {
            let error = text(&answer, "error").unwrap_or("The host did not rewind.");
            return Err(CoreError::new("rewind_failed", error, false));
        }
        Ok(sent.unwrap_or_default())
    }

    /// Takes `agent.stream`.
    pub(crate) fn on_stream_event(self: &Rc<Self>, params: &Value) {
        let Some(event) = params.get("event") else {
            return;
        };
        match text(event, "type") {
            Some("timeline") => {
                let mut entry = event.clone();
                for key in ["seq", "epoch", "timestamp"] {
                    if let Some(value) = params.get(key) {
                        entry[key] = value.clone();
                    }
                }
                self.on_timeline_event(&entry);
            }
            Some(kind @ ("turn_started" | "turn_completed" | "turn_failed" | "turn_canceled")) => {
                let at_ms = text(params, "timestamp").and_then(parse_rfc3339_ms);
                self.on_turn_event(kind, event, at_ms);
            }
            Some("queue_updated") => {
                if let Some(queue) = event.get("queue") {
                    self.set_queue(queue);
                    self.schedule_screen_flush();
                }
            }
            Some("permission_requested") => self.on_permission_request(event),
            Some("permission_resolved") => {
                if let Some(request_id) = text(event, "requestId") {
                    self.on_permission_resolved(request_id);
                }
            }
            Some("commands_changed") => {
                let composer = self.inner.borrow().composer.clone();
                if let Some(composer) = composer
                    && !composer.is_disposed()
                {
                    composer.with(ComposerModel::forget_commands);
                }
            }
            _ => {}
        }
    }

    pub(crate) fn on_host_disconnected(self: &Rc<Self>) {
        self.abandon_answers();
        self.suspend_timeline();
    }

    pub(crate) fn on_host_reconnected(self: &Rc<Self>) {
        self.resume_timeline();
        self.refresh_subagent();
    }

    pub(crate) fn on_preferences_changed(self: &Rc<Self>) {
        self.schedule_timeline_flush();
    }

    fn schedule_screen_flush(self: &Rc<Self>) {
        {
            let mut inner = self.inner.borrow_mut();
            inner.screen_dirty = true;
            if std::mem::replace(&mut inner.screen_flush_scheduled, true) {
                return;
            }
        }
        let runtime = Rc::downgrade(self);
        time::spawn_local(async move {
            time::sleep(SCREEN_BATCH).await;
            if let Some(runtime) = runtime.upgrade() {
                runtime.flush_screen_now();
            }
        });
    }

    pub(crate) fn flush_screen_now(&self) {
        let listeners = {
            let mut inner = self.inner.borrow_mut();
            inner.screen_flush_scheduled = false;
            if !std::mem::take(&mut inner.screen_dirty) {
                return;
            }
            inner.screen_listeners.clone()
        };
        let screen = self.screen();
        for (_, listener) in listeners {
            listener.post(screen.clone());
        }
    }
}

/// One agent: its timeline, permissions, queue and composer.
#[class]
pub struct AgentSession {
    runtime: Rc<AgentRuntime>,
}

impl AgentSession {
    /// Creates an [`AgentSession`] backed by `runtime`.
    pub(crate) fn from_runtime(runtime: Rc<AgentRuntime>) -> Self {
        Self { runtime }
    }
}

#[class]
impl AgentSession {
    /// The agent.
    #[getter]
    pub fn agent_id(&self) -> String {
        self.runtime.agent_id().to_owned()
    }

    /// The agent, its permissions and its queue now.
    pub fn screen(&self) -> AgentScreen {
        self.runtime.screen()
    }

    /// Hears their changes, at most one per frame.
    pub fn on_screen(&mut self, #[args(screen)] listener: Callback<AgentScreen>) -> Stop {
        self.runtime.on_screen(listener)
    }

    /// The rows now.
    pub fn timeline(&self) -> TimelineSnapshot {
        self.runtime.timeline()
    }

    /// Opens the timeline and hears its patches, at most one per frame. The first listener
    /// subscribes at the host, the last to stop releases (after 60 seconds, for a quick return).
    pub fn on_timeline(&mut self, #[args(patch)] listener: Callback<TimelinePatch>) -> Stop {
        self.runtime.on_timeline(listener)
    }

    /// Asks for older rows; nothing while it already does or there are none.
    pub fn load_older(&mut self) {
        self.runtime.load_older();
    }

    /// Loads the newest rows again after `reveal`.
    pub async fn load_latest(this: Instance<AgentSession>) -> Result<(), JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.load_latest().await.map_err(CoreError::into_js_error)
    }

    /// Loads the rows around a sequence; resolves with the row's id.
    pub async fn reveal(this: Instance<AgentSession>, seq: f64) -> Result<String, JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.reveal(seq).await.map_err(CoreError::into_js_error)
    }

    /// Loads the projected window centered on a prompt sequence; resolves with the row's id.
    pub async fn reveal_prompt(
        this: Instance<AgentSession>,
        epoch: String,
        seq: f64,
    ) -> Result<String, JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.reveal_prompt(epoch, seq)
            .await
            .map_err(CoreError::into_js_error)
    }

    /// Searches the whole history at the host.
    pub async fn search(
        this: Instance<AgentSession>,
        query: String,
        cursor: Option<String>,
    ) -> Result<TimelineHits, JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.search(query, cursor)
            .await
            .map_err(CoreError::into_js_error)
    }

    /// Opens or closes a `thought`, a `tool_group` or a call (`callId`).
    pub fn set_expanded(&mut self, id: String, expanded: bool) {
        self.runtime.set_expanded(&id, expanded);
    }

    /// Opens or closes all of them.
    pub fn set_all_expanded(&mut self, expanded: bool) {
        self.runtime.set_all_expanded(expanded);
    }

    /// The composer of this agent; the same object at every call.
    pub fn composer(&mut self) -> Result<Instance<ComposerModel>, JsError> {
        self.runtime.composer().map_err(CoreError::into_js_error)
    }

    /// Stops the running turn; `keepQueue` leaves what waits.
    pub async fn stop(
        this: Instance<AgentSession>,
        keep_queue: Option<bool>,
    ) -> Result<(), JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.stop(keep_queue).await.map_err(CoreError::into_js_error)
    }

    /// Takes the session back to before a message.
    /// Resolves with the message's text, for the composer.
    pub async fn rewind(
        this: Instance<AgentSession>,
        message_id: String,
        mode: RewindMode,
    ) -> Result<String, JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.rewind(message_id, mode)
            .await
            .map_err(CoreError::into_js_error)
    }

    /// Answers a `tool`, `plan`, `mode` or `other` permission with one of its actions.
    pub async fn answer_permission(
        this: Instance<AgentSession>,
        request_id: String,
        action_id: String,
        message: Option<String>,
    ) -> Result<(), JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.answer_permission(request_id, action_id, message)
            .await
            .map_err(CoreError::into_js_error)
    }

    /// Asks the host what became of an `uncertain` answer.
    pub async fn check_permission(
        this: Instance<AgentSession>,
        request_id: String,
    ) -> Result<(), JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.check_permission(request_id)
            .await
            .map_err(CoreError::into_js_error)
    }

    /// The steps of a `question` permission; null when its questions cannot be read
    /// (then show its actions as for `tool`).
    pub fn question(&mut self, request_id: String) -> Option<Instance<QuestionFlow>> {
        self.runtime.question(&request_id)
    }

    /// Answers a `question` permission in one step, for a form that keeps its own state.
    /// Rejects with `core_invalid_input` when a required answer is missing.
    pub async fn answer_question(
        this: Instance<Self>,
        request_id: String,
        answers: Vec<QuestionAnswer>,
    ) -> Result<(), JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.answer_question(request_id, answers)
            .await
            .map_err(CoreError::into_js_error)
    }

    /// Declines a `question` permission: an empty answer when everything may stay empty, else a denial.
    pub async fn dismiss_question(this: Instance<Self>, request_id: String) -> Result<(), JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.dismiss_question(request_id)
            .await
            .map_err(CoreError::into_js_error)
    }

    /// Opens a queued message for editing in place.
    pub fn begin_queue_edit(&mut self, message_id: String) {
        self.runtime.begin_queue_edit(&message_id);
    }

    /// The text typed while editing.
    pub fn set_queue_edit(&mut self, message_id: String, text: String) {
        self.runtime.set_queue_edit(&message_id, &text);
    }

    /// Saves the edit at the host, or drops it.
    pub async fn end_queue_edit(
        this: Instance<AgentSession>,
        message_id: String,
        save: bool,
    ) -> Result<(), JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.end_queue_edit(message_id, save)
            .await
            .map_err(CoreError::into_js_error)
    }

    /// Takes a message out of the queue; resolves with it, for the composer.
    pub async fn withdraw_queued(
        this: Instance<AgentSession>,
        message_id: String,
    ) -> Result<WithdrawnMessage, JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.withdraw_queued(message_id)
            .await
            .map_err(CoreError::into_js_error)
    }

    /// Sends a queued message into the running turn; all, in order, without an id.
    pub async fn steer_queued(
        this: Instance<AgentSession>,
        message_id: Option<String>,
    ) -> Result<(), JsError> {
        let rt = this.with(|s| s.runtime.clone());
        rt.steer_queued(message_id)
            .await
            .map_err(CoreError::into_js_error)
    }
}

#[cfg(test)]
pub(crate) mod tests;
