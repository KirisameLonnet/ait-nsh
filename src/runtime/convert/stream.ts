// Timeline rows and permissions of the core as UI models. A converted row is cached by the row
// object, which the core's patches keep for every row that did not change.

import type { PermissionView, TimelineRow, ToolCallView } from "ait-client-core";

import type {
  PermissionActionOption,
  PermissionRequest,
  RewindScope,
  StreamItem,
  ToolCallDetail,
  ToolCallStatus,
} from "../../contracts/models";
import type { AgentStreamState } from "../../contracts/stores";
import { list, num, obj, str } from "../wire";

export function toToolStatus(status: ToolCallView["status"]): ToolCallStatus {
  return status === "completed" ? "done" : status === "running" ? "running" : "error";
}

/** The protocol's detail (`type`) as the contract's (`kind`). */
export function toToolDetail(
  detail: Record<string, unknown>,
  call?: { name: string; error?: string | null },
): ToolCallDetail {
  const d = detail;
  const text = (name: string) => str(d[name]) ?? "";
  switch (d.type) {
    case "shell":
      return { kind: "shell", command: text("command"), cwd: str(d.cwd), output: str(d.output), exitCode: num(d.exitCode) };
    case "edit":
      return {
        kind: "edit",
        path: text("filePath"),
        oldText: str(d.oldString),
        newText: str(d.newString),
        patch: str(d.unifiedDiff),
      };
    case "write":
      return { kind: "write", path: text("filePath"), content: text("content") };
    case "read": {
      const offset = num(d.offset);
      const limit = num(d.limit);
      return {
        kind: "read",
        path: text("filePath"),
        content: text("content"),
        lineStart: offset,
        lineEnd: offset !== undefined && limit !== undefined ? offset + limit - 1 : undefined,
      };
    }
    case "search": {
      const tool = text("toolName");
      return {
        kind: "search",
        mode: tool === "web_search" || d.webResults ? "web" : tool === "glob" ? "glob" : "grep",
        query: text("query"),
        matches: [
          ...list(d.filePaths).map((path) => ({ path: String(path) })),
          ...list(d.webResults).map((one) => ({ url: str(obj(one).url), title: str(obj(one).title) })),
          ...list(d.annotations).map((one) => ({ snippet: typeof one === "string" ? one : JSON.stringify(one) })),
        ],
      };
    }
    case "fetch":
      return { kind: "fetch", url: text("url"), statusCode: num(d.code), excerpt: str(d.result) };
    case "sub_agent":
      return {
        kind: "sub_agent",
        subagentId: str(d.childSessionId),
        title: str(d.description) ?? str(d.subAgentType) ?? "Subagent",
        activities: list(d.actions).map((one) => ({
          tool: str(obj(one).toolName) ?? "",
          summary: str(obj(one).summary) ?? "",
        })),
      };
    case "worktree_setup": {
      const last = obj(list(d.commands).at(-1));
      return { kind: "worktree_setup", step: str(last.command) ?? "", branch: str(d.branchName), output: str(d.log) };
    }
    case "plain_text":
      return { kind: "plain_text", label: str(d.label), text: text("text") };
    case "plan":
      return { kind: "plain_text", text: text("text") };
    default:
      return {
        kind: "unknown",
        rawName: call?.name ?? String(d.type),
        fields: { input: d.input, output: d.output ?? call?.error ?? undefined },
      };
  }
}

const cache = new WeakMap<TimelineRow, StreamItem | null>();

function convert(row: TimelineRow): StreamItem | null {
  const base = { id: row.id, turnId: row.turnId ?? "", createdAt: row.atMs };
  const body = row.body;
  switch (body.kind) {
    case "user_message":
      return {
        ...base,
        kind: "user_message",
        text: body.text,
        clientMessageId: body.messageId ?? undefined,
        optimistic: body.delivery !== "delivered" || undefined,
        sourceLabel: body.origin ?? undefined,
        rewindScopes: body.rewindModes as RewindScope[],
      };
    case "assistant_message":
      return { ...base, kind: "assistant_message", markdown: body.text, streaming: body.streaming };
    case "thought":
      return {
        ...base,
        kind: "thought",
        text: body.text,
        streaming: body.streaming,
        elapsedMs: body.durationMs ?? undefined,
      };
    case "tool_call":
      return {
        ...base,
        kind: "tool_call",
        source: "agent",
        toolName: body.call.name,
        summary: body.call.summary || undefined,
        status: toToolStatus(body.call.status),
        detail: toToolDetail(body.call.detail, body.call),
      };
    case "todo_list":
      return {
        ...base,
        kind: "todo_list",
        items: body.items.map((item, index) => ({ id: `${row.id}:${index}`, text: item.text, status: item.status })),
      };
    case "notification":
      return {
        ...base,
        kind: "notification",
        level: body.level === "warning" || body.level === "error" || body.level === "success" ? body.level : "info",
        title: body.message,
      };
    case "error":
      return { ...base, kind: "notification", level: "error", title: body.message };
    case "compaction":
      return { ...base, kind: "compaction", tokensBefore: body.preTokens ?? undefined };
    case "voice": {
      const wire = obj(body.wire);
      return {
        ...base,
        kind: "voice",
        direction: wire.role === "assistant" || wire.direction === "assistant" ? "assistant" : "user",
        durationMs: num(wire.durationMs) ?? 0,
        transcript: str(wire.transcript) ?? str(wire.text),
        status: "done",
      };
    }
    case "plugin": {
      const wire = obj(body.wire);
      return {
        ...base,
        kind: "plugin",
        pluginId: str(wire.pluginId) ?? "",
        title: str(wire.title) ?? str(wire.pluginId) ?? "Plugin",
        subtitle: str(wire.subtitle),
        payload: wire,
      };
    }
    // Shown as part of the turn's last answer, or not at all: the adapter asks for `detailed`.
    case "turn_footer":
    case "tool_group":
      return null;
  }
}

function cached(row: TimelineRow): StreamItem | null {
  let item = cache.get(row);
  if (item === undefined) {
    item = convert(row);
    cache.set(row, item);
  }
  return item;
}

/** An answer with its turn's footer, cached by both rows. */
const footed = new WeakMap<StreamItem, { footer: TimelineRow; item: StreamItem }>();

function withFooter(item: StreamItem, footer: TimelineRow): StreamItem {
  if (item.kind !== "assistant_message" || footer.body.kind !== "turn_footer") return item;
  const hit = footed.get(item);
  if (hit?.footer === footer) return hit.item;
  const { startedAtMs, endedAtMs, outcome } = footer.body;
  const next: StreamItem = {
    ...item,
    completedAt: endedAtMs ?? undefined,
    elapsedMs: startedAtMs != null && endedAtMs != null ? endedAtMs - startedAtMs : undefined,
    outcome: outcome ?? undefined,
  };
  footed.set(item, { footer, item: next });
  return next;
}

export function toStreamState(snapshot: {
  rows: readonly TimelineRow[];
  hasOlder: boolean;
  loadingOlder: boolean;
  hasNewer?: boolean;
  phase: NonNullable<AgentStreamState["phase"]>;
  error: { message: string } | null;
}): AgentStreamState {
  const tail: StreamItem[] = [];
  const head: StreamItem[] = [];
  let last: { list: StreamItem[]; index: number; turnId: string } | undefined;
  for (const row of snapshot.rows) {
    if (row.body.kind === "turn_footer") {
      if (last && last.turnId === (row.turnId ?? "")) {
        last.list[last.index] = withFooter(last.list[last.index]!, row);
      }
      continue;
    }
    const item = cached(row);
    if (!item) continue;
    const into = row.lane === "head" ? head : tail;
    into.push(item);
    if (item.kind === "assistant_message") last = { list: into, index: into.length - 1, turnId: item.turnId };
  }
  return {
    tail,
    head,
    hasOlder: snapshot.hasOlder,
    loadingOlder: snapshot.loadingOlder,
    hasNewer: snapshot.hasNewer,
    phase: snapshot.phase,
    error: snapshot.error?.message,
  };
}

const COMMAND_KEYS = ["command", "cwd", "threadId", "turnId", "itemId"];

/** What the user is asked to approve. Arguments no detail describes show raw, so none are hidden. */
function approvalDetail(view: PermissionView, wire: Record<string, unknown>) {
  const input = obj(wire.input);
  const command = str(input.command);
  if (
    wire.name === "commandExecution" &&
    command !== undefined &&
    Object.keys(input).every((key) => COMMAND_KEYS.includes(key))
  ) {
    return { type: "shell", command, cwd: str(input.cwd) };
  }
  return view.detail ?? { type: "unknown", input: wire.input ?? null, output: null };
}

export function toPermission(view: PermissionView, agentKey: string): PermissionRequest {
  const wire = obj(view.wire);
  const detail = toToolDetail(approvalDetail(view, wire), { name: view.title });
  const kind =
    view.kind === "tool" && detail?.kind === "shell"
      ? "commandExecution"
      : view.kind === "plan" || view.kind === "question"
        ? view.kind
        : "tool";
  const options: PermissionActionOption[] = view.actions.map((action) => ({
    id: action.id,
    label: action.label,
    emphasis: action.variant === "primary" ? "primary" : action.variant === "danger" ? "destructive" : "outline",
    payload: { actionId: action.id },
  }));
  const metadata = obj(wire.metadata);
  const reason = [view.description, str(metadata.decisionReason)].filter((one) => one).join("\n");
  return {
    id: view.requestId,
    agentId: agentKey,
    kind,
    title: view.title,
    reason: reason || undefined,
    bypassSafetyCheck: metadata.bypassSafetyCheck === true,
    createdAt: num(wire.createdAt) ?? 0,
    cwd: detail?.kind === "shell" ? detail.cwd : undefined,
    toolDetail: detail,
    planMarkdown: view.planText ?? undefined,
    questions: view.kind === "question" ? toQuestions(wire) : undefined,
    options,
    phase: view.phase,
    error: view.error?.message,
  };
}

/** The questions of a permission's `input.questions`; values are option indexes. */
function toQuestions(wire: Record<string, unknown>): PermissionRequest["questions"] {
  return list(obj(wire.input).questions).map((raw, at) => {
    const question = obj(raw);
    const header = str(question.header) ?? str(question.question) ?? `Question ${at + 1}`;
    const options = list(question.options).map((option, index) => ({
      value: String(index),
      label: str(obj(option).label) ?? String(option),
      description: str(obj(option).description),
    }));
    return {
      id: String(at),
      title: str(question.question) ?? header,
      multiple: question.multiSelect === true,
      required: question.allowEmpty !== true,
      allowFreeText: question.allowOther !== false,
      freeTextPlaceholder: str(question.placeholder),
      options,
    };
  });
}

