use std::sync::Arc;

use nsh_core::{
    JsonValue,
    element::{JsHost, JsIn, JsOwned, JsValue, PropError, TsTypes},
    prelude::*,
};

use crate::CoreError;

/// Where a row is: `tail` is settled history, `head` still streams.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum TimelineLane {
    /// Settled history.
    Tail,
    /// Still streams.
    Head,
}

/// The state of a tool call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum ToolStatus {
    /// It runs.
    Running,
    /// It succeeded.
    Completed,
    /// It failed; `error` says why.
    Failed,
    /// It was stopped.
    Canceled,
}

/// How far a message sent from here is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum DeliveryState {
    /// Shown before the host answered.
    Sending,
    /// The host has it.
    Delivered,
    /// The connection went before an answer: not resent, the user decides.
    Uncertain,
}

/// A tool call.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ToolCallView {
    /// What `setExpanded` takes.
    pub call_id: String,
    /// The tool.
    pub name: String,
    /// How far it is.
    pub status: ToolStatus,
    /// One line: the command, the file, the query.
    pub summary: String,
    /// `detail.type` names one of the protocol's 11 kinds (appendix A.6).
    #[prop(ts = "{ type: string; [field: string]: unknown }")]
    pub detail: JsonValue,
    /// Why it failed.
    #[prop(nullable)]
    pub error: Option<String>,
    /// Its details show.
    pub expanded: bool,
}

/// What a closed group of tool calls says.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ToolGroupSummary {
    /// Files it changed.
    pub edited_files: u32,
    /// Commands it ran.
    pub commands: u32,
    /// Files it read.
    pub read_files: u32,
    /// Searches it made.
    pub searches: u32,
    /// Calls of Ait's own tools.
    pub ait_calls: u32,
    /// Calls of any other tool.
    pub other: u32,
    /// Calls of any kind that failed.
    pub failed: u32,
}

/// How far a todo is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum TodoStatus {
    /// Not begun.
    Pending,
    /// Being done.
    #[prop(rename = "in_progress")]
    InProgress,
    /// Done.
    Completed,
}

/// How far a compaction is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum CompactionStatus {
    /// The context is being shortened.
    Loading,
    /// The context is shorter.
    Completed,
    /// The context stays as it was.
    Failed,
}

/// How a turn ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum TurnOutcome {
    /// The agent finished.
    Completed,
    /// An error ended it.
    Failed,
    /// The user or another agent stopped it.
    Canceled,
}

/// What `rewind` takes back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum RewindMode {
    /// The conversation; files stay.
    Conversation,
    /// The files; the conversation stays.
    Files,
    /// The conversation and the files.
    Both,
}

/// An entry of a todo list.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TodoItemView {
    /// What to do.
    pub text: String,
    /// How far it is.
    pub status: TodoStatus,
    /// How to say it while it is being done.
    #[prop(nullable)]
    pub active_form: Option<String>,
    /// The heading it belongs under.
    #[prop(nullable)]
    pub group: Option<String>,
}

/// One spoken turn in a user message's voice handoff transcript.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct VoiceTranscriptEntry {
    /// Who spoke (`"user"`, `"assistant"`, or `"unknown"`).
    pub role: String,
    /// The spoken text.
    pub text: String,
}

/// Where a picture of a message is. Shared: a `data:` preview is megabytes, and every flush copies
/// and compares the rows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageSource(Arc<str>);

impl ImageSource {
    /// The URL, `data:` URI or host path.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<&str> for ImageSource {
    fn from(source: &str) -> Self {
        Self(source.into())
    }
}

impl From<String> for ImageSource {
    fn from(source: String) -> Self {
        Self(source.into())
    }
}

impl JsValue for ImageSource {
    fn ts_type(types: &mut TsTypes) -> String {
        String::ts_type(types)
    }

    fn from_js(value: JsIn<'_>) -> Result<Self, PropError> {
        String::from_js(value).map(Self::from)
    }

    fn to_js<'a>(&self, host: &'a dyn JsHost) -> Result<JsOwned<'a>, PropError> {
        Ok(JsOwned::new(host, host.new_string(&self.0)?))
    }
}

/// What a row shows.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(tag = "kind")]
pub enum TimelineBody {
    /// A message to the agent.
    #[prop(rename = "user_message")]
    UserMessage {
        /// Its text.
        text: String,
        /// What `rewind` takes.
        #[prop(nullable)]
        message_id: Option<String>,
        /// How far it is.
        delivery: DeliveryState,
        /// How many images it carries.
        image_count: u32,
        /// Provider image URLs, `data:` URIs, or host paths resolved through the connected daemon.
        image_sources: Vec<ImageSource>,
        /// Spoken turns captured in a voice handoff, if any.
        voice_transcript: Vec<VoiceTranscriptEntry>,
        /// Verified sender of this message, when reported by the host.
        #[prop(
            nullable,
            ts = "{ kind: \"owner\" } | { kind: \"agent\"; shortId: string } | { kind: \"guest\"; userId: string; shareId: string; ownerId?: string; displayName?: string; groupId?: string; groupName?: string; deviceId?: string; deviceName?: string } | null"
        )]
        author: Option<JsonValue>,
        /// `schedule`, `bot_wake`, `agent_notice`, ... when no person wrote it.
        #[prop(nullable)]
        origin: Option<String>,
        /// Modes `rewind` takes for it.
        rewind_modes: Vec<RewindMode>,
        /// The host's item: `author`, `imageSources`, `voiceTranscript`.
        wire: JsonValue,
    },
    /// A message of the agent.
    #[prop(rename = "assistant_message")]
    AssistantMessage {
        /// Its Markdown.
        text: String,
        /// More text may come.
        streaming: bool,
    },
    /// The agent's reasoning.
    Thought {
        /// Its Markdown.
        text: String,
        /// More text may come.
        streaming: bool,
        /// Its text shows.
        expanded: bool,
        /// How long it took, once it ended.
        #[prop(nullable)]
        duration_ms: Option<f64>,
    },
    /// One tool call.
    #[prop(rename = "tool_call")]
    ToolCall {
        /// The call.
        call: ToolCallView,
    },
    /// Tool calls in a row.
    #[prop(rename = "tool_group")]
    ToolGroup {
        /// What the closed group says.
        summary: ToolGroupSummary,
        /// More calls may join.
        open: bool,
        /// Its calls show.
        expanded: bool,
        /// Empty while it is collapsed.
        calls: Vec<ToolCallView>,
    },
    /// The agent's list of what to do.
    #[prop(rename = "todo_list")]
    TodoList {
        /// The entries, in order.
        items: Vec<TodoItemView>,
    },
    /// A notice of the provider.
    Notification {
        /// How serious it is, as the host says it.
        level: String,
        /// Its text.
        message: String,
        /// The host's own data about it.
        #[prop(nullable)]
        metadata: Option<JsonValue>,
    },
    /// An error that ended a turn.
    Error {
        /// Its text.
        message: String,
    },
    /// The agent's context was shortened.
    Compaction {
        /// How far it is.
        status: CompactionStatus,
        /// What triggered it (`"auto"` or `"manual"`), when reported.
        #[prop(nullable)]
        trigger: Option<String>,
        /// Tokens in the context before.
        #[prop(nullable)]
        pre_tokens: Option<f64>,
    },
    /// An entry of a conversation in voice.
    Voice {
        /// The host's item.
        wire: JsonValue,
    },
    /// An entry a plugin of the host made.
    Plugin {
        /// The host's item.
        wire: JsonValue,
    },
    /// The end of a turn: its time and outcome.
    #[prop(rename = "turn_footer")]
    TurnFooter {
        /// The turn runs.
        running: bool,
        /// When it began, in epoch milliseconds.
        #[prop(nullable)]
        started_at_ms: Option<f64>,
        /// When it ended, in epoch milliseconds.
        #[prop(nullable)]
        ended_at_ms: Option<f64>,
        /// Null while it runs.
        #[prop(nullable)]
        outcome: Option<TurnOutcome>,
    },
}

/// A row of the timeline.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TimelineRow {
    /// Stable for the row's life, across optimistic to acknowledged.
    pub id: String,
    /// Where it is.
    pub lane: TimelineLane,
    /// The turn it belongs to.
    #[prop(nullable)]
    pub turn_id: Option<String>,
    /// The host's sequence; null while only this device knows it.
    #[prop(nullable)]
    pub seq: Option<f64>,
    /// When it was made, in epoch milliseconds.
    pub at_ms: f64,
    /// What it shows.
    pub body: TimelineBody,
}

/// What the timeline waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PropEnum)]
pub enum TimelinePhase {
    /// No history yet.
    Loading,
    /// The rows are what the host has.
    Ready,
    /// Rows show; the core asks for what it missed.
    CatchingUp,
    /// The history cannot be read; `error` says why.
    Failed,
}

/// The timeline whole.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TimelineSnapshot {
    /// What the next patch builds on.
    pub revision: f64,
    /// The host's timeline epoch; null before any page or event names one.
    #[prop(nullable)]
    pub epoch: Option<String>,
    /// What it waits for.
    pub phase: TimelinePhase,
    /// The rows, oldest first.
    pub rows: Vec<TimelineRow>,
    /// The host has rows before the first.
    pub has_older: bool,
    /// They are being loaded.
    pub loading_older: bool,
    /// The newest rows are not loaded (after `reveal`).
    pub has_newer: bool,
    /// Why it failed.
    #[prop(nullable)]
    pub error: Option<CoreError>,
}

/// One change of the rows. Ops apply in order.
#[derive(Debug, Clone, PartialEq, JsObject)]
#[prop(tag = "op")]
#[expect(
    clippy::large_enum_variant,
    reason = "nsh_core JsObject derive does not support boxing TimelineRow in Update"
)]
pub enum TimelineOp {
    /// Takes `remove` rows out at `index`, puts `rows` there.
    Splice {
        /// Where, counted before the change.
        index: u32,
        /// How many rows go.
        remove: u32,
        /// The rows that come.
        rows: Vec<TimelineRow>,
    },
    /// Replaces the row at `index` (same `id`).
    Update {
        /// Where it is.
        index: u32,
        /// The row as it is now.
        row: TimelineRow,
    },
    /// Adds text at the end of an `assistant_message` or `thought`.
    Append {
        /// Where the row is.
        index: u32,
        /// The row's id, to check.
        id: String,
        /// The text to add.
        text: String,
    },
}

/// A frame's changes: apply when `baseRevision` is the revision you have, else read `timeline()`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TimelinePatch {
    /// The revision it changes.
    pub base_revision: f64,
    /// The revision after it.
    pub revision: f64,
    /// The host's timeline epoch; null before any page or event names one.
    #[prop(nullable)]
    pub epoch: Option<String>,
    /// The changes, in order.
    pub ops: Vec<TimelineOp>,
    /// What the timeline waits for now.
    pub phase: TimelinePhase,
    /// The host has rows before the first.
    pub has_older: bool,
    /// They are being loaded.
    pub loading_older: bool,
    /// The newest rows are not loaded.
    pub has_newer: bool,
    /// Why it failed.
    #[prop(nullable)]
    pub error: Option<CoreError>,
}

/// A place a search found.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TimelineHit {
    /// What `reveal` takes.
    pub seq: f64,
    /// Who wrote it, as the host says it.
    pub role: String,
    /// How often the text is there.
    pub count: u32,
}

/// A page of places.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct TimelineHits {
    /// The places of this page.
    pub hits: Vec<TimelineHit>,
    /// What `search` takes for the next page; null on the last.
    #[prop(nullable)]
    pub next_cursor: Option<String>,
}
