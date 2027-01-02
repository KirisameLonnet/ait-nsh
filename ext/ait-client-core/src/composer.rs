use std::cell::RefCell;
use std::rc::{Rc, Weak};
use std::time::Duration;

use ait_wire::id::new_id;
use nsh_core::{JsonValue, prelude::*};
use serde_json::{Value, json};

use crate::agent::AgentRuntime;
use crate::host::HostRuntime;
use crate::time::{self, now_ms};
use crate::timeline::TimelineBody;
use crate::{AgentStatus, AgentView, CoreError, SendBehavior, TransferProgress, UploadInput};

mod complete;

use complete::{
    BtwRoute, ClientCommand, CommandOwnership, Commands, ParsedCommands, Trigger, client_command,
    command_ownership, command_suggestions, detect_trigger, file_suggestions, parse_btw,
    parse_commands, parse_files, route_btw, utf16_len, utf16_to_byte_offset,
};

const FILE_DEBOUNCE: Duration = Duration::from_millis(180);
const COMMANDS_STALE_MS: f64 = 60_000.0;
const FILE_LIMIT: u32 = 50;
const HISTORY_LIMIT: usize = 50;

/// Where a draft works.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct DraftConfig {
    /// The directory it works in.
    pub cwd: String,
    /// The provider whose commands `/` offers.
    pub provider: String,
    /// The model, when one was chosen.
    #[prop(nullable)]
    pub model: Option<String>,
    /// The mode, when one was chosen.
    #[prop(nullable)]
    pub mode_id: Option<String>,
}

/// What the text field tells. Offsets are UTF-16 units, as `Input`'s `onSelectionChange`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ComposerInput {
    /// The whole text of the field.
    pub text: String,
    /// Where the selection starts.
    pub selection_start: u32,
    /// Where it ends; the same as the start for a caret.
    pub selection_end: u32,
    /// An input method is composing.
    pub composing: bool,
}

/// The keys the composer decides about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ComposerKeyName {
    /// Sends, breaks the line or takes a suggestion.
    Enter,
    /// Takes a suggestion.
    Tab,
    /// Closes the commands a leading `/` opened.
    Escape,
    /// Moves up in the suggestions or back in the history.
    ArrowUp,
    /// Moves down in the suggestions or forward in the history.
    ArrowDown,
}

/// A key press.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ComposerKey {
    /// The key.
    pub key: ComposerKeyName,
    /// Shift is held.
    pub shift: bool,
    /// Command on Apple, Control elsewhere.
    pub primary: bool,
}

/// Text to put in the field in place of a range.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TextEdit {
    /// The start of the range to replace, in UTF-16 units.
    pub start: u32,
    /// Its end, in UTF-16 units.
    pub end: u32,
    /// What takes its place.
    pub text: String,
    /// The caret after it.
    pub caret: u32,
}

/// What a key does. `none`: leave it to the field.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(tag = "type")]
pub enum ComposerAction {
    /// Not the composer's key.
    None,
    /// The core used it; stop the field from acting.
    Handled,
    /// Change the field's text.
    Edit {
        /// The change.
        edit: TextEdit,
    },
    /// Call `submit(behavior)`.
    Submit {
        /// How to send.
        behavior: SendBehavior,
    },
    /// Call `steerQueued()`.
    SteerQueued,
    /// A command of the app (`exit`, `clear`, `btw`): the shell runs it.
    ClientCommand {
        /// The command, without its slash.
        name: String,
        /// What was typed after it.
        arguments: String,
    },
    /// The command catalog must be fetched before deciding whether to run `/btw` or submit;
    /// keep the input intact and call `resolveCommand(behavior)`.
    ResolveCommand {
        /// Fallback send behavior if the command turns out to be native.
        behavior: SendBehavior,
    },
}

/// One suggestion.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(tag = "kind")]
pub enum Suggestion {
    /// A file of the workspace.
    File {
        /// Stable while the list is open.
        id: String,
        /// Its path from the working directory.
        path: String,
    },
    /// A directory of the workspace.
    Directory {
        /// Stable while the list is open.
        id: String,
        /// Its path from the working directory.
        path: String,
    },
    /// A slash command.
    Command {
        /// Stable while the list is open.
        id: String,
        /// The command, without its slash.
        name: String,
        /// What it does.
        #[prop(nullable)]
        description: Option<String>,
        /// What to type after it.
        #[prop(nullable)]
        argument_hint: Option<String>,
        /// Where it comes from.
        source: CommandSource,
    },
}

/// The open list of suggestions.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct SuggestionList {
    /// What opened it.
    pub trigger: SuggestionTrigger,
    /// What was typed after the trigger.
    pub query: String,
    /// In the order to draw, top to bottom.
    pub items: Vec<Suggestion>,
    /// The highlighted one.
    pub index: u32,
    /// More items may come.
    pub loading: bool,
    /// Why the host gave none.
    #[prop(nullable)]
    pub error: Option<CoreError>,
}

/// What an attachment is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AttachmentKind {
    /// A picture.
    Image,
    /// A file of this device, uploaded to the host.
    File,
    /// A file the workspace already has.
    #[prop(rename = "workspace_file")]
    WorkspaceFile,
    /// An issue or a pull request.
    Forge,
    /// A part of an earlier message.
    Quote,
    /// Comments on a diff.
    Review,
    /// An element picked in a browser tab.
    #[prop(rename = "browser_element")]
    BrowserElement,
}

/// How far an attachment is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum AttachmentState {
    /// On its way to the host.
    Uploading,
    /// Can be sent.
    Ready,
    /// Was not taken; `error` says why.
    Failed,
}

/// What opened the suggestions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum SuggestionTrigger {
    /// Files and directories.
    #[prop(rename = "@")]
    At,
    /// Commands.
    #[prop(rename = "/")]
    Slash,
}

/// Where a command comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum CommandSource {
    /// The agent's provider.
    Host,
    /// A skill of the workspace or the user.
    Skill,
    /// This app.
    Client,
}

/// Where the host put a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum Placement {
    /// It started a turn.
    Started,
    /// It went into the running turn.
    Steering,
    /// It waits in the queue.
    Queued,
}

/// An attachment.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct AttachmentView {
    /// What `detach` takes.
    pub id: String,
    /// What it is.
    pub kind: AttachmentKind,
    /// The text of its chip.
    pub label: String,
    /// How far it is.
    pub state: AttachmentState,
    /// Why it failed.
    #[prop(nullable)]
    pub error: Option<CoreError>,
    /// How much of an uploading file the host has, from 0 to 1.
    #[prop(nullable)]
    pub progress: Option<f64>,
}

/// An attachment to add.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(tag = "kind")]
pub enum AttachmentInput {
    /// A picture, sent with the message.
    Image {
        /// Its file name.
        name: String,
        /// Its media type.
        mime: String,
        /// Its content.
        bytes: Vec<u8>,
    },
    /// A file, uploaded before the message goes.
    File {
        /// Its file name.
        name: String,
        /// Its media type.
        mime: String,
        /// Its content.
        bytes: Vec<u8>,
    },
    /// Any attachment of the protocol, as it goes on the wire.
    Wire {
        /// What it is.
        attachment_kind: AttachmentKind,
        /// The text of its chip.
        label: String,
        /// The attachment itself.
        attachment: JsonValue,
    },
}

/// The composer.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ComposerView {
    /// The draft the core holds; set the field from it only when `textRevision` changed.
    pub text: String,
    /// Grows when the core, not the user, changed the text.
    pub text_revision: u32,
    /// The open suggestions; null when closed.
    #[prop(nullable)]
    pub suggestions: Option<SuggestionList>,
    /// The attachments, in the order they were added.
    pub attachments: Vec<AttachmentView>,
    /// There is something to send and nothing in its way.
    pub can_submit: bool,
    /// The history is being walked: the arrows stay the composer's wherever the caret is.
    pub recalling: bool,
    /// What the send button does now; null when it stops the turn.
    #[prop(nullable)]
    pub primary: Option<SendBehavior>,
    /// A message is on its way to the host.
    pub sending: bool,
    /// Why the last message was not sent.
    #[prop(nullable)]
    pub error: Option<CoreError>,
}

/// What became of a message.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct SendReceipt {
    /// The message, as the timeline and the queue name it.
    pub message_id: String,
    /// Where the host put it.
    pub placement: Placement,
}

#[derive(Debug, Clone)]
pub(crate) struct AttachmentRecord {
    view: AttachmentView,
    /// An `images` entry for an inline image, else an `attachments` entry.
    wire: Value,
    inline_image: bool,
    /// The file, kept while it may have to be uploaded again.
    source: Option<UploadInput>,
}

/// What one message carries to the host.
pub(crate) struct Outgoing {
    pub(crate) text: String,
    /// `[{data, mimeType}]`.
    pub(crate) images: Vec<Value>,
    /// The protocol's `AgentAttachment`s.
    pub(crate) attachments: Vec<Value>,
    /// What it was made of, to give back to the composer.
    pub(crate) records: Vec<AttachmentRecord>,
}

impl Outgoing {
    fn new(text: String, records: &[AttachmentRecord]) -> Self {
        let wire = |inline: bool| {
            records
                .iter()
                .filter(|record| record.inline_image == inline)
                .map(|record| record.wire.clone())
                .collect()
        };
        Self {
            text,
            images: wire(true),
            attachments: wire(false),
            records: records.to_vec(),
        }
    }

    pub(crate) fn views(&self) -> Vec<AttachmentView> {
        views(&self.records)
    }

    pub(crate) fn count(&self, kind: AttachmentKind) -> u32 {
        let count = self
            .records
            .iter()
            .filter(|record| record.view.kind == kind)
            .count();
        u32::try_from(count).unwrap_or(u32::MAX)
    }
}

pub(crate) fn views(records: &[AttachmentRecord]) -> Vec<AttachmentView> {
    records.iter().map(|record| record.view.clone()).collect()
}

/// Puts text a send or the queue gave back ahead of what was typed since.
fn give_back(inner: &mut ComposerInner, text: String, mut records: Vec<AttachmentRecord>) {
    let joined = if inner.text.trim().is_empty() {
        text
    } else if text.is_empty() {
        std::mem::take(&mut inner.text)
    } else {
        format!("{text}\n\n{}", inner.text)
    };
    replace_text(inner, joined);
    records.append(&mut inner.attachments);
    inner.attachments = records;
}

/// The conversation's prompts, with the sent ones it does not show (queued, commands) placed
/// where they were sent.
fn recallable(conversation: Vec<String>, sent: &[String]) -> Vec<String> {
    let mut merged: Vec<String> = conversation
        .into_iter()
        .map(|prompt| prompt.trim().to_owned())
        .filter(|prompt| !prompt.is_empty())
        .collect();
    // Newest first: each sent prompt found in the conversation bounds where older ones may go.
    let mut boundary = merged.len();
    for prompt in sent.iter().rev() {
        match merged[..boundary].iter().rposition(|kept| kept == prompt) {
            Some(found) => boundary = found,
            None => merged.insert(boundary, prompt.clone()),
        }
    }
    merged.dedup();
    let excess = merged.len().saturating_sub(HISTORY_LIMIT);
    merged.split_off(excess)
}

fn remember(history: &mut Vec<String>, prompt: &str) {
    let prompt = prompt.trim();
    if prompt.is_empty() || history.last().is_some_and(|last| last == prompt) {
        return;
    }
    history.push(prompt.to_owned());
    if history.len() > HISTORY_LIMIT {
        history.remove(0);
    }
}

/// Where a composer sends and completes.
#[derive(Clone)]
enum Target {
    /// Weakly: the agent keeps its composer.
    Agent(Weak<AgentRuntime>),
    Draft {
        id: String,
        config: DraftConfig,
    },
}

/// What the composer of an agent knows about it.
#[derive(Default)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "independent facts about the agent"
)]
struct Context {
    draft: bool,
    running: bool,
    pending_permissions: bool,
    can_steer: bool,
    queued: bool,
    supports_ownership: bool,
}

#[derive(Default)]
struct ComposerInner {
    text: String,
    text_revision: u32,
    selection_start: u32,
    selection_end: u32,
    composing: bool,
    suggestions: Option<SuggestionList>,
    active: Option<Trigger>,
    dismissed: Option<(SuggestionTrigger, u32)>,
    commands: Commands,
    files: Vec<Suggestion>,
    attachments: Vec<AttachmentRecord>,
    /// What this composer sent, oldest first.
    history: Vec<String>,
    /// The prompts being walked, fixed when the walk starts.
    recalled: Vec<String>,
    history_cursor: Option<usize>,
    saved_draft: String,
    sending: bool,
    resolving: bool,
    error: Option<CoreError>,
    /// Raised to drop the answers of older completions.
    lookup: u64,
    next_listener_id: u64,
    listeners: Vec<(u64, Callback<ComposerView>)>,
}

#[derive(Clone)]
pub(crate) struct ComposerRuntime {
    host: Rc<HostRuntime>,
    target: Target,
    inner: Rc<RefCell<ComposerInner>>,
}

impl ComposerRuntime {
    pub(crate) fn for_agent(host: Rc<HostRuntime>, agent: &Rc<AgentRuntime>) -> Self {
        Self::new(host, Target::Agent(Rc::downgrade(agent)))
    }

    pub(crate) fn for_draft(host: Rc<HostRuntime>, id: String, config: DraftConfig) -> Self {
        Self::new(host, Target::Draft { id, config })
    }

    fn new(host: Rc<HostRuntime>, target: Target) -> Self {
        Self {
            host,
            target,
            inner: Rc::default(),
        }
    }

    fn agent(&self) -> Option<Rc<AgentRuntime>> {
        match &self.target {
            Target::Agent(agent) => agent.upgrade(),
            Target::Draft { .. } => None,
        }
    }

    fn context(&self) -> Context {
        let supports_ownership = self
            .host
            .implements_method("agent.commands.list.v2.request");
        let Some(agent) = self.agent() else {
            return Context {
                draft: true,
                can_steer: true,
                supports_ownership,
                ..Context::default()
            };
        };
        let screen = agent.screen();
        let view = screen.agent.as_ref();
        Context {
            draft: false,
            running: view.is_some_and(|view| view.status == AgentStatus::Running),
            pending_permissions: !screen.permissions.is_empty()
                || view.is_some_and(|view| view.pending_permissions > 0),
            can_steer: view
                .and_then(|view| view.wire.get("capabilities"))
                .and_then(|capabilities| capabilities.get("supportsSteer"))
                .and_then(Value::as_bool)
                != Some(false),
            queued: !screen.queue.items.is_empty(),
            supports_ownership,
        }
    }

    /// What Enter does with a running turn, by the preference and what the agent can.
    fn enter_behavior(&self, context: &Context) -> SendBehavior {
        let preferred = self.host.preferences().send_behavior;
        if preferred == SendBehavior::Queue && context.pending_permissions {
            SendBehavior::Interrupt
        } else if preferred == SendBehavior::Steer && !context.can_steer {
            SendBehavior::Queue
        } else {
            preferred
        }
    }

    #[must_use]
    pub(crate) fn view(&self) -> ComposerView {
        let context = self.context();
        let inner = self.inner.borrow();
        self.build_view(&inner, &context)
    }

    fn build_view(&self, inner: &ComposerInner, context: &Context) -> ComposerView {
        let has_content = !inner.text.trim().is_empty() || !inner.attachments.is_empty();
        let all_ready = inner
            .attachments
            .iter()
            .all(|record| record.view.state == AttachmentState::Ready);
        let primary = if context.running {
            has_content.then(|| self.enter_behavior(context))
        } else {
            Some(self.host.preferences().send_behavior)
        };
        ComposerView {
            text: inner.text.clone(),
            text_revision: inner.text_revision,
            suggestions: inner.suggestions.clone(),
            attachments: views(&inner.attachments),
            recalling: inner.history_cursor.is_some(),
            can_submit: has_content && all_ready && !inner.sending,
            primary,
            sending: inner.sending,
            error: inner.error.clone(),
        }
    }

    fn notify(&self) {
        let listeners = self.inner.borrow().listeners.clone();
        if listeners.is_empty() {
            return;
        }
        let view = self.view();
        for (_, listener) in listeners {
            listener.post(view.clone());
        }
    }

    pub(crate) fn on_change(&self, listener: Callback<ComposerView>) -> Stop {
        let id = {
            let mut inner = self.inner.borrow_mut();
            inner.next_listener_id += 1;
            let id = inner.next_listener_id;
            inner.listeners.push((id, listener));
            id
        };
        let inner = Rc::downgrade(&self.inner);
        Stop::new(move || {
            if let Some(inner) = inner.upgrade() {
                inner
                    .borrow_mut()
                    .listeners
                    .retain(|(other, _)| *other != id);
            }
        })
    }

    pub(crate) fn input(&self, input: ComposerInput) {
        let context = self.context();
        let fetch = {
            let mut inner = self.inner.borrow_mut();
            let inner = &mut *inner;
            if inner.text != input.text {
                inner.history_cursor = None;
                inner.error = None;
            }
            inner.text = input.text;
            inner.selection_start = input.selection_start;
            inner.selection_end = input.selection_end;
            inner.composing = input.composing;
            if inner.composing {
                None
            } else {
                complete_at_caret(inner, &context)
            }
        };
        self.notify();
        if let Some((trigger, lookup)) = fetch {
            match trigger.kind {
                SuggestionTrigger::Slash => self.fetch_commands(lookup),
                SuggestionTrigger::At => self.fetch_files(trigger.query, lookup),
            }
        }
    }

    /// The working directory and, for the command list, its parameters.
    fn lookup_context(&self) -> Option<(String, Value)> {
        match &self.target {
            Target::Agent(agent) => {
                let agent = agent.upgrade()?;
                let cwd = agent
                    .screen()
                    .agent
                    .map(|view| view.cwd)
                    .unwrap_or_default();
                Some((cwd, json!({ "agentId": agent.agent_id() })))
            }
            Target::Draft { id, config } => {
                let mut draft = json!({ "provider": config.provider, "cwd": config.cwd });
                if let Some(mode) = &config.mode_id {
                    draft["modeId"] = json!(mode);
                }
                if let Some(model) = &config.model {
                    draft["model"] = json!(model);
                }
                Some((
                    config.cwd.clone(),
                    json!({ "agentId": id, "draftConfig": draft }),
                ))
            }
        }
    }

    /// The command list request of this composer, for the testkit's probe.
    #[cfg(feature = "testkit")]
    pub(crate) async fn probe_commands(&self) -> Result<Value, CoreError> {
        let (_, params) = self.lookup_context().ok_or_else(CoreError::not_started)?;
        self.host
            .request("agent.commands.list.v2.request", params, None)
            .await
    }

    async fn request_commands(&self) -> Result<ParsedCommands, CoreError> {
        let (_, params) = self.lookup_context().ok_or_else(CoreError::not_started)?;
        let v2 = "agent.commands.list.v2.request";
        let method = if self.host.implements_method(v2) {
            v2
        } else {
            "agent.commands.list.request"
        };
        self.host
            .request(method, params, None)
            .await
            .and_then(|answer| match answer.get("error").and_then(Value::as_str) {
                Some(error) => Err(CoreError::new("commands_unavailable", error, true)),
                None => Ok(parse_commands(&answer)),
            })
    }

    fn fetch_commands(&self, lookup: u64) {
        if self.lookup_context().is_none() {
            return;
        }
        let runtime = self.clone();
        time::spawn_local(async move {
            let answer = runtime.request_commands().await;
            runtime.take_completion(
                lookup,
                SuggestionTrigger::Slash,
                answer.map(Completion::Commands),
            );
        });
    }

    fn fetch_files(&self, query: String, lookup: u64) {
        let Some((cwd, _)) = self.lookup_context() else {
            return;
        };
        let runtime = self.clone();
        time::spawn_local(async move {
            time::sleep(FILE_DEBOUNCE).await;
            if runtime.inner.borrow().lookup != lookup {
                return;
            }
            let mut params = json!({
                "query": query,
                "limit": FILE_LIMIT,
                "includeFiles": true,
                "includeDirectories": true,
            });
            if !cwd.is_empty() {
                params["cwd"] = json!(cwd);
            }
            let answer = runtime
                .host
                .request("directory.suggestions.request", params, None)
                .await
                .and_then(|answer| match answer.get("error").and_then(Value::as_str) {
                    Some(error) => Err(CoreError::new("suggestions_unavailable", error, true)),
                    None => Ok(parse_files(&answer)),
                });
            runtime.take_completion(lookup, SuggestionTrigger::At, answer.map(Completion::Files));
        });
    }

    fn take_completion(
        &self,
        lookup: u64,
        kind: SuggestionTrigger,
        answer: Result<Completion, CoreError>,
    ) {
        let context = self.context();
        {
            let mut inner = self.inner.borrow_mut();
            let inner = &mut *inner;
            let error = match answer {
                Ok(Completion::Commands(parsed)) => {
                    inner.commands = Commands {
                        entries: parsed.entries,
                        fetched_at_ms: Some(now_ms()),
                        ownership_applicable: parsed.ownership_applicable,
                        ownership_complete: parsed.ownership_complete,
                    };
                    None
                }
                Ok(Completion::Files(files)) => {
                    if inner.lookup != lookup {
                        return;
                    }
                    inner.files = files;
                    None
                }
                Err(error) => Some(error),
            };
            if inner.lookup != lookup {
                return;
            }
            let Some(trigger) = inner.active.clone().filter(|trigger| trigger.kind == kind) else {
                return;
            };
            if inner.suggestions.is_some() {
                let mut list = suggestion_list(inner, &trigger, &context, false);
                list.error = error;
                inner.suggestions = Some(list);
            }
        }
        self.notify();
    }

    /// The provider's commands changed: the next `/` asks again.
    pub(crate) fn forget_commands(&self) {
        self.inner.borrow_mut().commands = Commands::default();
    }

    pub(crate) fn key(&self, key: ComposerKey) -> ComposerAction {
        if self.inner.borrow().composing {
            return ComposerAction::None;
        }
        if self.inner.borrow().suggestions.is_some()
            && let Some(action) = self.suggestion_key(&key)
        {
            return action;
        }
        match key.key {
            ComposerKeyName::Escape | ComposerKeyName::Tab => ComposerAction::None,
            ComposerKeyName::ArrowUp => self.navigate_history(true),
            ComposerKeyName::ArrowDown => self.navigate_history(false),
            ComposerKeyName::Enter if key.shift => ComposerAction::None,
            ComposerKeyName::Enter => self.enter(key.primary),
        }
    }

    /// A key while the list shows; `None` leaves it to the text.
    fn suggestion_key(&self, key: &ComposerKey) -> Option<ComposerAction> {
        let (index, count, kind, start) = {
            let inner = self.inner.borrow();
            let list = inner.suggestions.as_ref()?;
            let start = inner.active.as_ref().map_or(0, |trigger| trigger.start);
            let count = u32::try_from(list.items.len()).unwrap_or(u32::MAX);
            (list.index, count, list.trigger, start)
        };
        match key.key {
            ComposerKeyName::Escape if kind == SuggestionTrigger::Slash && start == 0 => {
                self.dismiss_suggestions();
                Some(ComposerAction::Handled)
            }
            ComposerKeyName::ArrowUp if count > 0 => {
                self.highlight((index + count - 1) % count);
                Some(ComposerAction::Handled)
            }
            ComposerKeyName::ArrowDown if count > 0 => {
                self.highlight((index + 1) % count);
                Some(ComposerAction::Handled)
            }
            ComposerKeyName::Tab if count > 0 => Some(self.accept(index)),
            ComposerKeyName::Enter if count > 0 && !key.shift => Some(self.accept(index)),
            _ => None,
        }
    }

    fn resolve_behavior(
        &self,
        primary: bool,
        context: &Context,
        view: &ComposerView,
    ) -> SendBehavior {
        if primary && context.running {
            if self.host.preferences().send_behavior == SendBehavior::Queue {
                SendBehavior::Steer
            } else {
                SendBehavior::Queue
            }
        } else {
            view.primary.unwrap_or(SendBehavior::Steer)
        }
    }

    fn decide_btw(
        &self,
        btw: ClientCommand,
        behavior: SendBehavior,
        route: BtwRoute,
        unavailable: bool,
        can_submit: bool,
    ) -> ComposerAction {
        match route {
            BtwRoute::Side => {
                self.set_text(String::new());
                ComposerAction::ClientCommand {
                    name: btw.name,
                    arguments: btw.arguments,
                }
            }
            BtwRoute::Native => {
                if can_submit {
                    ComposerAction::Submit { behavior }
                } else {
                    ComposerAction::Handled
                }
            }
            BtwRoute::Uncertain => {
                let message = if unavailable {
                    "Cannot verify command ownership; try again."
                } else {
                    "Command ownership is ambiguous; no action was taken."
                };
                self.inner.borrow_mut().error = Some(CoreError::new(
                    "command_ownership_ambiguous",
                    message,
                    false,
                ));
                self.notify();
                ComposerAction::Handled
            }
        }
    }

    fn enter(&self, primary: bool) -> ComposerAction {
        let context = self.context();
        let view = self.view();
        let behavior = self.resolve_behavior(primary, &context, &view);

        if !context.draft {
            enum Pending {
                FetchBtw,
                ReadyBtw(ClientCommand, BtwRoute),
                Shortcut(ClientCommand),
                None,
            }
            let pending = {
                let inner = self.inner.borrow();
                let text = inner.text.trim();
                if let Some(btw) = parse_btw(text) {
                    let ownership = command_ownership(context.supports_ownership, &inner.commands);
                    if matches!(ownership, CommandOwnership::Unavailable) {
                        Pending::FetchBtw
                    } else {
                        Pending::ReadyBtw(btw, route_btw(ownership))
                    }
                } else if inner.attachments.is_empty() {
                    client_command(text, &inner.commands.entries)
                        .map_or(Pending::None, Pending::Shortcut)
                } else {
                    Pending::None
                }
            };
            match pending {
                Pending::FetchBtw => {
                    return ComposerAction::ResolveCommand { behavior };
                }
                Pending::ReadyBtw(btw, route) => {
                    return self.decide_btw(btw, behavior, route, false, view.can_submit);
                }
                Pending::Shortcut(ClientCommand { name, arguments }) => {
                    self.set_text(String::new());
                    return ComposerAction::ClientCommand { name, arguments };
                }
                Pending::None => {}
            }
        }
        if primary && context.queued && self.inner.borrow().text.trim().is_empty() {
            return ComposerAction::SteerQueued;
        }
        if !view.can_submit {
            return ComposerAction::Handled;
        }
        ComposerAction::Submit { behavior }
    }

    /// Fetches the command catalog when missing and decides how a pending `/btw` input routes,
    /// without clearing or losing the user's text while waiting.
    pub(crate) async fn resolve_command(
        &self,
        behavior_override: Option<SendBehavior>,
    ) -> ComposerAction {
        let context = self.context();
        let (text, text_revision, attachments_len, btw) = {
            let mut inner = self.inner.borrow_mut();
            if inner.resolving {
                return ComposerAction::Handled;
            }
            let Some(btw) = parse_btw(inner.text.trim()) else {
                return ComposerAction::None;
            };
            inner.resolving = true;
            (
                inner.text.clone(),
                inner.text_revision,
                inner.attachments.len(),
                btw,
            )
        };
        let fetched = self.request_commands().await;
        let stale = {
            let mut inner = self.inner.borrow_mut();
            inner.resolving = false;
            if let Ok(parsed) = fetched {
                inner.commands = Commands {
                    entries: parsed.entries,
                    fetched_at_ms: Some(now_ms()),
                    ownership_applicable: parsed.ownership_applicable,
                    ownership_complete: parsed.ownership_complete,
                };
            } else if let Err(error) = fetched {
                let unchanged = inner.text == text
                    && inner.text_revision == text_revision
                    && inner.attachments.len() == attachments_len;
                if unchanged {
                    inner.error = Some(CoreError::new(
                        "commands_unavailable",
                        if error.message == "Command catalog is unavailable" {
                            error.message
                        } else {
                            "Cannot verify command ownership; try again.".to_owned()
                        },
                        true,
                    ));
                    drop(inner);
                    self.notify();
                    return ComposerAction::Handled;
                }
                return ComposerAction::None;
            }
            inner.text != text
                || inner.text_revision != text_revision
                || inner.attachments.len() != attachments_len
        };
        if stale {
            return ComposerAction::None;
        }
        let view = self.view();
        let behavior = behavior_override
            .or(view.primary)
            .unwrap_or(SendBehavior::Steer);
        let (route, unavailable) = {
            let inner = self.inner.borrow();
            let ownership = command_ownership(context.supports_ownership, &inner.commands);
            (
                route_btw(ownership),
                matches!(ownership, CommandOwnership::Unavailable),
            )
        };
        self.decide_btw(btw, behavior, route, unavailable, view.can_submit)
    }

    /// The prompts of the conversation this composer belongs to, oldest first.
    fn conversation_prompts(&self) -> Vec<String> {
        self.agent().map_or_else(Vec::new, |agent| {
            agent
                .timeline()
                .rows
                .into_iter()
                .filter_map(|row| match row.body {
                    TimelineBody::UserMessage {
                        text, origin: None, ..
                    } => Some(text),
                    _ => None,
                })
                .collect()
        })
    }

    /// Up starts a walk only from an empty field or with the caret at its start; once walking,
    /// both arrows go wherever the caret is.
    fn navigate_history(&self, up: bool) -> ComposerAction {
        let walking = self.inner.borrow().history_cursor.is_some();
        let conversation = if up && !walking {
            self.conversation_prompts()
        } else {
            Vec::new()
        };
        let mut inner = self.inner.borrow_mut();
        let inner = &mut *inner;
        let length = utf16_len(&inner.text);
        let replacement = match inner.history_cursor {
            None => {
                if !up || (length > 0 && (inner.selection_start != 0 || inner.selection_end != 0)) {
                    return ComposerAction::None;
                }
                let recalled = recallable(conversation, &inner.history);
                let Some(last) = recalled.len().checked_sub(1) else {
                    return ComposerAction::None;
                };
                inner.recalled = recalled;
                inner.saved_draft.clone_from(&inner.text);
                inner.history_cursor = Some(last);
                inner.recalled[last].clone()
            }
            Some(at) if up => {
                let next = at.saturating_sub(1);
                inner.history_cursor = Some(next);
                inner.recalled[next].clone()
            }
            Some(at) => {
                inner.history_cursor = (at + 1 < inner.recalled.len()).then_some(at + 1);
                inner.history_cursor.map_or_else(
                    || inner.saved_draft.clone(),
                    |next| inner.recalled[next].clone(),
                )
            }
        };
        let caret = utf16_len(&replacement);
        inner.text.clone_from(&replacement);
        inner.selection_start = caret;
        inner.selection_end = caret;
        ComposerAction::Edit {
            edit: TextEdit {
                start: 0,
                end: length,
                text: replacement,
                caret,
            },
        }
    }

    pub(crate) fn highlight(&self, index: u32) {
        let changed = self
            .inner
            .borrow_mut()
            .suggestions
            .as_mut()
            .is_some_and(|list| {
                let changes = (index as usize) < list.items.len() && list.index != index;
                if changes {
                    list.index = index;
                }
                changes
            });
        if changed {
            self.notify();
        }
    }

    pub(crate) fn accept(&self, index: u32) -> ComposerAction {
        let action = {
            let mut inner = self.inner.borrow_mut();
            let Some(item) = inner
                .suggestions
                .as_ref()
                .and_then(|list| list.items.get(index as usize).cloned())
            else {
                return ComposerAction::None;
            };
            let Some(trigger) = inner.active.take() else {
                return ComposerAction::None;
            };
            inner.suggestions = None;
            accept_item(&mut inner, &trigger, item)
        };
        self.notify();
        action
    }

    pub(crate) fn dismiss_suggestions(&self) {
        let changed = {
            let mut inner = self.inner.borrow_mut();
            inner.dismissed = inner
                .active
                .as_ref()
                .map(|trigger| (trigger.kind, trigger.start));
            inner.lookup += 1;
            inner.suggestions.take().is_some()
        };
        if changed {
            self.notify();
        }
    }

    pub(crate) fn attach(&self, attachment: AttachmentInput) -> String {
        let id = new_id();
        let mut upload = None;
        let (kind, label, state, wire, inline_image) = match attachment {
            AttachmentInput::Image { name, mime, bytes } => (
                AttachmentKind::Image,
                name,
                AttachmentState::Ready,
                json!({ "data": time::base64_encode(&bytes), "mimeType": mime }),
                true,
            ),
            AttachmentInput::File { name, mime, bytes } => {
                upload = Some(UploadInput {
                    name: name.clone(),
                    mime,
                    bytes,
                });
                (
                    AttachmentKind::File,
                    name,
                    AttachmentState::Uploading,
                    Value::Null,
                    false,
                )
            }
            AttachmentInput::Wire {
                attachment_kind,
                label,
                attachment,
            } => (
                attachment_kind,
                label,
                AttachmentState::Ready,
                attachment,
                // A saved picture goes back where pictures go.
                attachment_kind == AttachmentKind::Image,
            ),
        };
        self.inner.borrow_mut().attachments.push(AttachmentRecord {
            view: AttachmentView {
                id: id.clone(),
                kind,
                label,
                state,
                error: None,
                progress: upload.is_some().then_some(0.0),
            },
            wire,
            inline_image,
            source: upload.clone(),
        });
        self.notify();
        if let Some(upload) = upload {
            self.upload(id.clone(), upload);
        }
        id
    }

    fn upload(&self, id: String, file: UploadInput) {
        let runtime = self.clone();
        time::spawn_local(async move {
            let progress = {
                let runtime = runtime.clone();
                let id = id.clone();
                Rc::new(move |progress: TransferProgress| {
                    let done = if progress.total > 0.0 {
                        progress.done / progress.total
                    } else {
                        0.0
                    };
                    runtime.edit_attachment(&id, |record| record.view.progress = Some(done));
                }) as Rc<dyn Fn(TransferProgress)>
            };
            let uploaded = runtime
                .host
                .upload(file, Some(progress))
                .await
                .and_then(|answer| {
                    answer
                        .get("file")
                        .filter(|file| !file.is_null())
                        .cloned()
                        .ok_or_else(|| {
                            let error = answer
                                .get("error")
                                .and_then(Value::as_str)
                                .unwrap_or("The host did not keep the file.");
                            CoreError::new("upload_failed", error, true)
                        })
                });
            runtime.edit_attachment(&id, |record| {
                record.view.progress = None;
                match &uploaded {
                    Ok(file) => {
                        record.view.state = AttachmentState::Ready;
                        record.wire = file.clone();
                        record.source = None;
                    }
                    Err(error) => {
                        record.view.state = AttachmentState::Failed;
                        record.view.error = Some(error.clone());
                    }
                }
            });
        });
    }

    fn edit_attachment(&self, id: &str, edit: impl FnOnce(&mut AttachmentRecord)) {
        let found = self
            .inner
            .borrow_mut()
            .attachments
            .iter_mut()
            .find(|record| record.view.id == id)
            .map(edit)
            .is_some();
        if found {
            self.notify();
        }
    }

    /// Uploads a failed file again.
    pub(crate) fn retry_attachment(&self, id: &str) {
        let mut upload = None;
        self.edit_attachment(id, |record| {
            if record.view.state == AttachmentState::Failed {
                upload.clone_from(&record.source);
                if upload.is_some() {
                    record.view.state = AttachmentState::Uploading;
                    record.view.error = None;
                    record.view.progress = Some(0.0);
                }
            }
        });
        if let Some(upload) = upload {
            self.upload(id.to_owned(), upload);
        }
    }

    /// What can be attached again later: everything the host could take now.
    pub(crate) fn saved_attachments(&self) -> Vec<AttachmentInput> {
        self.inner
            .borrow()
            .attachments
            .iter()
            .filter(|record| record.view.state == AttachmentState::Ready)
            .map(|record| AttachmentInput::Wire {
                attachment_kind: record.view.kind,
                label: record.view.label.clone(),
                attachment: record.wire.clone(),
            })
            .collect()
    }

    /// Takes back what left the queue before it was sent.
    pub(crate) fn give_back(&self, text: String, records: Vec<AttachmentRecord>) {
        give_back(&mut self.inner.borrow_mut(), text, records);
        self.notify();
    }

    pub(crate) fn detach(&self, id: &str) {
        let removed = {
            let mut inner = self.inner.borrow_mut();
            let before = inner.attachments.len();
            inner.attachments.retain(|record| record.view.id != id);
            inner.attachments.len() != before
        };
        if removed {
            self.notify();
        }
    }

    pub(crate) fn set_text(&self, text: String) {
        replace_text(&mut self.inner.borrow_mut(), text);
        self.notify();
    }

    /// Takes the draft out of the field: it is on its way.
    fn begin_send(&self) -> (String, Vec<AttachmentRecord>) {
        let mut inner = self.inner.borrow_mut();
        let text = std::mem::take(&mut inner.text);
        let records = std::mem::take(&mut inner.attachments);
        replace_text(&mut inner, String::new());
        inner.sending = true;
        inner.error = None;
        remember(&mut inner.history, &text);
        drop(inner);
        self.notify();
        (text, records)
    }

    /// A message the host did not confirm stays in the field, whether it surely did not arrive
    /// or nothing is known; it is never sent again by itself.
    fn end_send(&self, failure: Option<&CoreError>, text: String, records: Vec<AttachmentRecord>) {
        {
            let mut inner = self.inner.borrow_mut();
            inner.sending = false;
            if let Some(error) = failure {
                inner.error = Some(error.clone());
                give_back(&mut inner, text, records);
            }
        }
        self.notify();
    }

    pub(crate) async fn submit(
        &self,
        behavior_override: Option<SendBehavior>,
    ) -> Result<SendReceipt, CoreError> {
        let agent = self.agent().ok_or_else(|| {
            CoreError::invalid_input("Draft composer has no agent; call create instead.")
        })?;
        if agent.is_read_only() {
            return Err(CoreError::read_only(
                "Cannot send messages to a read-only agent session.",
            ));
        }
        let view = self.view();
        if !view.can_submit {
            return Err(CoreError::invalid_input(
                "Composer has nothing ready to submit.",
            ));
        }
        let behavior = behavior_override
            .or(view.primary)
            .unwrap_or(SendBehavior::Steer);
        let (text, records) = self.begin_send();
        let result = agent
            .send_message(Outgoing::new(text.clone(), &records), behavior)
            .await;
        self.end_send(result.as_ref().err(), text, records);
        result
    }

    /// Creates the agent of a draft, with the draft as its first message. `params` are those of
    /// `HostSession.createAgent`; the message and its key are added.
    pub(crate) async fn create(&self, mut params: Value) -> Result<AgentView, CoreError> {
        if self.agent().is_some() || !matches!(self.target, Target::Draft { .. }) {
            return Err(CoreError::invalid_input("Only a draft creates an agent."));
        }
        if !self.view().can_submit {
            return Err(CoreError::invalid_input(
                "Composer has nothing ready to submit.",
            ));
        }
        if !params.is_object() {
            return Err(CoreError::invalid_input("`params` must be an object."));
        }
        let (text, records) = self.begin_send();
        let outgoing = Outgoing::new(text.trim().to_owned(), &records);
        let message_id = new_id();
        params["idempotencyKey"] = json!(message_id);
        params["clientMessageId"] = json!(message_id);
        if !outgoing.text.is_empty() {
            params["initialPrompt"] = json!(outgoing.text);
        }
        if !outgoing.images.is_empty() {
            params["images"] = Value::Array(outgoing.images);
        }
        if !outgoing.attachments.is_empty() {
            params["attachments"] = Value::Array(outgoing.attachments);
        }
        let result = self.host.create_agent(params).await;
        self.end_send(result.as_ref().err(), text, records);
        result
    }

    /// The draft's configuration changed: completion asks with the new one.
    pub(crate) fn configure(&mut self, config: DraftConfig) {
        if let Target::Draft {
            config: current, ..
        } = &mut self.target
            && *current != config
        {
            *current = config;
            self.inner.borrow_mut().commands = Commands::default();
        }
    }
}

enum Completion {
    Commands(ParsedCommands),
    Files(Vec<Suggestion>),
}

fn replace_text(inner: &mut ComposerInner, text: String) {
    let caret = utf16_len(&text);
    inner.text = text;
    inner.text_revision += 1;
    inner.selection_start = caret;
    inner.selection_end = caret;
    inner.suggestions = None;
    inner.active = None;
    inner.dismissed = None;
    inner.history_cursor = None;
}

/// The list of a trigger from what is known; the newest entry is last and selected.
fn suggestion_list(
    inner: &ComposerInner,
    trigger: &Trigger,
    context: &Context,
    loading: bool,
) -> SuggestionList {
    let mut items = match trigger.kind {
        SuggestionTrigger::Slash => command_suggestions(
            trigger,
            &inner.commands.entries,
            !context.draft && inner.attachments.is_empty(),
            command_ownership(context.supports_ownership, &inner.commands),
        ),
        SuggestionTrigger::At => file_suggestions(&inner.files),
    };
    items.reverse();
    SuggestionList {
        trigger: trigger.kind,
        query: trigger.query.clone(),
        index: u32::try_from(items.len().saturating_sub(1)).unwrap_or(u32::MAX),
        items,
        loading,
        error: None,
    }
}

/// Shows what completes the text at the caret; returns what has to be asked for.
fn complete_at_caret(inner: &mut ComposerInner, context: &Context) -> Option<(Trigger, u64)> {
    let Some(trigger) = detect_trigger(&inner.text, inner.selection_end) else {
        inner.active = None;
        inner.dismissed = None;
        inner.suggestions = None;
        inner.lookup += 1;
        return None;
    };
    let previous = inner.active.replace(trigger.clone());
    if inner.dismissed == Some((trigger.kind, trigger.start)) {
        inner.suggestions = None;
        return None;
    }
    let same = previous.is_some_and(|previous| previous == trigger);
    let fetch = !same
        && match trigger.kind {
            SuggestionTrigger::Slash => inner
                .commands
                .fetched_at_ms
                .is_none_or(|at| now_ms() - at > COMMANDS_STALE_MS),
            SuggestionTrigger::At => true,
        };
    if fetch {
        inner.lookup += 1;
    }
    let loading = fetch || same && inner.suggestions.as_ref().is_some_and(|list| list.loading);
    inner.suggestions = Some(suggestion_list(inner, &trigger, context, loading));
    fetch.then_some((trigger, inner.lookup))
}

fn accept_item(inner: &mut ComposerInner, trigger: &Trigger, item: Suggestion) -> ComposerAction {
    let replacement = match item {
        Suggestion::File { path, .. } | Suggestion::Directory { path, .. } => {
            format!("\"{}\"", path.replace('"', "\\\""))
        }
        Suggestion::Command {
            name,
            argument_hint,
            source,
            ..
        } => {
            if source == CommandSource::Client && argument_hint.is_none() {
                replace_text(inner, String::new());
                return ComposerAction::ClientCommand {
                    name,
                    arguments: String::new(),
                };
            }
            if trigger.end == utf16_len(&inner.text) {
                format!("/{name} ")
            } else {
                format!("/{name}")
            }
        }
    };
    let start = utf16_to_byte_offset(&inner.text, trigger.start);
    let end = utf16_to_byte_offset(&inner.text, trigger.end);
    inner.text.replace_range(start..end, &replacement);
    let caret = trigger.start + utf16_len(&replacement);
    inner.selection_start = caret;
    inner.selection_end = caret;
    ComposerAction::Edit {
        edit: TextEdit {
            start: trigger.start,
            end: trigger.end,
            text: replacement,
            caret,
        },
    }
}

/// The state of a composer: draft, suggestions, history, attachments, sending.
#[class]
pub struct ComposerModel {
    runtime: ComposerRuntime,
}

impl ComposerModel {
    /// Creates a [`ComposerModel`] backed by `runtime`.
    pub(crate) fn from_runtime(runtime: ComposerRuntime) -> Self {
        Self { runtime }
    }

    pub(crate) fn forget_commands(&self) {
        self.runtime.forget_commands();
    }

    pub(crate) fn configure(&mut self, config: DraftConfig) {
        self.runtime.configure(config);
    }

    pub(crate) fn give_back(&self, text: String, records: Vec<AttachmentRecord>) {
        self.runtime.give_back(text, records);
    }
}

#[class]
impl ComposerModel {
    /// The composer now.
    pub fn view(&self) -> ComposerView {
        self.runtime.view()
    }

    /// Hears its changes.
    pub fn on_change(&mut self, #[args(view)] listener: Callback<ComposerView>) -> Stop {
        self.runtime.on_change(listener)
    }

    /// Takes the field's text and selection after each edit, move or composition change.
    pub fn input(&mut self, input: ComposerInput) {
        self.runtime.input(input);
    }

    /// Decides about a key, before the field acts on it.
    pub fn key(&mut self, key: ComposerKey) -> ComposerAction {
        self.runtime.key(key)
    }

    /// Highlights a suggestion (the pointer is over it).
    pub fn highlight(&mut self, index: u32) {
        self.runtime.highlight(index);
    }

    /// Takes a suggestion (a press): the edit to make, or the command to run.
    pub fn accept(&mut self, index: u32) -> ComposerAction {
        self.runtime.accept(index)
    }

    /// Closes the suggestions until the trigger goes.
    pub fn dismiss_suggestions(&mut self) {
        self.runtime.dismiss_suggestions();
    }

    /// Adds an attachment; files upload at once.
    pub fn attach(&mut self, attachment: AttachmentInput) -> String {
        self.runtime.attach(attachment)
    }

    /// Takes an attachment out.
    pub fn detach(&mut self, id: String) {
        self.runtime.detach(&id);
    }

    /// The ready attachments as `attach` takes them again, to keep with the draft.
    pub fn saved_attachments(&self) -> Vec<AttachmentInput> {
        self.runtime.saved_attachments()
    }

    /// Uploads a failed file again.
    pub fn retry_attachment(&mut self, id: String) {
        self.runtime.retry_attachment(&id);
    }

    /// Puts text in the draft: a withdrawn or rewound message, a dictation.
    pub fn set_text(&mut self, text: String) {
        self.runtime.set_text(text);
    }

    /// Creates the agent of a draft with the draft as its first message; the same request is
    /// never made twice. `params` are those of `createAgent` without the message.
    pub async fn create(
        this: Instance<ComposerModel>,
        params: JsonValue,
    ) -> Result<AgentView, JsError> {
        let rt = this.with(|c| c.runtime.clone());
        rt.create(params).await.map_err(CoreError::into_js_error)
    }

    /// Sends the draft. Clears it at once; what the host did not confirm comes back.
    pub async fn submit(
        this: Instance<ComposerModel>,
        behavior: Option<SendBehavior>,
    ) -> Result<SendReceipt, JsError> {
        let rt = this.with(|c| c.runtime.clone());
        rt.submit(behavior).await.map_err(CoreError::into_js_error)
    }

    /// Fetches the command catalog if missing and resolves a pending `/btw` action.
    pub async fn resolve_command(
        this: Instance<ComposerModel>,
        behavior: Option<SendBehavior>,
    ) -> Result<ComposerAction, JsError> {
        let rt = this.with(|c| c.runtime.clone());
        Ok(rt.resolve_command(behavior).await)
    }
}

#[cfg(test)]
mod tests;
