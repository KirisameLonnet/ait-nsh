// Pure work-details grouping, summarization, projection, and per-session override state.
//
// Four display levels:
// - Compact:  category summary only ("Edited 2 files, ran 3 commands"), collapsed, no reasoning preview.
// - Standard: category summary + live step detail while running; first-line reasoning preview.
// - Detailed: flat steps while the turn is active, also between two steps and after a message that
//   steers it; they collapse to a group header once, when the turn ends.
// - Verbose:  always flat, never collapsed, reasoning expanded in full.
//
// Invariants across every level:
// - Consecutive thought/tool items in the same turn merge into one `work_group` until reply text or
//   another non-process item appears.
// - Row IDs are mode-independent so switching levels never rebuilds or remounts the timeline list.
// - Final replies, errors, pending approvals, and questions are never hidden in any mode.

import { signal, type Signal } from "nsh";

import {
  DEFAULT_WORK_DETAIL_LEVEL,
  effectiveAutoExpandReasoning,
  normalizeWorkDetailLevel,
  WORK_DETAIL_DESCRIPTIONS,
  WORK_DETAIL_LABELS,
  WORK_DETAIL_LEVELS,
  type AgentStatus,
  type StreamItem,
  type WorkDetailLevel,
} from "@/contracts";

import { describeToolCallRow } from "./tools/registry";
import { stripShellBoilerplate } from "./tools/summary";

export {
  DEFAULT_WORK_DETAIL_LEVEL,
  effectiveAutoExpandReasoning,
  normalizeWorkDetailLevel,
  WORK_DETAIL_DESCRIPTIONS,
  WORK_DETAIL_LABELS,
  WORK_DETAIL_LEVELS,
  type WorkDetailLevel,
};

export type ThoughtStreamItem = Extract<StreamItem, { kind: "thought" }>;
export type ToolCallStreamItem = Extract<StreamItem, { kind: "tool_call" }>;
export type ProcessStreamItem = ThoughtStreamItem | ToolCallStreamItem;

export type TimelineRow =
  | {
      readonly id: string;
      readonly turnId: string;
      readonly kind: "work_group";
      readonly items: readonly ProcessStreamItem[];
      /** True when a later reply, user message, error notice, or turn boundary closed this segment. */
      readonly closedByFollowingItem: boolean;
    }
  | {
      readonly id: string;
      readonly turnId: string;
      readonly kind: "item";
      readonly item: StreamItem;
    };

// ============================================================================
// Per-session temporary override (tab `⋯` menu)
// ============================================================================

const sessionOverridesSig = signal<Readonly<Record<string, WorkDetailLevel>>>({});

/** Reads the temporary per-conversation override, if set. */
export function sessionWorkDetailOverride(agentId: string | undefined): WorkDetailLevel | null {
  if (!agentId) return null;
  return sessionOverridesSig()[agentId] ?? null;
}

/** Sets or clears (`null`) a temporary work-detail level for one conversation. */
export function setSessionWorkDetailOverride(
  agentId: string,
  level: WorkDetailLevel | null,
): void {
  if (!agentId) return;
  const current = sessionOverridesSig();
  if (level === null) {
    if (!(agentId in current)) return;
    const next = { ...current };
    delete next[agentId];
    sessionOverridesSig.set(next);
    return;
  }
  const normalized = normalizeWorkDetailLevel(level);
  if (current[agentId] === normalized) return;
  sessionOverridesSig.set({ ...current, [agentId]: normalized });
}

/** Clears all per-conversation overrides (primarily for tests). */
export function clearSessionWorkDetailOverrides(): void {
  sessionOverridesSig.set({});
}

/** Resolves the effective level for an agent conversation (session override > global setting). */
export function resolveEffectiveWorkDetailLevel(
  agentId: string | undefined,
  globalLevel: unknown,
): WorkDetailLevel {
  return sessionWorkDetailOverride(agentId) ?? normalizeWorkDetailLevel(globalLevel);
}

// ============================================================================
// Manual expand/collapse preservation across mode switches (O(1) per row)
// ============================================================================

export interface WorkDetailExpansionStore {
  /** Signal for a group's manual open/close override (`null` = follow mode default). */
  groupSignal(groupId: string): Signal<boolean | null>;
  /** Signal for an individual thought/tool item's manual open/close override. */
  itemSignal(itemId: string): Signal<boolean | null>;
}

/**
 * Per-key signal map so toggling a group or item updates only that row (O(1))
 * and survives mode switches or list virtualization recycling.
 */
export function createWorkDetailExpansionStore(): WorkDetailExpansionStore {
  const groups = new Map<string, Signal<boolean | null>>();
  const items = new Map<string, Signal<boolean | null>>();

  const getOrCreate = (
    map: Map<string, Signal<boolean | null>>,
    key: string,
  ): Signal<boolean | null> => {
    let sig = map.get(key);
    if (!sig) {
      sig = signal<boolean | null>(null);
      map.set(key, sig);
    }
    return sig;
  };

  return {
    groupSignal: (groupId) => getOrCreate(groups, groupId),
    itemSignal: (itemId) => getOrCreate(items, itemId),
  };
}

// ============================================================================
// Formatting & Extraction Helpers
// ============================================================================

export function formatDurationMs(ms?: number): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return `${mins}m ${rem}s`;
}

export function basenameOf(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

function truncateText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

/** Extracts a quiet single-line preview from the first non-empty line of reasoning markdown. */
export function extractReasoningFirstLine(text: string, maxChars = 110): string | null {
  if (!text) return null;
  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = rawLine
      .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+)/, "")
      .replace(/\*\*(.*?)\*\*/g, "$1")
      .replace(/__(.*?)__/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length > 0) {
      return truncateText(cleaned, maxChars);
    }
  }
  return null;
}

const QUESTION_TOOL_NAMES = new Set([
  "ask_user_question",
  "request_user_input",
  "askuserquestion",
  "requestuserinput",
]);

export function isQuestionTool(tool: ToolCallStreamItem): boolean {
  const name = tool.toolName.trim().toLowerCase();
  if (QUESTION_TOOL_NAMES.has(name)) return true;
  if (tool.detail.kind === "unknown") {
    return QUESTION_TOOL_NAMES.has(tool.detail.rawName.trim().toLowerCase());
  }
  return false;
}

/**
 * Tools that require user visibility regardless of detail level:
 * errors, pending approvals, and active user questions.
 */
export function isAlwaysVisibleTool(tool: ToolCallStreamItem): boolean {
  if (tool.status === "error") return true;
  if (tool.status === "pending") return true;
  if (isQuestionTool(tool) && tool.status !== "done") return true;
  return false;
}

/** Quiet single-row title for an individual tool call (compact vs dense). */
export function formatToolTitle(item: ToolCallStreamItem, dense: boolean): string {
  if (dense && item.summary && item.summary.trim().length > 0) return item.summary;
  const d = item.detail;
  switch (d.kind) {
    case "shell":
      return dense && d.command.trim() ? `Ran ${truncateText(d.command, 80)}` : "Ran command";
    case "edit":
      return d.path ? `Edited ${basenameOf(d.path)}` : "Edited file";
    case "write":
      return d.path ? `Wrote ${basenameOf(d.path)}` : "Wrote file";
    case "read":
      return d.path ? `Read ${basenameOf(d.path)}` : "Read file";
    case "search":
      return dense && d.query.trim() ? `Searched ${truncateText(d.query, 64)}` : "Searched workspace";
    case "fetch":
      return dense && d.url.trim() ? `Fetched ${truncateText(d.url, 64)}` : "Fetched URL";
    case "sub_agent":
      return d.title || "Sub-agent";
    case "worktree_setup":
      return d.step || "Setup worktree";
    case "plain_text":
      return d.label ?? item.toolName;
    case "unknown":
      return d.rawName || item.toolName;
  }
}

/** Active-step live description shown beside the summary in Standard mode while running. */
export function formatActiveToolDetail(item: ToolCallStreamItem): string {
  const d = item.detail;
  switch (d.kind) {
    case "shell": {
      const text = d.description?.trim() || stripShellBoilerplate(d.command);
      return text ? `Running ${truncateText(text, 80)}` : "Running command";
    }
    case "edit":
      return d.path ? `Editing ${basenameOf(d.path)}` : "Editing file";
    case "write":
      return d.path ? `Writing ${basenameOf(d.path)}` : "Writing file";
    case "read":
      return d.path ? `Reading ${basenameOf(d.path)}` : "Reading file";
    case "search":
      return d.query.trim() ? `Searching ${truncateText(d.query, 64)}` : "Searching workspace";
    case "fetch":
      return d.url.trim() ? `Fetching ${truncateText(d.url, 64)}` : "Fetching URL";
    case "sub_agent":
      return d.title ? `Running ${truncateText(d.title, 64)}` : "Running sub-agent";
    case "worktree_setup":
      return d.step ? truncateText(d.step, 64) : "Setting up worktree";
    case "plain_text":
      return d.label || item.summary || item.toolName;
    case "unknown": {
      if (isQuestionTool(item)) return "Waiting for answer";
      const model = describeToolCallRow(item);
      return model.summary ? `${model.displayName} ${truncateText(model.summary, 64)}` : model.displayName;
    }
  }
}

/**
 * Category summary for a list of tool calls, e.g. `"Edited 2 files, ran 3 commands"`.
 * Distinct file paths are deduplicated for edit/write and read categories (matching Ait).
 */
export function summarizeToolCallsOverview(tools: readonly ToolCallStreamItem[]): string {
  const editedPaths = new Set<string>();
  let editedUnnamed = 0;
  let ran = 0;
  const readPaths = new Set<string>();
  let readUnnamed = 0;
  let searched = 0;
  let fetched = 0;
  let subagents = 0;
  let questions = 0;
  let other = 0;

  for (const t of tools) {
    if (isQuestionTool(t)) {
      questions++;
      continue;
    }
    switch (t.detail.kind) {
      case "edit":
      case "write":
        if (t.detail.path) editedPaths.add(t.detail.path);
        else editedUnnamed++;
        break;
      case "shell":
        ran++;
        break;
      case "read":
        if (t.detail.path) readPaths.add(t.detail.path);
        else readUnnamed++;
        break;
      case "search":
        searched++;
        break;
      case "fetch":
        fetched++;
        break;
      case "sub_agent":
        subagents++;
        break;
      default:
        other++;
        break;
    }
  }

  const edited = editedPaths.size + editedUnnamed;
  const read = readPaths.size + readUnnamed;

  const parts: string[] = [];
  if (edited > 0) parts.push(`edited ${edited} ${edited === 1 ? "file" : "files"}`);
  if (ran > 0) parts.push(`ran ${ran} ${ran === 1 ? "command" : "commands"}`);
  if (read > 0) parts.push(`read ${read} ${read === 1 ? "file" : "files"}`);
  if (searched > 0) parts.push(`searched ${searched} ${searched === 1 ? "query" : "queries"}`);
  if (fetched > 0) parts.push(`fetched ${fetched} ${fetched === 1 ? "URL" : "URLs"}`);
  if (subagents > 0) parts.push(`ran ${subagents} ${subagents === 1 ? "sub-agent" : "sub-agents"}`);
  if (questions > 0) parts.push(`asked ${questions} ${questions === 1 ? "question" : "questions"}`);
  if (other > 0) parts.push(`ran ${other} ${other === 1 ? "step" : "steps"}`);

  if (parts.length === 0) {
    return tools.length === 1 ? "1 tool call" : `${tools.length} tool calls`;
  }
  const shown = parts.length > 3 ? [...parts.slice(0, 3), "etc."] : parts;
  const joined = shown.join(", ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

// ============================================================================
// Grouping & Turn Activity State (O(N), mode-independent)
// ============================================================================

/**
 * Merges consecutive `thought` and `tool_call` items within the same `turnId` into one
 * `work_group` row until an assistant reply or another non-process item appears.
 *
 * Mode-independent: switching Compact/Standard/Detailed/Verbose never changes row count or IDs.
 */
export function groupStreamItemsToRows(items: readonly StreamItem[]): readonly TimelineRow[] {
  const rows: TimelineRow[] = [];
  let activeGroup: {
    id: string;
    turnId: string;
    kind: "work_group";
    items: ProcessStreamItem[];
    closedByFollowingItem: boolean;
  } | null = null;

  for (const item of items) {
    if (item.kind === "thought" || item.kind === "tool_call") {
      if (activeGroup && activeGroup.turnId === item.turnId) {
        activeGroup.items.push(item);
      } else {
        if (activeGroup) activeGroup.closedByFollowingItem = true;
        activeGroup = {
          id: `work-group-${item.turnId}-${item.id}`,
          turnId: item.turnId,
          kind: "work_group",
          items: [item],
          closedByFollowingItem: false,
        };
        rows.push(activeGroup);
      }
      continue;
    }

    if (activeGroup) {
      activeGroup.closedByFollowingItem = true;
      activeGroup = null;
    }
    rows.push({
      id: item.id,
      turnId: item.turnId,
      kind: "item",
      item,
    });
  }

  return rows;
}

const tailRowsCache = new WeakMap<readonly StreamItem[], readonly TimelineRow[]>();

/**
 * Incremental variant of `groupStreamItemsToRows` for `(tail, head)` streams: caches grouped
 * `tail` rows by array reference and only folds the small `head` suffix on streaming updates.
 */
export function groupStreamItemsToRowsSplit(
  tail: readonly StreamItem[],
  head: readonly StreamItem[],
): readonly TimelineRow[] {
  if (tail.length === 0) return groupStreamItemsToRows(head);
  let tailRows = tailRowsCache.get(tail);
  if (!tailRows) {
    tailRows = groupStreamItemsToRows(tail);
    tailRowsCache.set(tail, tailRows);
  }
  if (head.length === 0) return tailRows;

  const rows: TimelineRow[] = tailRows.slice();
  const lastTailRow = rows[rows.length - 1];
  let activeGroup: {
    id: string;
    turnId: string;
    kind: "work_group";
    items: ProcessStreamItem[];
    closedByFollowingItem: boolean;
  } | null = null;

  // Clone the trailing open work group on demand so the cached tail row stays immutable.
  if (lastTailRow && lastTailRow.kind === "work_group" && !lastTailRow.closedByFollowingItem) {
    activeGroup = {
      id: lastTailRow.id,
      turnId: lastTailRow.turnId,
      kind: "work_group",
      items: lastTailRow.items.slice(),
      closedByFollowingItem: false,
    };
    rows[rows.length - 1] = activeGroup;
  }

  for (const item of head) {
    if (item.kind === "thought" || item.kind === "tool_call") {
      if (activeGroup && activeGroup.turnId === item.turnId) {
        activeGroup.items.push(item);
      } else {
        if (activeGroup) activeGroup.closedByFollowingItem = true;
        activeGroup = {
          id: `work-group-${item.turnId}-${item.id}`,
          turnId: item.turnId,
          kind: "work_group",
          items: [item],
          closedByFollowingItem: false,
        };
        rows.push(activeGroup);
      }
      continue;
    }

    if (activeGroup) {
      activeGroup.closedByFollowingItem = true;
      activeGroup = null;
    }
    rows.push({
      id: item.id,
      turnId: item.turnId,
      kind: "item",
      item,
    });
  }

  return rows;
}

const tailTurnStartedAtCache = new WeakMap<readonly StreamItem[], number | null>();

/** Finds the latest `user_message` timestamp across `(tail, head)` in O(1) when `tail` is cached. */
export function latestTurnStartedAtSplit(
  tail: readonly StreamItem[],
  head: readonly StreamItem[],
): number | undefined {
  for (let i = head.length - 1; i >= 0; i--) {
    if (head[i]!.kind === "user_message") return head[i]!.createdAt;
  }
  if (tail.length > 0) {
    let cached = tailTurnStartedAtCache.get(tail);
    if (cached === undefined) {
      cached = null;
      for (let i = tail.length - 1; i >= 0; i--) {
        if (tail[i]!.kind === "user_message") {
          cached = tail[i]!.createdAt;
          break;
        }
      }
      tailTurnStartedAtCache.set(tail, cached);
    }
    if (cached !== null) return cached;
  }
  return tail[0]?.createdAt ?? head[0]?.createdAt;
}

export interface TurnActivityState {
  readonly turnId: string;
  readonly isActive: boolean;
  readonly isCompleted: boolean;
  readonly hasError: boolean;
  readonly waitingApproval: boolean;
}

export interface ComputeTurnStatesOptions {
  readonly agentStatus?: AgentStatus;
  readonly hasPendingPermission?: boolean;
  /** Turns the core says still run, also ones a message of the user steered since. */
  readonly runningTurnIds?: readonly string[] | ReadonlySet<string>;
}

const DEFAULT_COMPLETED_TURN: TurnActivityState = {
  turnId: "",
  isActive: false,
  isCompleted: true,
  hasError: false,
  waitingApproval: false,
};

interface MutableTurnAcc {
  hasStreaming: boolean;
  hasRunningTool: boolean;
  hasPendingTool: boolean;
  hasError: boolean;
  hasCompletedFooter: boolean;
  hasQuestionWaiting: boolean;
}

function emptyTurnAcc(): MutableTurnAcc {
  return {
    hasStreaming: false,
    hasRunningTool: false,
    hasPendingTool: false,
    hasError: false,
    hasCompletedFooter: false,
    hasQuestionWaiting: false,
  };
}

function applyItemToTurnAcc(acc: MutableTurnAcc, item: StreamItem): void {
  switch (item.kind) {
    case "thought":
      if (item.streaming) acc.hasStreaming = true;
      break;
    case "assistant_message":
      if (item.streaming) acc.hasStreaming = true;
      if (!item.streaming && (item.completedAt != null || item.outcome != null)) {
        acc.hasCompletedFooter = true;
      }
      if (item.outcome === "failed") acc.hasError = true;
      break;
    case "tool_call":
      if (item.status === "running") acc.hasRunningTool = true;
      if (item.status === "pending") acc.hasPendingTool = true;
      if (item.status === "error") acc.hasError = true;
      if (isQuestionTool(item) && item.status !== "done") acc.hasQuestionWaiting = true;
      break;
    case "notification":
      if (item.level === "error") acc.hasError = true;
      break;
    default:
      break;
  }
}

function toRunningTurnSet(
  ids: readonly string[] | ReadonlySet<string> | undefined,
): ReadonlySet<string> | undefined {
  if (!ids) return undefined;
  if ("size" in ids) return ids.size > 0 ? ids : undefined;
  return ids.length > 0 ? new Set(ids) : undefined;
}

function resolveTurnState(
  turnId: string,
  acc: MutableTurnAcc,
  lastTurnId: string,
  agentWorking: boolean,
  agentWaitingApproval: boolean,
  runningSet: ReadonlySet<string> | undefined,
): TurnActivityState {
  const isLastTurn = turnId === lastTurnId;
  const isActive =
    acc.hasStreaming ||
    acc.hasRunningTool ||
    acc.hasPendingTool ||
    (agentWorking &&
      (Boolean(runningSet?.has(turnId)) || (isLastTurn && !acc.hasCompletedFooter)));
  const waitingApproval =
    acc.hasPendingTool || acc.hasQuestionWaiting || (isLastTurn && agentWaitingApproval);
  return {
    turnId,
    isActive,
    isCompleted: !isActive,
    hasError: acc.hasError,
    waitingApproval,
  };
}

interface TailTurnAccCache {
  readonly accByTurn: ReadonlyMap<string, MutableTurnAcc>;
  readonly lastTurnId: string;
}

const tailTurnAccCache = new WeakMap<readonly StreamItem[], TailTurnAccCache>();

function getTailTurnAcc(tail: readonly StreamItem[]): TailTurnAccCache {
  let cached = tailTurnAccCache.get(tail);
  if (cached) return cached;
  const accByTurn = new Map<string, MutableTurnAcc>();
  let lastTurnId = "";
  for (const item of tail) {
    const turnId = item.turnId;
    lastTurnId = turnId;
    let acc = accByTurn.get(turnId);
    if (!acc) {
      acc = emptyTurnAcc();
      accByTurn.set(turnId, acc);
    }
    applyItemToTurnAcc(acc, item);
  }
  cached = { accByTurn, lastTurnId };
  tailTurnAccCache.set(tail, cached);
  return cached;
}

/**
 * Incremental variant of `computeTurnStates` for `(tail, head)` streams: caches `tail`
 * accumulators by array reference and resolves per-turn state lazily in O(1) on streaming updates.
 */
export function computeTurnStatesSplit(
  tail: readonly StreamItem[],
  head: readonly StreamItem[],
  options: ComputeTurnStatesOptions = {},
): ReadonlyMap<string, TurnActivityState> {
  if (tail.length === 0) return computeTurnStates(head, options);
  const tailCache = getTailTurnAcc(tail);
  const headAcc = new Map<string, MutableTurnAcc>();
  let lastTurnId = tailCache.lastTurnId;

  for (const item of head) {
    const turnId = item.turnId;
    lastTurnId = turnId;
    let acc = headAcc.get(turnId);
    if (!acc) {
      const base = tailCache.accByTurn.get(turnId);
      acc = base ? { ...base } : emptyTurnAcc();
      headAcc.set(turnId, acc);
    }
    applyItemToTurnAcc(acc, item);
  }

  const agentWorking =
    options.agentStatus === "running" ||
    options.agentStatus === "waiting_permission" ||
    Boolean(options.hasPendingPermission);
  const agentWaitingApproval =
    options.agentStatus === "waiting_permission" || Boolean(options.hasPendingPermission);
  const runningSet = toRunningTurnSet(options.runningTurnIds);
  const resolved = new Map<string, TurnActivityState>();

  let extraKeys = 0;
  for (const key of headAcc.keys()) {
    if (!tailCache.accByTurn.has(key)) extraKeys += 1;
  }
  const size = tailCache.accByTurn.size + extraKeys;

  const get = (turnId: string): TurnActivityState | undefined => {
    const hit = resolved.get(turnId);
    if (hit) return hit;
    const acc = headAcc.get(turnId) ?? tailCache.accByTurn.get(turnId);
    if (!acc) return undefined;
    const state = resolveTurnState(
      turnId,
      acc,
      lastTurnId,
      agentWorking,
      agentWaitingApproval,
      runningSet,
    );
    resolved.set(turnId, state);
    return state;
  };

  function* keys(): MapIterator<string> {
    for (const key of tailCache.accByTurn.keys()) yield key;
    for (const key of headAcc.keys()) {
      if (!tailCache.accByTurn.has(key)) yield key;
    }
  }

  function* entries(): MapIterator<[string, TurnActivityState]> {
    for (const key of keys()) yield [key, get(key)!];
  }

  function* values(): MapIterator<TurnActivityState> {
    for (const key of keys()) yield get(key)!;
  }

  const map: ReadonlyMap<string, TurnActivityState> = {
    size,
    get,
    has: (turnId) => headAcc.has(turnId) || tailCache.accByTurn.has(turnId),
    keys,
    values,
    entries,
    [Symbol.iterator]: entries,
    forEach(callbackfn, thisArg) {
      for (const [k, v] of entries()) callbackfn.call(thisArg, v, k, map);
    },
  };
  return map;
}

/** Computes per-turn activity, error, and approval state in a single O(N) pass. */
export function computeTurnStates(
  items: readonly StreamItem[],
  options: ComputeTurnStatesOptions = {},
): ReadonlyMap<string, TurnActivityState> {
  const accByTurn = new Map<string, MutableTurnAcc>();
  let lastTurnId = "";

  for (const item of items) {
    const turnId = item.turnId;
    lastTurnId = turnId;
    let acc = accByTurn.get(turnId);
    if (!acc) {
      acc = emptyTurnAcc();
      accByTurn.set(turnId, acc);
    }
    applyItemToTurnAcc(acc, item);
  }

  const result = new Map<string, TurnActivityState>();
  const agentWorking =
    options.agentStatus === "running" ||
    options.agentStatus === "waiting_permission" ||
    Boolean(options.hasPendingPermission);
  const agentWaitingApproval =
    options.agentStatus === "waiting_permission" || Boolean(options.hasPendingPermission);
  const runningSet = toRunningTurnSet(options.runningTurnIds);

  for (const [turnId, acc] of accByTurn) {
    result.set(
      turnId,
      resolveTurnState(turnId, acc, lastTurnId, agentWorking, agentWaitingApproval, runningSet),
    );
  }

  return result;
}

export function turnStateFor(
  states: ReadonlyMap<string, TurnActivityState> | undefined,
  turnId: string,
): TurnActivityState {
  return states?.get(turnId) ?? { ...DEFAULT_COMPLETED_TURN, turnId };
}

// ============================================================================
// Pure Work-Group Projection (4 levels × running / completed / error / pending)
// ============================================================================

export type ThoughtDisplayMode = "collapsed_no_preview" | "collapsed_preview" | "expanded_full";

export interface WorkGroupProjectionInput {
  readonly items: readonly ProcessStreamItem[];
  readonly level: WorkDetailLevel;
  readonly turnState: TurnActivityState;
  readonly closedByFollowingItem: boolean;
  readonly autoExpandReasoning: boolean;
  readonly manualGroupOpen: boolean | null;
  /** Whether the user opened a step of this group while its steps were shown flat. */
  readonly hasOpenItem?: () => boolean;
}

export interface WorkGroupProjection {
  /** `"collapsible"` renders a summary header row; `"flat"` renders every step directly. */
  readonly presentation: "collapsible" | "flat";
  /** For `"collapsible"`, whether the group body is open. */
  readonly groupExpanded: boolean;
  /** Primary header label (category summary, or thinking label for thought-only groups). */
  readonly headerTitle: string;
  /** Live active-step detail appended in Standard mode while running, else `null`. */
  readonly headerLiveDetail: string | null;
  /** First-line reasoning preview shown on the collapsed header in Standard (or thought-only Detailed), else `null`. */
  readonly headerReasoningPreview: string | null;
  /** Error, pending-approval, or question tools surfaced even while the group is collapsed. */
  readonly surfacedItems: readonly ToolCallStreamItem[];
  /** Whether closing the group puts rows right under its header, where the closing list still is. */
  readonly surfacesOnCollapse: boolean;
  /** Display mode for individual thought rows when rendered. */
  readonly thoughtDisplay: ThoughtDisplayMode;
  /** Whether individual tool rows display detailed arguments/summaries. */
  readonly denseToolTitles: boolean;
  /** Trace status of the group header. */
  readonly status: "running" | "error" | "pending" | undefined;
  /** Formatted combined duration label for the group header. */
  readonly durationLabel: string;
  /** True when the group holds only a single tool call and zero thoughts. */
  readonly isSingleTool: boolean;
  /** True when the group holds only thoughts and zero tool calls. */
  readonly isThoughtOnly: boolean;
}

/**
 * Projects a `work_group` into its exact presentation for any of the four detail levels.
 */
export function projectWorkGroup(input: WorkGroupProjectionInput): WorkGroupProjection {
  const { items, level, turnState, closedByFollowingItem, autoExpandReasoning, manualGroupOpen } =
    input;

  const thoughts: ThoughtStreamItem[] = [];
  const tools: ToolCallStreamItem[] = [];
  let hasStreamingThought = false;
  let hasRunningTool = false;
  let hasErrorTool = false;
  let allToolsPending = true;
  let totalDurationMs = 0;
  let hasAnyDuration = false;
  let latestActiveTool: ToolCallStreamItem | null = null;
  let latestStreamingThought: ThoughtStreamItem | null = null;
  let latestNonBlankThought: ThoughtStreamItem | null = null;

  for (const item of items) {
    if (item.kind === "thought") {
      thoughts.push(item);
      if (item.streaming) {
        hasStreamingThought = true;
        latestStreamingThought = item;
      }
      if (item.text.trim().length > 0) {
        latestNonBlankThought = item;
      }
      if (item.elapsedMs != null && Number.isFinite(item.elapsedMs)) {
        totalDurationMs += item.elapsedMs;
        hasAnyDuration = true;
      }
    } else {
      tools.push(item);
      if (item.status === "running") {
        hasRunningTool = true;
        latestActiveTool = item;
      } else if (item.status === "pending") {
        latestActiveTool = item;
      } else {
        allToolsPending = false;
      }
      if (item.status === "error") hasErrorTool = true;
      if (item.durationMs != null && Number.isFinite(item.durationMs)) {
        totalDurationMs += item.durationMs;
        hasAnyDuration = true;
      }
    }
  }

  const isThoughtOnly = tools.length === 0 && thoughts.length > 0;
  const isSingleTool = tools.length === 1 && thoughts.length === 0;
  const isGroupLive =
    hasStreamingThought || hasRunningTool || (turnState.isActive && !closedByFollowingItem);

  const status: WorkGroupProjection["status"] =
    hasStreamingThought || hasRunningTool
      ? "running"
      : hasErrorTool
        ? "error"
        : tools.length > 0 && allToolsPending
          ? "pending"
          : undefined;

  const durationLabel = hasAnyDuration ? formatDurationMs(totalDurationMs) : "";

  // Presentation: Verbose is always flat; Detailed is flat while the turn is active and
  // collapsible once the turn completes; Compact & Standard are always collapsible.
  const presentation: "collapsible" | "flat" =
    level === "verbose"
      ? "flat"
      : level === "detailed" && turnState.isActive
        ? "flat"
        : "collapsible";

  const effectiveExpandReasoning = effectiveAutoExpandReasoning(level, autoExpandReasoning);

  const groupExpanded =
    presentation === "flat"
      ? true
      : manualGroupOpen !== null
        ? manualGroupOpen
        : (isThoughtOnly && effectiveExpandReasoning) ||
          // What the user is reading stays open as the turn ends and its steps fold up.
          (level === "detailed" && (input.hasOpenItem?.() ?? false));

  const thoughtDisplay: ThoughtDisplayMode =
    effectiveExpandReasoning
      ? "expanded_full"
      : level === "compact"
        ? "collapsed_no_preview"
        : "collapsed_preview";

  const denseToolTitles = level !== "compact";

  // Header title
  let headerTitle: string;
  if (isThoughtOnly) {
    if (hasStreamingThought) {
      headerTitle = "Thinking...";
    } else {
      headerTitle = durationLabel ? `Thought for ${durationLabel}` : "Thought";
    }
  } else {
    headerTitle = summarizeToolCallsOverview(tools);
  }

  // Live step detail (Standard mode only, while group is active)
  let headerLiveDetail: string | null = null;
  if (level === "standard" && isGroupLive && latestActiveTool) {
    headerLiveDetail = formatActiveToolDetail(latestActiveTool);
  } else if (level === "standard" && isGroupLive && !isThoughtOnly && hasStreamingThought) {
    headerLiveDetail = "Thinking...";
  }

  // Collapsed-header reasoning preview:
  // - Compact: NEVER shown
  // - Standard: shown on thought-only groups (streaming or settled) and when currently thinking
  // - Detailed (completed): shown on thought-only groups
  let headerReasoningPreview: string | null = null;
  if (level === "standard") {
    if (hasStreamingThought && !latestActiveTool) {
      const candidate = latestStreamingThought ?? latestNonBlankThought;
      headerReasoningPreview = candidate ? extractReasoningFirstLine(candidate.text) : null;
    } else if (isThoughtOnly && !groupExpanded && latestNonBlankThought) {
      headerReasoningPreview = extractReasoningFirstLine(latestNonBlankThought.text);
    }
  } else if (level === "detailed" && isThoughtOnly && !groupExpanded && latestNonBlankThought) {
    headerReasoningPreview = extractReasoningFirstLine(latestNonBlankThought.text);
  }

  // Errors, pending approvals, and active questions are NEVER hidden inside a collapsed group.
  const surfacedItems: ToolCallStreamItem[] =
    presentation === "collapsible" && !groupExpanded
      ? tools.filter(isAlwaysVisibleTool)
      : [];

  return {
    presentation,
    groupExpanded,
    headerTitle,
    headerLiveDetail,
    headerReasoningPreview,
    surfacedItems,
    surfacesOnCollapse: tools.some(isAlwaysVisibleTool),
    thoughtDisplay,
    denseToolTitles,
    status,
    durationLabel,
    isSingleTool,
    isThoughtOnly,
  };
}
