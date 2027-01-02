//! The history of an agent: the subscription, the snapshot, and the events between them.
//!
//! The watch goes out before the snapshot is asked for. Events that come meanwhile wait in a
//! buffer and join by `seq` afterwards; a gap is filled with `after` pages.

use std::collections::HashMap;
use std::rc::Rc;
use std::time::Duration;

use serde_json::{Value, json};

use super::wire::{
    Item, Optimistic, Projection, Span, TurnOutcomes, apply_item, diff, number, parse_entry,
    parse_item, project, seq_number, take_echo, text,
};
use super::{AgentRuntime, outcome_unknown};
use crate::time;
use crate::{
    AgentStatus, CoreError, ImageSource, RewindMode, TimelineBody, TimelineHit, TimelineHits,
    TimelinePatch, TimelinePhase, TimelineRow, TimelineSnapshot, TurnOutcome,
};

const FRAME_BATCH: Duration = Duration::from_millis(16);
const RELEASE_DELAY: Duration = Duration::from_secs(60);
const TAIL_LIMIT: u32 = 40;
const REVEAL_LIMIT: u32 = 80;
const BUFFERED_EVENTS: usize = 128;
const FIRST_RETRY: Duration = Duration::from_secs(1);
const LAST_RETRY: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum SyncState {
    #[default]
    Idle,
    Loading,
    Live,
    CatchingUp,
    Revealed,
    Failed,
}

impl SyncState {
    const fn phase(self) -> TimelinePhase {
        match self {
            Self::Idle | Self::Loading => TimelinePhase::Loading,
            Self::Live | Self::Revealed => TimelinePhase::Ready,
            Self::CatchingUp => TimelinePhase::CatchingUp,
            Self::Failed => TimelinePhase::Failed,
        }
    }
}

/// What is not a row: the flags a patch carries beside its operations.
#[derive(Debug, Clone, PartialEq)]
struct Meta {
    epoch: Option<String>,
    phase: TimelinePhase,
    has_older: bool,
    loading_older: bool,
    has_newer: bool,
    error: Option<CoreError>,
}

/// The history as the core holds it, and as the listeners last saw it.
#[derive(Default)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "independent states of the sync"
)]
pub(super) struct Timeline {
    pub(super) state: SyncState,
    items: Vec<Item>,
    pub(super) outbox: Vec<Optimistic>,
    /// Local `data:` image previews remembered across echo and tail resync so sent images never
    /// flicker back to a remote RPC load.
    local_images: HashMap<String, Vec<ImageSource>>,
    expanded: HashMap<String, bool>,
    epoch: Option<String>,
    start: Option<u64>,
    end: Option<u64>,
    has_older: bool,
    loading_older: bool,
    has_newer: bool,
    error: Option<CoreError>,
    /// The last message still takes chunks.
    open: bool,
    turn_started_ms: Option<f64>,
    /// Last `seq` seen before the running turn began; separates steered items without timestamps.
    turn_started_seq: Option<u64>,
    turn_running: bool,
    /// How the turns seen live ended; the history does not say.
    outcomes: TurnOutcomes,
    /// A fetch is under way: events wait in `buffer`.
    fetching: bool,
    buffer: Vec<Value>,
    /// Raised to drop the answers of older fetches.
    generation: u64,
    watching: bool,
    pub(super) release: u64,
    published: Vec<TimelineRow>,
    meta: Option<Meta>,
    revision: u64,
    flush_scheduled: bool,
}

impl Timeline {
    fn meta(&self) -> Meta {
        Meta {
            epoch: self.epoch.clone(),
            phase: self.state.phase(),
            has_older: self.has_older,
            loading_older: self.loading_older,
            has_newer: self.has_newer,
            error: self.error.clone(),
        }
    }

    pub(super) fn snapshot(&self) -> TimelineSnapshot {
        let meta = self.meta.clone().unwrap_or_else(|| self.meta());
        TimelineSnapshot {
            revision: seq_number(self.revision),
            epoch: meta.epoch,
            phase: meta.phase,
            rows: self.published.clone(),
            has_older: meta.has_older,
            loading_older: meta.loading_older,
            has_newer: meta.has_newer,
            error: meta.error,
        }
    }

    /// The text of the sent message, for `rewind`.
    pub(super) fn message_text(&self, id: &str) -> Option<String> {
        self.items.iter().find_map(|item| match &item.body {
            TimelineBody::UserMessage { text, .. } if item.key.as_deref() == Some(id) => {
                Some(text.clone())
            }
            _ => None,
        })
    }

    #[cfg(feature = "testkit")]
    pub(super) fn assume_epoch(&mut self, epoch: &str) {
        self.epoch = Some(epoch.to_owned());
    }

    fn clear(&mut self) {
        self.outcomes.clear();
        self.items.clear();
        self.epoch = None;
        self.start = None;
        self.end = None;
        self.has_older = false;
        self.has_newer = false;
        self.open = false;
        self.turn_started_seq = None;
    }

    /// Adds an item and settles the optimistic message it echoes.
    fn add(&mut self, mut item: Item, live: bool) {
        if let Some(sent) = take_echo(&mut self.outbox, &item, live) {
            item.id = sent.row_id();
            if !sent.image_sources.is_empty() {
                self.local_images
                    .insert(sent.message_id.clone(), sent.image_sources.clone());
                if let Some(key) = item.key.as_ref() {
                    self.local_images
                        .insert(key.clone(), sent.image_sources.clone());
                }
                if let TimelineBody::UserMessage {
                    image_sources,
                    image_count,
                    ..
                } = &mut item.body
                {
                    *image_count = u32::try_from(sent.image_sources.len()).unwrap_or(u32::MAX);
                    *image_sources = sent.image_sources;
                }
            }
            item.client_message_id = Some(sent.message_id);
        } else if let TimelineBody::UserMessage {
            image_sources,
            image_count,
            ..
        } = &mut item.body
            && let Some(cached) = item
                .client_message_id
                .as_ref()
                .and_then(|id| self.local_images.get(id))
                .or_else(|| item.key.as_ref().and_then(|id| self.local_images.get(id)))
                .cloned()
        {
            if let Some(key) = item.key.as_ref() {
                self.local_images
                    .entry(key.clone())
                    .or_insert_with(|| cached.clone());
            }
            *image_count = u32::try_from(cached.len()).unwrap_or(u32::MAX);
            *image_sources = cached;
        }
        let streams = matches!(
            item.body,
            TimelineBody::AssistantMessage { .. } | TimelineBody::Thought { .. }
        );
        apply_item(&mut self.items, item, self.open);
        if live {
            self.open = streams;
        }
    }
    /// Applies a fetched prompt-jump window, merging when contiguous with the current window
    /// or replacing and detaching otherwise.
    fn apply_prompt_window(&mut self, epoch: &str, answer: &Value, entries: Vec<Item>) {
        let flag = |key: &str| answer.get(key).and_then(Value::as_bool) == Some(true);
        let cursor = |key: &str| answer.get(key).and_then(|c| number(c, "seq"));
        let win_start = cursor("startCursor").or_else(|| entries.first().map(|item| item.start));
        let win_end = cursor("endCursor")
            .into_iter()
            .chain(entries.iter().map(|item| item.end))
            .max();
        let contiguous = self.epoch.as_deref() == Some(epoch)
            && self
                .start
                .zip(self.end)
                .zip(win_start.zip(win_end))
                .is_some_and(|((prev_start, prev_end), (ws, we))| {
                    we.saturating_add(1) >= prev_start && prev_end.saturating_add(1) >= ws
                });
        if contiguous && let Some((ws, we)) = win_start.zip(win_end) {
            let prev_start = self.start.unwrap_or(ws);
            let prev_end = self.end.unwrap_or(we);
            let mut merged: Vec<Item> = std::mem::take(&mut self.items)
                .into_iter()
                .filter(|item| item.end < ws || item.start > we)
                .collect();
            merged.extend(entries);
            merged.sort_by_key(|item| (item.start, item.end));
            self.items = merged;
            self.start = Some(prev_start.min(ws));
            self.end = Some(prev_end.max(we));
            if ws <= prev_start {
                self.has_older = flag("hasOlder");
            }
            if we > prev_end || !flag("hasNewer") {
                self.has_newer = flag("hasNewer");
            }
        } else {
            self.clear();
            self.epoch = text(answer, "epoch")
                .map(str::to_owned)
                .or_else(|| Some(epoch.to_owned()));
            self.start = win_start;
            self.end = win_end;
            self.has_older = flag("hasOlder");
            self.has_newer = flag("hasNewer");
            for item in entries {
                self.add(item, false);
            }
        }
        self.state = if self.has_newer {
            SyncState::Revealed
        } else {
            SyncState::Live
        };
    }
}

/// What an event asks of the sync after it was taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum After {
    Nothing,
    CatchUp,
    Reload,
}

/// Which page to ask for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Page {
    Tail,
    Before(u64),
    After(u64),
}

impl AgentRuntime {
    fn timeline_request(&self, page: Page, limit: u32) -> (&'static str, Value) {
        let epoch = self.inner.borrow().timeline.epoch.clone();
        let (direction, seq) = match page {
            Page::Tail => ("tail", None),
            Page::Before(seq) => ("before", Some(seq)),
            Page::After(seq) => ("after", Some(seq)),
        };
        let mut params = json!({ "direction": direction, "limit": limit });
        if let (Some(seq), Some(epoch)) = (seq, epoch) {
            params["cursor"] = json!({ "epoch": epoch, "seq": seq });
        }
        if let Some(parent) = self.provider_parent() {
            params["parentAgentId"] = json!(parent);
            params["subagentId"] = json!(self.agent_id);
            ("agent.provider_subagents.timeline.get.request", params)
        } else {
            params["agentId"] = json!(self.agent_id);
            params["projection"] = json!("projected");
            if page == Page::Tail {
                params["allowCached"] = json!(true);
            }
            ("agent.timeline.get.request", params)
        }
    }

    pub(super) async fn fetch_page(&self, page: Page, limit: u32) -> Result<Value, CoreError> {
        let (method, params) = self.timeline_request(page, limit);
        let answer = self.host.request(method, params, None).await?;
        match text(&answer, "error") {
            Some(error) => Err(CoreError::new("timeline_unavailable", error, true)),
            None => Ok(answer),
        }
    }

    fn rewind_modes(&self) -> Vec<RewindMode> {
        let inner = self.inner.borrow();
        let capabilities = inner
            .agent
            .as_ref()
            .and_then(|agent| agent.wire.get("capabilities"));
        let Some(capabilities) = capabilities else {
            return Vec::new();
        };
        [
            ("supportsRewindConversation", RewindMode::Conversation),
            ("supportsRewindFiles", RewindMode::Files),
            ("supportsRewindBoth", RewindMode::Both),
        ]
        .into_iter()
        .filter(|(flag, _)| capabilities.get(flag).and_then(Value::as_bool) == Some(true))
        .map(|(_, mode)| mode)
        .collect()
    }

    fn entries(&self, answer: &Value) -> Vec<Item> {
        let modes = self.rewind_modes();
        answer
            .get("entries")
            .or_else(|| answer.get("rows"))
            .and_then(Value::as_array)
            .map(|entries| {
                entries
                    .iter()
                    .filter_map(|entry| parse_entry(entry, &modes))
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Watches the history and reads it: the whole tail, or what came since the cursor.
    pub(super) fn start_sync(self: &Rc<Self>) {
        let watch = {
            let mut inner = self.inner.borrow_mut();
            !std::mem::replace(&mut inner.timeline.watching, true)
        };
        if watch {
            self.host.watch_timeline(self.watched_id());
        }
        self.resync(false);
    }

    /// Starts a fetch that supersedes any under way. `reload` forgets the cursor.
    pub(super) fn resync(self: &Rc<Self>, reload: bool) {
        let generation = {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            if reload {
                timeline.end = None;
            }
            timeline.generation += 1;
            timeline.fetching = true;
            timeline.error = None;
            timeline.state = if timeline.items.is_empty() {
                SyncState::Loading
            } else {
                SyncState::CatchingUp
            };
            timeline.generation
        };
        self.schedule_timeline_flush();
        let runtime = Rc::downgrade(self);
        time::spawn_local(async move {
            let mut delay = FIRST_RETRY;
            loop {
                let Some(agent) = runtime.upgrade() else {
                    return;
                };
                let Some(again) = agent.sync_once(generation).await else {
                    return;
                };
                drop(agent);
                if !again {
                    delay = FIRST_RETRY;
                    continue;
                }
                time::sleep(delay).await;
                delay = (delay * 2).min(LAST_RETRY);
            }
        });
    }

    fn current(&self, generation: u64) -> bool {
        self.inner.borrow().timeline.generation == generation && !self.host.stopped()
    }

    /// Reads one page. `None` ends the sync, `Some(true)` retries after a wait, `Some(false)`
    /// goes on at once.
    async fn sync_once(self: &Rc<Self>, generation: u64) -> Option<bool> {
        if !self.current(generation) {
            return None;
        }
        let page = {
            let inner = self.inner.borrow();
            let timeline = &inner.timeline;
            match (timeline.end, &timeline.epoch) {
                (Some(end), Some(_)) => Page::After(end),
                _ => Page::Tail,
            }
        };
        let answer = self.fetch_page(page, TAIL_LIMIT).await;
        if !self.current(generation) {
            return None;
        }
        match answer {
            Ok(answer) => self.take_page(page, &answer),
            Err(error) => self.sync_failed(page, error),
        }
    }

    fn sync_failed(self: &Rc<Self>, page: Page, error: CoreError) -> Option<bool> {
        let offline = outcome_unknown(&error) || error.code == "core_offline";
        let retry = {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            // The reconnect starts over; a catch-up keeps trying, a first load says why.
            let retry = !offline && matches!(page, Page::After(_));
            timeline.state = if offline || retry {
                SyncState::CatchingUp
            } else {
                SyncState::Failed
            };
            timeline.error = Some(error);
            timeline.fetching = retry;
            retry
        };
        self.schedule_timeline_flush();
        retry.then_some(true)
    }

    fn take_page(self: &Rc<Self>, page: Page, answer: &Value) -> Option<bool> {
        // Guests cannot subscribe to `agent.update`, so keep the agent snapshot current from
        // timeline pages when the daemon includes it.
        if self.host.is_guest()
            && !self.provider_subagent
            && let Some(agent) = answer
                .get("agent")
                .and_then(|value| crate::tree::parse_agent_view(self.host.server_id(), value))
        {
            self.host.put_agent(agent);
        }
        let flag = |key: &str| answer.get(key).and_then(Value::as_bool) == Some(true);
        let epoch = text(answer, "epoch").map(str::to_owned);
        if matches!(page, Page::After(_))
            && (flag("reset")
                || flag("staleCursor")
                || flag("gap")
                || epoch != self.inner.borrow().timeline.epoch)
        {
            // Never stitch across a reset: read the tail afresh.
            self.inner.borrow_mut().timeline.end = None;
            return Some(false);
        }
        let entries = self.entries(answer);
        let more = {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            if page == Page::Tail {
                timeline.clear();
                timeline.has_older = flag("hasOlder");
            }
            timeline.epoch = epoch;
            let cursor = |key: &str| answer.get(key).and_then(|cursor| number(cursor, "seq"));
            let first = cursor("startCursor").or_else(|| entries.first().map(|item| item.start));
            let last = cursor("endCursor")
                .into_iter()
                .chain(entries.iter().map(|item| item.end))
                .max();
            if page == Page::Tail {
                timeline.start = first;
                timeline.end = last.or_else(|| {
                    answer
                        .get("window")
                        .and_then(|window| number(window, "maxSeq"))
                });
                timeline.end.get_or_insert(0);
            } else if let Some(last) = last {
                timeline.end = Some(timeline.end.map_or(last, |end| end.max(last)));
            }
            for item in entries {
                timeline.add(item, false);
            }
            timeline.open = timeline.turn_running;
            matches!(page, Page::After(_)) && flag("hasNewer") && last.is_some()
        };
        if more {
            return Some(false);
        }
        self.finish_fetch();
        None
    }

    fn finish_fetch(self: &Rc<Self>) {
        let buffered = {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            timeline.fetching = false;
            timeline.has_newer = false;
            timeline.error = None;
            timeline.state = SyncState::Live;
            std::mem::take(&mut timeline.buffer)
        };
        for event in buffered {
            self.on_timeline_event(&event);
        }
        self.schedule_timeline_flush();
    }

    /// Takes a timeline event: `{seq, epoch, item, turnId?, timestamp}`.
    pub(super) fn on_timeline_event(self: &Rc<Self>, event: &Value) {
        let modes = self.rewind_modes();
        let after = self.gate(event, &modes);
        match after {
            After::Nothing => {}
            After::CatchUp => self.resync(false),
            After::Reload => self.resync(true),
        }
        self.schedule_timeline_flush();
    }

    /// The `seq` gate: duplicates drop, the next one applies, anything further waits.
    fn gate(&self, event: &Value, modes: &[RewindMode]) -> After {
        let mut inner = self.inner.borrow_mut();
        let timeline = &mut inner.timeline;
        if matches!(
            timeline.state,
            SyncState::Idle | SyncState::Revealed | SyncState::Failed
        ) {
            return After::Nothing;
        }
        let buffer = |timeline: &mut Timeline| {
            if timeline.buffer.len() < BUFFERED_EVENTS {
                timeline.buffer.push(event.clone());
            }
        };
        if timeline.fetching {
            buffer(timeline);
            return After::Nothing;
        }
        let seq = number(event, "seq");
        if let Some(seq) = seq {
            let epoch = text(event, "epoch");
            if epoch.is_some() && timeline.epoch.as_deref() != epoch {
                if seq != 1 {
                    buffer(timeline);
                    return After::Reload;
                }
                timeline.clear();
                timeline.epoch = epoch.map(str::to_owned);
            }
            if let Some(end) = timeline.end {
                if seq <= end {
                    return After::Nothing;
                }
                if seq > end + 1 {
                    buffer(timeline);
                    return After::CatchUp;
                }
            }
            timeline.end = Some(seq);
            timeline.start.get_or_insert(seq);
        }
        let at = seq.unwrap_or_else(|| timeline.end.unwrap_or(0));
        let item = event.get("item").and_then(|item| {
            parse_item(
                item,
                Span { start: at, end: at },
                text(event, "turnId"),
                text(event, "timestamp"),
                modes,
            )
        });
        if let Some(item) = item {
            timeline.add(item, true);
        }
        After::Nothing
    }

    /// The host replaced a history: read it again.
    pub(crate) fn on_timeline_replacement(self: &Rc<Self>) {
        if self.inner.borrow().timeline.watching {
            self.inner.borrow_mut().timeline.items.clear();
            self.resync(true);
        } else {
            self.inner.borrow_mut().timeline.end = None;
        }
    }

    /// A turn began or ended.
    pub(super) fn on_turn_event(self: &Rc<Self>, kind: &str, event: &Value, at_ms: Option<f64>) {
        {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            timeline.open = false;
            if kind == "turn_started" {
                timeline.turn_running = true;
                timeline.turn_started_ms = at_ms;
                timeline.turn_started_seq = timeline.end;
            } else {
                timeline.turn_running = false;
                timeline.turn_started_ms = None;
                timeline.turn_started_seq = None;
                let key = text(event, "turnId").map_or_else(
                    || format!("seq:{}", timeline.end.unwrap_or_default()),
                    str::to_owned,
                );
                let outcome = match kind {
                    "turn_failed" => TurnOutcome::Failed,
                    "turn_canceled" => TurnOutcome::Canceled,
                    _ => TurnOutcome::Completed,
                };
                timeline.outcomes.insert(key, (outcome, at_ms));
            }
        }
        // Guests receive turn lifecycle events on `agent.stream` without `agent.update`
        // directory subscriptions; reflect turn transitions on the agent view immediately.
        if self.host.is_guest() && !self.provider_subagent {
            let updated = self.inner.borrow().agent.clone().and_then(|mut agent| {
                let status = match kind {
                    "turn_started" => AgentStatus::Running,
                    "turn_failed" => AgentStatus::Error,
                    "turn_completed" | "turn_canceled" => AgentStatus::Idle,
                    _ => return None,
                };
                // The end of an earlier turn says nothing about the one that runs now.
                let stale = status != AgentStatus::Running
                    && agent
                        .turn_started_at_ms
                        .zip(at_ms)
                        .is_some_and(|(started, at)| at < started);
                if stale || agent.status == AgentStatus::Closed {
                    return None;
                }
                agent.status = status;
                agent.turn_started_at_ms =
                    (status == AgentStatus::Running).then_some(at_ms).flatten();
                Some(agent)
            });
            if let Some(agent) = updated {
                self.host.put_agent_status(agent);
            }
        }
        self.schedule_timeline_flush();
    }

    /// The agent's snapshot says whether a turn runs.
    pub(super) fn set_turn_running(self: &Rc<Self>, status: AgentStatus) {
        let changed = {
            let mut inner = self.inner.borrow_mut();
            let running = status == AgentStatus::Running;
            let was_running = std::mem::replace(&mut inner.timeline.turn_running, running);
            if running && !was_running && inner.timeline.turn_started_seq.is_none() {
                inner.timeline.turn_started_seq = inner.timeline.end;
            } else if !running {
                inner.timeline.turn_started_seq = None;
            }
            was_running != running
        };
        if changed {
            self.schedule_timeline_flush();
        }
    }

    pub(crate) fn load_older(self: &Rc<Self>) {
        let (start, generation) = {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            if timeline.loading_older || !timeline.has_older {
                return;
            }
            let Some(start) = timeline.start else {
                return;
            };
            timeline.loading_older = true;
            (start, timeline.generation)
        };
        self.schedule_timeline_flush();
        let runtime = Rc::clone(self);
        time::spawn_local(async move {
            let answer = runtime.fetch_page(Page::Before(start), TAIL_LIMIT).await;
            runtime.take_older(generation, answer);
        });
    }

    fn take_older(self: &Rc<Self>, generation: u64, answer: Result<Value, CoreError>) {
        let older = answer.as_ref().ok().map(|answer| self.entries(answer));
        {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            timeline.loading_older = false;
            // A resync since replaced the history the page belongs before.
            if timeline.generation == generation {
                match (answer, older) {
                    (Ok(answer), Some(older))
                        if text(&answer, "epoch") == timeline.epoch.as_deref() =>
                    {
                        timeline.has_older =
                            answer.get("hasOlder").and_then(Value::as_bool) == Some(true);
                        let before = timeline.start.unwrap_or(u64::MAX);
                        let mut combined: Vec<Item> = older
                            .into_iter()
                            .filter(|item| item.start < before)
                            .collect();
                        if let Some(first) = combined.first() {
                            timeline.start = Some(first.start);
                        }
                        combined.append(&mut timeline.items);
                        timeline.items = combined;
                        timeline.error = None;
                    }
                    (Ok(_), _) => {}
                    (Err(error), _) => timeline.error = Some(error),
                }
            }
        }
        self.schedule_timeline_flush();
    }

    pub(crate) async fn load_latest(self: &Rc<Self>) -> Result<(), CoreError> {
        let generation = {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            timeline.generation += 1;
            timeline.fetching = true;
            timeline.has_newer = false;
            timeline.end = None;
            timeline.state = SyncState::Loading;
            timeline.generation
        };
        self.schedule_timeline_flush();
        let answer = self.fetch_page(Page::Tail, TAIL_LIMIT).await;
        if !self.current(generation) {
            return Ok(());
        }
        match answer {
            Ok(answer) => {
                self.take_page(Page::Tail, &answer);
                Ok(())
            }
            Err(error) => {
                self.sync_failed(Page::Tail, error.clone());
                Err(error)
            }
        }
    }

    pub(crate) async fn reveal(self: &Rc<Self>, seq: f64) -> Result<String, CoreError> {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "timeline sequences are non-negative integers"
        )]
        let target = seq.max(0.0) as u64;
        let missing = || CoreError::invalid_input(format!("Sequence {target} is not there."));
        let generation = {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            let found = timeline
                .items
                .iter()
                .find(|item| item.start <= target && target <= item.end);
            if let Some(item) = found {
                return Ok(item.id.clone());
            }
            timeline.generation += 1;
            timeline.fetching = false;
            timeline.buffer.clear();
            timeline.generation
        };
        let answer = self
            .fetch_page(Page::After(target.saturating_sub(1)), REVEAL_LIMIT)
            .await?;
        if !self.current(generation) {
            return Err(missing());
        }
        let entries = self.entries(&answer);
        let flag = |key: &str| answer.get(key).and_then(Value::as_bool) == Some(true);
        let id = {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            let id = entries
                .iter()
                .find(|item| item.end >= target)
                .map(|item| item.id.clone())
                .ok_or_else(missing)?;
            timeline.clear();
            timeline.epoch = text(&answer, "epoch").map(str::to_owned);
            timeline.start = entries.first().map(|item| item.start);
            timeline.end = entries.iter().map(|item| item.end).max();
            timeline.has_older = flag("hasOlder") || target > 1;
            timeline.has_newer = flag("hasNewer");
            for item in entries {
                timeline.add(item, false);
            }
            timeline.state = if timeline.has_newer {
                SyncState::Revealed
            } else {
                SyncState::Live
            };
            id
        };
        self.schedule_timeline_flush();
        Ok(id)
    }

    /// Fetches the projected window centered on a prompt sequence (matching upstream
    /// `planTimelinePromptJump`), merging when contiguous with the current window or detaching
    /// into `SyncState::Revealed` otherwise, and returns the target row's id.
    pub(crate) async fn reveal_prompt(
        self: &Rc<Self>,
        epoch: String,
        seq: f64,
    ) -> Result<String, CoreError> {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "timeline sequences are non-negative integers"
        )]
        let target = seq.max(0.0) as u64;
        let missing = || CoreError::invalid_input(format!("Sequence {target} is not there."));
        let generation = {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            let same_epoch = timeline.epoch.as_deref() == Some(epoch.as_str());
            if same_epoch
                && let Some(item) = timeline
                    .items
                    .iter()
                    .find(|item| item.start <= target && target <= item.end)
            {
                return Ok(item.id.clone());
            }
            timeline.generation += 1;
            timeline.fetching = false;
            timeline.buffer.clear();
            timeline.generation
        };
        let newer_rows = u64::from(TAIL_LIMIT / 2);
        let cursor_seq = target.saturating_add(newer_rows).saturating_add(1);
        let params = json!({
            "agentId": self.agent_id,
            "direction": "before",
            "cursor": { "epoch": epoch, "seq": cursor_seq },
            "limit": TAIL_LIMIT,
            "projection": "projected",
            "mergeWindow": true
        });
        let answer = self
            .host
            .request("agent.timeline.get.request", params, None)
            .await?;
        if let Some(error) = text(&answer, "error") {
            return Err(CoreError::new("timeline_unavailable", error, true));
        }
        if !self.current(generation) {
            return Err(missing());
        }
        if let Some(answer_epoch) = text(&answer, "epoch")
            && answer_epoch != epoch
        {
            return Err(missing());
        }
        let entries = self.entries(&answer);
        let id = {
            let mut inner = self.inner.borrow_mut();
            let id = entries
                .iter()
                .find(|item| item.start <= target && target <= item.end)
                .or_else(|| entries.iter().find(|item| item.end >= target))
                .map(|item| item.id.clone())
                .ok_or_else(missing)?;
            inner.timeline.apply_prompt_window(&epoch, &answer, entries);
            id
        };
        self.flush_timeline_now();
        Ok(id)
    }

    pub(crate) async fn search(
        &self,
        query: String,
        cursor: Option<String>,
    ) -> Result<TimelineHits, CoreError> {
        let mut params = json!({ "agentId": self.agent_id, "query": query });
        if let Some(cursor) = cursor {
            let cursor: u64 = cursor
                .parse()
                .map_err(|_| CoreError::invalid_input("Unknown search cursor."))?;
            params["cursor"] = json!(cursor);
        }
        let answer = self
            .host
            .request("agent.timeline.search.request", params, None)
            .await?;
        if let Some(error) = text(&answer, "error") {
            return Err(CoreError::new("search_failed", error, true));
        }
        let hits = answer
            .get("locations")
            .and_then(Value::as_array)
            .map(|locations| {
                locations
                    .iter()
                    .filter_map(|location| {
                        Some(TimelineHit {
                            seq: location.get("seq").and_then(Value::as_f64)?,
                            role: text(location, "role")?.to_owned(),
                            count: number(location, "count")
                                .and_then(|count| u32::try_from(count).ok())
                                .unwrap_or(1),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Ok(TimelineHits {
            hits,
            next_cursor: number(&answer, "nextCursor").map(|cursor| cursor.to_string()),
        })
    }

    pub(crate) fn set_expanded(self: &Rc<Self>, id: &str, expanded: bool) {
        self.inner
            .borrow_mut()
            .timeline
            .expanded
            .insert(id.to_owned(), expanded);
        self.schedule_timeline_flush();
    }

    pub(crate) fn set_all_expanded(self: &Rc<Self>, expanded: bool) {
        {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            for item in &timeline.items {
                match &item.body {
                    TimelineBody::Thought { .. } => {
                        timeline.expanded.insert(item.id.clone(), expanded);
                    }
                    TimelineBody::ToolCall { call } => {
                        timeline.expanded.insert(call.call_id.clone(), expanded);
                        timeline
                            .expanded
                            .insert(format!("tg:{}", call.call_id), expanded);
                    }
                    _ => {}
                }
            }
        }
        self.schedule_timeline_flush();
    }

    /// Stops following after the last listener left for a while.
    pub(super) fn schedule_release(self: &Rc<Self>, release: u64) {
        let runtime = Rc::downgrade(self);
        time::spawn_local(async move {
            time::sleep(RELEASE_DELAY).await;
            let Some(agent) = runtime.upgrade() else {
                return;
            };
            let released = {
                let mut inner = agent.inner.borrow_mut();
                let timeline = &mut inner.timeline;
                let released = timeline.release == release && timeline.watching;
                if released {
                    timeline.watching = false;
                    timeline.fetching = false;
                    timeline.generation += 1;
                    timeline.buffer.clear();
                    timeline.state = SyncState::Idle;
                }
                released
            };
            if released {
                agent.host.unwatch_timeline(agent.watched_id());
            }
        });
    }

    /// The connection went: what is shown stays, the fetch under way is void.
    pub(super) fn suspend_timeline(self: &Rc<Self>) {
        {
            let mut inner = self.inner.borrow_mut();
            let timeline = &mut inner.timeline;
            timeline.generation += 1;
            timeline.fetching = false;
            timeline.loading_older = false;
            timeline.buffer.clear();
            if timeline.state != SyncState::Idle && timeline.state != SyncState::Revealed {
                timeline.state = SyncState::CatchingUp;
            }
        }
        self.schedule_timeline_flush();
    }

    pub(super) fn resume_timeline(self: &Rc<Self>) {
        let (watching, state) = {
            let inner = self.inner.borrow();
            (inner.timeline.watching, inner.timeline.state)
        };
        if watching && state != SyncState::Revealed {
            self.resync(false);
        }
    }

    pub(super) fn schedule_timeline_flush(self: &Rc<Self>) {
        if std::mem::replace(&mut self.inner.borrow_mut().timeline.flush_scheduled, true) {
            return;
        }
        let runtime = Rc::downgrade(self);
        time::spawn_local(async move {
            time::sleep(FRAME_BATCH).await;
            if let Some(agent) = runtime.upgrade() {
                agent.flush_timeline_now();
            }
        });
    }

    pub(crate) fn flush_timeline_now(&self) {
        let preferences = self.host.preferences();
        let (patch, listeners) = {
            let mut inner = self.inner.borrow_mut();
            // An app opened in the middle of a turn saw no event begin it; the agent names its time.
            let active_since = inner
                .agent
                .as_ref()
                .and_then(|agent| agent.turn_started_at_ms);
            let timeline = &mut inner.timeline;
            timeline.flush_scheduled = false;
            let rows = project(
                &timeline.items,
                &timeline.outbox,
                &Projection {
                    preferences: &preferences,
                    expanded: &timeline.expanded,
                    running: timeline.turn_running,
                    started_at_ms: timeline.turn_started_ms.or(active_since),
                    started_after_seq: timeline.turn_started_seq,
                    outcomes: &timeline.outcomes,
                },
            );
            let ops = diff(&timeline.published, &rows);
            let meta = timeline.meta();
            if ops.is_empty() && timeline.meta.as_ref() == Some(&meta) {
                return;
            }
            let base = timeline.revision;
            timeline.revision += 1;
            timeline.published = rows;
            timeline.meta = Some(meta.clone());
            let patch = TimelinePatch {
                base_revision: seq_number(base),
                revision: seq_number(timeline.revision),
                epoch: meta.epoch,
                ops,
                phase: meta.phase,
                has_older: meta.has_older,
                loading_older: meta.loading_older,
                has_newer: meta.has_newer,
                error: meta.error,
            };
            (patch, inner.timeline_listeners.clone())
        };
        for (_, listener) in listeners {
            listener.post(patch.clone());
        }
    }
}
