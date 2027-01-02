//! Decoding of the protocol's timeline items, and the rows they project to.

use std::collections::{HashMap, HashSet};

use serde_json::{Value, json};

use crate::time::parse_rfc3339_ms;
use crate::{
    CompactionStatus, CorePreferences, DeliveryState, ImageSource, RewindMode, TimelineBody,
    TimelineLane, TimelineOp, TimelineRow, TodoItemView, TodoStatus, ToolCallView, ToolDetailLevel,
    ToolGroupSummary, ToolStatus, TurnOutcome, VoiceTranscriptEntry,
};

pub(super) fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

pub(super) fn number(value: &Value, key: &str) -> Option<u64> {
    value.get(key).and_then(Value::as_u64)
}

/// One logical entry of the history, before grouping.
#[derive(Debug, Clone)]
pub(super) struct Item {
    pub(super) id: String,
    pub(super) turn_id: Option<String>,
    pub(super) start: u64,
    pub(super) end: u64,
    pub(super) at_ms: f64,
    /// Never a tool group.
    pub(super) body: TimelineBody,
    /// The provider's message id, or the plugin's or compaction's own id.
    pub(super) key: Option<String>,
    /// The id a client gave the message it sent.
    pub(super) client_message_id: Option<String>,
}

/// A message sent from here that the history does not have yet.
#[derive(Debug, Clone)]
pub(super) struct Optimistic {
    pub(super) message_id: String,
    pub(super) text: String,
    pub(super) image_count: u32,
    pub(super) image_sources: Vec<ImageSource>,
    pub(super) at_ms: f64,
    pub(super) delivery: DeliveryState,
}

/// Converts inline `{ data, mimeType }` image entries into `data:` URIs for immediate preview.
pub(super) fn inline_image_data_uris(images: &[Value]) -> Vec<ImageSource> {
    images
        .iter()
        .filter_map(|image| {
            let data = text(image, "data")?.trim();
            if data.is_empty() {
                return None;
            }
            let raw_mime = text(image, "mimeType").unwrap_or("image/png").trim();
            let mime = if raw_mime.to_ascii_lowercase().starts_with("image/") {
                raw_mime
            } else {
                "image/png"
            };
            Some(format!("data:{mime};base64,{data}").into())
        })
        .collect()
}

impl Optimistic {
    pub(super) fn row_id(&self) -> String {
        format!("msg:{}", self.message_id)
    }
}

/// Where an item sits in the sequence, as its envelope says.
#[derive(Debug, Clone, Copy)]
pub(super) struct Span {
    pub(super) start: u64,
    pub(super) end: u64,
}

fn string_of(value: &Value) -> String {
    value
        .as_str()
        .map_or_else(|| value.to_string(), str::to_owned)
}

fn tool_summary(name: &str, detail: &Value) -> String {
    let key = match text(detail, "type") {
        Some("shell") => "command",
        Some("read" | "edit" | "write") => "filePath",
        Some("search") => "query",
        Some("fetch") => "url",
        Some("sub_agent") => "description",
        Some("plain_text") => "label",
        _ => return name.to_owned(),
    };
    text(detail, key)
        .and_then(|line| line.lines().next())
        .map_or_else(|| name.to_owned(), str::to_owned)
}

fn tool_body(item: &Value) -> Option<TimelineBody> {
    let call_id = text(item, "callId")?.to_owned();
    let name = text(item, "name").unwrap_or("tool").to_owned();
    let status = match text(item, "status") {
        Some("running") => ToolStatus::Running,
        Some("failed") => ToolStatus::Failed,
        Some("canceled") => ToolStatus::Canceled,
        _ => ToolStatus::Completed,
    };
    let detail = item
        .get("detail")
        .cloned()
        .unwrap_or_else(|| json!({ "type": "unknown", "input": null, "output": null }));
    Some(TimelineBody::ToolCall {
        call: ToolCallView {
            call_id,
            summary: tool_summary(&name, &detail),
            name,
            status,
            detail,
            error: item
                .get("error")
                .filter(|error| !error.is_null())
                .map(string_of),
            expanded: false,
        },
    })
}

fn todo_entry(task: &Value) -> Option<TodoItemView> {
    let status = match text(task, "status") {
        Some("in_progress") => TodoStatus::InProgress,
        Some("completed") => TodoStatus::Completed,
        None if task.get("completed").and_then(Value::as_bool) == Some(true) => {
            TodoStatus::Completed
        }
        _ => TodoStatus::Pending,
    };
    Some(TodoItemView {
        text: text(task, "text")?.to_owned(),
        status,
        active_form: text(task, "activeForm").map(str::to_owned),
        group: task
            .get("group")
            .and_then(|group| text(group, "title"))
            .map(str::to_owned),
    })
}

fn parse_image_sources(item: &Value) -> Vec<ImageSource> {
    item.get("imageSources")
        .and_then(Value::as_array)
        .map(|sources| {
            sources
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|source| !source.is_empty())
                .map(ImageSource::from)
                .collect()
        })
        .unwrap_or_default()
}

fn parse_voice_transcript(item: &Value) -> Vec<VoiceTranscriptEntry> {
    item.get("voiceTranscript")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(|entry| {
                    let text_value = text(entry, "text")?;
                    let role = match text(entry, "role") {
                        Some("user") => "user",
                        Some("assistant") => "assistant",
                        _ => "unknown",
                    };
                    Some(VoiceTranscriptEntry {
                        role: role.to_owned(),
                        text: text_value.to_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_message_author(item: &Value) -> Option<Value> {
    let author = item.get("author")?;
    match text(author, "kind")? {
        "owner" => Some(json!({ "kind": "owner" })),
        "agent" => Some(json!({
            "kind": "agent",
            "shortId": text(author, "shortId")?,
        })),
        "guest" => {
            let mut map = serde_json::Map::new();
            map.insert("kind".to_owned(), json!("guest"));
            map.insert("userId".to_owned(), json!(text(author, "userId")?));
            map.insert("shareId".to_owned(), json!(text(author, "shareId")?));
            for key in [
                "ownerId",
                "displayName",
                "groupId",
                "groupName",
                "deviceId",
                "deviceName",
            ] {
                if let Some(value) = text(author, key) {
                    map.insert(key.to_owned(), json!(value));
                }
            }
            Some(Value::Object(map))
        }
        _ => None,
    }
}

fn user_body(item: &Value, rewind_modes: &[RewindMode]) -> TimelineBody {
    let message_id = text(item, "messageId").map(str::to_owned);
    let image_sources = parse_image_sources(item);
    let voice_transcript = parse_voice_transcript(item);
    let author = parse_message_author(item);
    let image_count = u32::try_from(image_sources.len()).unwrap_or(u32::MAX);
    TimelineBody::UserMessage {
        text: text(item, "text").unwrap_or_default().to_owned(),
        rewind_modes: if message_id.is_some() {
            rewind_modes.to_vec()
        } else {
            Vec::new()
        },
        message_id,
        delivery: DeliveryState::Delivered,
        image_count,
        image_sources,
        voice_transcript,
        author,
        origin: item
            .get("origin")
            .and_then(|origin| text(origin, "kind"))
            .map(str::to_owned),
        wire: item.clone(),
    }
}

/// Reads a timeline item. A type this client does not know keeps its wire form as a plugin row,
/// so its sequence still counts.
pub(super) fn parse_item(
    item: &Value,
    span: Span,
    turn_id: Option<&str>,
    timestamp: Option<&str>,
    rewind_modes: &[RewindMode],
) -> Option<Item> {
    let kind = text(item, "type")?;
    let mut key = None;
    let mut client_message_id = None;
    let body = match kind {
        "user_message" => {
            key = text(item, "messageId").map(str::to_owned);
            client_message_id = text(item, "clientMessageId").map(str::to_owned);
            user_body(item, rewind_modes)
        }
        "assistant_message" => {
            key = text(item, "messageId").map(str::to_owned);
            TimelineBody::AssistantMessage {
                text: text(item, "text").unwrap_or_default().to_owned(),
                streaming: false,
            }
        }
        "reasoning" => TimelineBody::Thought {
            text: text(item, "text").unwrap_or_default().to_owned(),
            streaming: false,
            expanded: false,
            duration_ms: None,
        },
        "tool_call" => tool_body(item)?,
        "todo" => TimelineBody::TodoList {
            items: item
                .get("items")
                .and_then(Value::as_array)
                .map(|tasks| tasks.iter().filter_map(todo_entry).collect())
                .unwrap_or_default(),
        },
        "notification" => TimelineBody::Notification {
            level: text(item, "level").unwrap_or("info").to_owned(),
            message: text(item, "message").unwrap_or_default().to_owned(),
            metadata: item.get("metadata").filter(|meta| !meta.is_null()).cloned(),
        },
        "error" => TimelineBody::Error {
            message: text(item, "message").unwrap_or_default().to_owned(),
        },
        "compaction" => {
            key = text(item, "compactionId").map(str::to_owned);
            TimelineBody::Compaction {
                status: match text(item, "status") {
                    Some("loading") => CompactionStatus::Loading,
                    Some("failed") => CompactionStatus::Failed,
                    _ => CompactionStatus::Completed,
                },
                trigger: match text(item, "trigger") {
                    Some(trigger @ ("auto" | "manual")) => Some(trigger.to_owned()),
                    _ => None,
                },
                pre_tokens: item.get("preTokens").and_then(Value::as_f64),
            }
        }
        "voice" => {
            key = text(item, "id").map(str::to_owned);
            TimelineBody::Voice { wire: item.clone() }
        }
        _ => {
            key = text(item, "id").map(str::to_owned);
            TimelineBody::Plugin { wire: item.clone() }
        }
    };
    let id = match &body {
        TimelineBody::ToolCall { call } => format!("tool:{}", call.call_id),
        TimelineBody::UserMessage {
            message_id: Some(id),
            ..
        } => format!("msg:{id}"),
        _ => format!("seq:{}", span.start),
    };
    Some(Item {
        id,
        turn_id: turn_id.map(str::to_owned),
        start: span.start,
        end: span.end,
        at_ms: timestamp.and_then(parse_rfc3339_ms).unwrap_or(0.0),
        body,
        key,
        client_message_id,
    })
}

/// Reads an entry of `agent.timeline.get` (`seqStart`/`seqEnd`) or a sub-agent row (`seq`).
pub(super) fn parse_entry(entry: &Value, rewind_modes: &[RewindMode]) -> Option<Item> {
    let start = number(entry, "seqStart").or_else(|| number(entry, "seq"))?;
    let end = number(entry, "seqEnd")
        .or_else(|| number(entry, "seq"))
        .unwrap_or(start);
    parse_item(
        entry.get("item")?,
        Span { start, end },
        text(entry, "turnId"),
        text(entry, "timestamp"),
        rewind_modes,
    )
}

/// Whether `body` is the continuation kind of the same message as `item`.
fn same_stream(item: &Item, next: &Item) -> bool {
    matches!(
        (&item.body, &next.body),
        (
            TimelineBody::AssistantMessage { .. },
            TimelineBody::AssistantMessage { .. }
        ) | (TimelineBody::Thought { .. }, TimelineBody::Thought { .. })
    ) && item.key == next.key
}

fn same_identity(item: &Item, next: &Item) -> bool {
    match (&item.body, &next.body) {
        (TimelineBody::ToolCall { call: old }, TimelineBody::ToolCall { call: new }) => {
            old.call_id == new.call_id
        }
        (TimelineBody::UserMessage { .. }, TimelineBody::UserMessage { .. }) => {
            (item.key.is_some() && item.key == next.key)
                || (item.client_message_id.is_some()
                    && item.client_message_id == next.client_message_id)
        }
        (TimelineBody::Plugin { .. }, TimelineBody::Plugin { .. })
        | (TimelineBody::Compaction { .. }, TimelineBody::Compaction { .. }) => {
            item.key.is_some() && item.key == next.key
        }
        _ => false,
    }
}

/// Whether a finished compaction matches an in-progress one when one or both lack `compactionId`.
fn matches_open_compaction(old: &Item, next: &Item) -> bool {
    let (
        TimelineBody::Compaction {
            status: old_status, ..
        },
        TimelineBody::Compaction { status, .. },
    ) = (&old.body, &next.body)
    else {
        return false;
    };
    let same_turn = old.turn_id.is_none() || next.turn_id.is_none() || old.turn_id == next.turn_id;
    let missing_id = old.key.is_none() || next.key.is_none();
    missing_id
        && same_turn
        && *old_status == CompactionStatus::Loading
        && *status != CompactionStatus::Loading
}

fn preserve_compaction_fields(old: &TimelineBody, next: &mut TimelineBody) {
    let (
        TimelineBody::Compaction {
            trigger: old_trigger,
            pre_tokens: old_tokens,
            ..
        },
        TimelineBody::Compaction {
            trigger,
            pre_tokens,
            ..
        },
    ) = (old, next)
    else {
        return;
    };
    if trigger.is_none() {
        trigger.clone_from(old_trigger);
    }
    if pre_tokens.is_none() {
        *pre_tokens = *old_tokens;
    }
}

/// Takes the optimistic message an echo answers: by `clientMessageId`, then `messageId`, then,
/// for a live echo of a host that sends neither, the same text.
pub(super) fn take_echo(
    outbox: &mut Vec<Optimistic>,
    item: &Item,
    live: bool,
) -> Option<Optimistic> {
    let TimelineBody::UserMessage {
        text, image_count, ..
    } = &item.body
    else {
        return None;
    };
    let by_id = |id: &Option<String>| {
        id.as_ref()
            .and_then(|id| outbox.iter().position(|sent| sent.message_id == *id))
    };
    let position = by_id(&item.client_message_id)
        .or_else(|| by_id(&item.key))
        .or_else(|| {
            (live && item.key.is_none() && item.client_message_id.is_none())
                .then(|| {
                    outbox.iter().position(|sent| {
                        sent.text == *text && (!text.is_empty() || sent.image_count == *image_count)
                    })
                })
                .flatten()
        })?;
    Some(outbox.remove(position))
}

fn is_local_data_uri(source: &str) -> bool {
    source.starts_with("data:")
}

/// Preserves locally captured `data:` image previews when a canonical server echo arrives, so the
/// rendered thumbnails never flicker back to a loading state or re-fetch from the host.
fn preserve_user_images(old: &TimelineBody, next: &mut TimelineBody) {
    let (
        TimelineBody::UserMessage {
            image_sources: old_sources,
            ..
        },
        TimelineBody::UserMessage {
            image_sources: next_sources,
            image_count: next_count,
            ..
        },
    ) = (old, next)
    else {
        return;
    };
    let keep_old = !old_sources.is_empty()
        && (next_sources.is_empty()
            || old_sources
                .iter()
                .all(|source| is_local_data_uri(source.as_str())));
    if keep_old {
        next_sources.clone_from(old_sources);
        *next_count = u32::try_from(next_sources.len()).unwrap_or(u32::MAX);
    }
}

/// Puts one entry into the history: replaces what it restates, extends the message it continues,
/// else adds it. `open` says the last message still streams.
pub(super) fn apply_item(items: &mut Vec<Item>, mut next: Item, open: bool) {
    if let Some(old) = items.iter_mut().rev().find(|old| same_identity(old, &next)) {
        preserve_user_images(&old.body, &mut next.body);
        preserve_compaction_fields(&old.body, &mut next.body);
        next.id.clone_from(&old.id);
        next.start = old.start.min(next.start);
        next.end = old.end.max(next.end);
        *old = next;
        return;
    }
    if matches!(next.body, TimelineBody::Compaction { .. }) {
        // Fallback match only within the current response so an orphaned loading row from an
        // earlier turn is never rewritten across intervening messages.
        let since_turn = items
            .iter()
            .rposition(|item| matches!(item.body, TimelineBody::UserMessage { .. }))
            .map_or(0, |index| index + 1);
        if let Some(old) = items[since_turn..]
            .iter_mut()
            .rev()
            .find(|old| matches_open_compaction(old, &next))
        {
            preserve_compaction_fields(&old.body, &mut next.body);
            next.id.clone_from(&old.id);
            next.start = old.start.min(next.start);
            next.end = old.end.max(next.end);
            *old = next;
            return;
        }
    }
    if let Some(old) = items
        .iter_mut()
        .rev()
        .find(|old| old.start >= next.start && old.start <= next.end && same_stream(old, &next))
    {
        next.id.clone_from(&old.id);
        *old = next;
        return;
    }
    if let Some(last) = items.last_mut()
        && same_stream(last, &next)
        && next.start > last.end
        && (next.key.is_some() || open || last.turn_id == next.turn_id && next.turn_id.is_some())
        && let (
            TimelineBody::AssistantMessage { text, .. } | TimelineBody::Thought { text, .. },
            TimelineBody::AssistantMessage { text: more, .. }
            | TimelineBody::Thought { text: more, .. },
        ) = (&mut last.body, &next.body)
    {
        text.push_str(more);
        last.end = next.end;
        return;
    }
    items.push(next);
}

/// What the rows are projected with.
pub(super) struct Projection<'a> {
    pub(super) preferences: &'a CorePreferences,
    /// What the user opened or closed, by row id or call id.
    pub(super) expanded: &'a HashMap<String, bool>,
    /// A turn runs: its last message streams and its last group stays open.
    pub(super) running: bool,
    /// When the running turn began, if it was seen to begin.
    pub(super) started_at_ms: Option<f64>,
    /// Last `seq` before the running turn began, for items without timestamps.
    pub(super) started_after_seq: Option<u64>,
    pub(super) outcomes: &'a TurnOutcomes,
}

/// How turns ended and when, by turn id, or `seq:<last seq>` without one.
pub(super) type TurnOutcomes = HashMap<String, (TurnOutcome, Option<f64>)>;

/// Whether `next` begins another response: a user's message outside the turn before it.
fn starts_response(previous: &Item, next: &Item) -> bool {
    matches!(next.body, TimelineBody::UserMessage { .. })
        && (next.turn_id.is_none() || next.turn_id != previous.turn_id)
}

/// Whether a response another message of the user closed still belongs to the turn that runs: a
/// message sent while the agent works steers that turn, it does not end it.
fn steered(response: &[&Item], projection: &Projection<'_>) -> bool {
    if !projection.running {
        return false;
    }
    let ended = response
        .iter()
        .find_map(|item| item.turn_id.as_ref())
        .is_some_and(|turn| projection.outcomes.contains_key(turn));
    if ended {
        return false;
    }
    response.iter().any(|item| {
        !matches!(item.body, TimelineBody::UserMessage { .. })
            && match (item.at_ms > 0.0, projection.started_at_ms) {
                (true, Some(started)) => item.at_ms >= started,
                _ => projection
                    .started_after_seq
                    .is_some_and(|seq| item.start > seq),
            }
    })
}

/// The footer under one response: its times, and how it ended once it has. Derived from the
/// rows, so that reading the history again keeps it.
fn footer(response: &[&Item], running: bool, projection: &Projection<'_>) -> Option<TimelineRow> {
    let turn_id = response.iter().find_map(|item| item.turn_id.clone());
    let end = response.last().map_or(0, |item| item.end);
    let key = turn_id.clone().unwrap_or_else(|| format!("seq:{end}"));
    let recorded = projection.outcomes.get(&key).filter(|_| !running);
    let answered = response
        .iter()
        .any(|item| matches!(item.body, TimelineBody::AssistantMessage { .. }));
    if !running && !answered && recorded.is_none() {
        return None;
    }
    let time = |item: &&Item| (item.at_ms > 0.0).then_some(item.at_ms);
    let asked = response
        .iter()
        .find(|item| matches!(item.body, TimelineBody::UserMessage { .. }))
        .and_then(time);
    let started_at_ms = if running {
        projection.started_at_ms.or(asked)
    } else {
        asked
    };
    let ended_at_ms = if running {
        None
    } else {
        recorded
            .and_then(|(_, at)| *at)
            .or_else(|| response.last().and_then(time))
    };
    let outcome = (!running)
        .then(|| recorded.map_or_else(|| infer_turn_outcome(response), |(outcome, _)| *outcome));
    let id = turn_id.clone().unwrap_or_else(|| {
        response
            .first()
            .map_or_else(|| "running".to_owned(), |item| item.id.clone())
    });
    Some(TimelineRow {
        id: format!("turn:{id}"),
        lane: TimelineLane::Tail,
        turn_id,
        seq: response.last().map(|item| seq_number(item.end)),
        at_ms: ended_at_ms.or(started_at_ms).unwrap_or_default(),
        body: TimelineBody::TurnFooter {
            running,
            started_at_ms,
            ended_at_ms,
            outcome,
        },
    })
}

fn infer_turn_outcome(response: &[&Item]) -> TurnOutcome {
    for item in response.iter().rev() {
        match &item.body {
            TimelineBody::Thought { .. } => {}
            TimelineBody::Error { .. } => return TurnOutcome::Failed,
            TimelineBody::Notification { level, .. } if level == "error" => {
                return TurnOutcome::Failed;
            }
            TimelineBody::ToolCall { call } if call.status == ToolStatus::Canceled => {
                return TurnOutcome::Canceled;
            }
            _ => return TurnOutcome::Completed,
        }
    }
    TurnOutcome::Completed
}

fn grouped(call: &ToolCallView) -> bool {
    call.name != "speak" && text(&call.detail, "type") != Some("plan")
}

fn row(item: &Item, streams: bool, projection: &Projection<'_>) -> TimelineRow {
    let mut body = item.body.clone();
    let mut lane = TimelineLane::Tail;
    match &mut body {
        TimelineBody::AssistantMessage { streaming, .. } => {
            *streaming = streams;
        }
        TimelineBody::Thought {
            streaming,
            expanded,
            ..
        } => {
            *streaming = streams;
            *expanded = projection
                .expanded
                .get(&item.id)
                .copied()
                .unwrap_or(projection.preferences.auto_expand_reasoning);
        }
        TimelineBody::ToolCall { call } => {
            call.expanded = projection
                .expanded
                .get(&call.call_id)
                .or_else(|| projection.expanded.get(&item.id))
                .copied()
                .unwrap_or(false);
        }
        _ => {}
    }
    if streams
        && matches!(
            body,
            TimelineBody::AssistantMessage { .. } | TimelineBody::Thought { .. }
        )
    {
        lane = TimelineLane::Head;
    }
    TimelineRow {
        id: item.id.clone(),
        lane,
        turn_id: item.turn_id.clone(),
        seq: Some(seq_number(item.start)),
        at_ms: item.at_ms,
        body,
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "sequences and revisions fit in the f64 safe integer range"
)]
pub(super) const fn seq_number(seq: u64) -> f64 {
    seq as f64
}

fn group_row(
    items: &[&Item],
    calls: Vec<ToolCallView>,
    open: bool,
    projection: &Projection<'_>,
) -> Option<TimelineRow> {
    let first = items.first()?;
    let id = format!("tg:{}", calls.first()?.call_id);
    let expanded = projection.expanded.get(&id).copied().unwrap_or(false);
    let summary = summarize(&calls);
    let calls = if expanded {
        calls
            .into_iter()
            .map(|mut call| {
                call.expanded = projection
                    .expanded
                    .get(&call.call_id)
                    .copied()
                    .unwrap_or(false);
                call
            })
            .collect()
    } else {
        Vec::new()
    };
    Some(TimelineRow {
        id,
        lane: TimelineLane::Tail,
        turn_id: first.turn_id.clone(),
        seq: Some(seq_number(first.start)),
        at_ms: first.at_ms,
        body: TimelineBody::ToolGroup {
            summary,
            open,
            expanded,
            calls,
        },
    })
}

/// The rows of a history and of what is still on its way.
pub(super) fn project(
    items: &[Item],
    outbox: &[Optimistic],
    projection: &Projection<'_>,
) -> Vec<TimelineRow> {
    let overview = projection.preferences.tool_detail_level == ToolDetailLevel::Overview;
    let mut rows = Vec::with_capacity(items.len() + outbox.len());
    let mut group: Vec<&Item> = Vec::new();
    let mut calls: Vec<ToolCallView> = Vec::new();
    let visible = items.iter().filter(|item| {
        !matches!(&item.body, TimelineBody::ToolCall { call } if call.name == "ExitPlanMode")
    });
    let mut visible = visible.peekable();
    let mut response: Vec<&Item> = Vec::new();
    while let Some(item) = visible.next() {
        if response
            .last()
            .is_some_and(|previous| starts_response(previous, item))
        {
            if !group.is_empty() {
                let calls = std::mem::take(&mut calls);
                rows.extend(group_row(&group, calls, false, projection));
                group.clear();
            }
            rows.extend(footer(
                &response,
                steered(&response, projection),
                projection,
            ));
            response.clear();
        }
        response.push(item);
        let last = visible.peek().is_none();
        if overview
            && let TimelineBody::ToolCall { call } = &item.body
            && grouped(call)
        {
            group.push(item);
            calls.push(call.clone());
            if last {
                let calls = std::mem::take(&mut calls);
                rows.extend(group_row(&group, calls, projection.running, projection));
            }
            continue;
        }
        if !group.is_empty() {
            let calls = std::mem::take(&mut calls);
            rows.extend(group_row(&group, calls, false, projection));
            group.clear();
        }
        rows.push(row(item, last && projection.running, projection));
    }
    if !group.is_empty() && !calls.is_empty() {
        rows.extend(group_row(&group, calls, false, projection));
    }
    if projection.running || !response.is_empty() {
        rows.extend(footer(&response, projection.running, projection));
    }
    rows.extend(outbox.iter().map(|sent| TimelineRow {
        id: sent.row_id(),
        lane: TimelineLane::Head,
        turn_id: None,
        seq: None,
        at_ms: sent.at_ms,
        body: TimelineBody::UserMessage {
            text: sent.text.clone(),
            message_id: Some(sent.message_id.clone()),
            delivery: sent.delivery,
            image_count: sent.image_count,
            image_sources: sent.image_sources.clone(),
            voice_transcript: Vec::new(),
            author: None,
            origin: None,
            rewind_modes: Vec::new(),
            wire: json!({}),
        },
    }));
    rows
}

fn summarize(calls: &[ToolCallView]) -> ToolGroupSummary {
    let mut summary = ToolGroupSummary {
        edited_files: 0,
        commands: 0,
        read_files: 0,
        searches: 0,
        ait_calls: 0,
        other: 0,
        failed: 0,
    };
    let mut edited = HashSet::new();
    let mut read = HashSet::new();
    for call in calls {
        if call.status == ToolStatus::Failed {
            summary.failed += 1;
        }
        let path = text(&call.detail, "filePath").unwrap_or(&call.call_id);
        match text(&call.detail, "type") {
            _ if call.name.starts_with("mcp__ait__") => summary.ait_calls += 1,
            Some("edit" | "write") => {
                if edited.insert(path) {
                    summary.edited_files += 1;
                }
            }
            Some("read") => {
                if read.insert(path) {
                    summary.read_files += 1;
                }
            }
            Some("shell") => summary.commands += 1,
            Some("search" | "fetch") => summary.searches += 1,
            _ => summary.other += 1,
        }
    }
    summary
}

/// The text `new` adds to `old`, when that is all that changed.
fn appended<'a>(old: &TimelineRow, new: &'a TimelineRow) -> Option<&'a str> {
    let mut grown = old.clone();
    let (
        TimelineBody::AssistantMessage { text, .. } | TimelineBody::Thought { text, .. },
        TimelineBody::AssistantMessage { text: whole, .. }
        | TimelineBody::Thought { text: whole, .. },
    ) = (&mut grown.body, &new.body)
    else {
        return None;
    };
    let more = whole.strip_prefix(text.as_str())?;
    text.clone_from(whole);
    (grown == *new && !more.is_empty()).then_some(more)
}

fn index(at: usize) -> u32 {
    u32::try_from(at).unwrap_or(u32::MAX)
}

/// The operations that turn `old` into `new`: at most one splice, then changes in place.
pub(super) fn diff(old: &[TimelineRow], new: &[TimelineRow]) -> Vec<TimelineOp> {
    let prefix = old
        .iter()
        .zip(new)
        .take_while(|(a, b)| a.id == b.id)
        .count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a.id == b.id)
        .count();
    let (old_end, new_end) = (old.len() - suffix, new.len() - suffix);
    let mut ops = Vec::new();
    if prefix != old_end || prefix != new_end {
        ops.push(TimelineOp::Splice {
            index: index(prefix),
            remove: index(old_end - prefix),
            rows: new[prefix..new_end].to_vec(),
        });
    }
    let kept = (0..prefix)
        .map(|at| (at, at))
        .chain((0..suffix).map(|at| (old_end + at, new_end + at)));
    for (before, after) in kept {
        let (was, is) = (&old[before], &new[after]);
        if was == is {
            continue;
        }
        ops.push(appended(was, is).map_or_else(
            || TimelineOp::Update {
                index: index(after),
                row: is.clone(),
            },
            |more| TimelineOp::Append {
                index: index(after),
                id: is.id.clone(),
                text: more.to_owned(),
            },
        ));
    }
    ops
}
