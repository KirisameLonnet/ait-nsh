// Single declarative registry for tool rows and expanded cards.
// Adding a new Ait tool is a single entry in `AIT_TOOLS` — no scattered `if` chains.
// Row icons follow vendor/ait/apps/mobile/src/utils/tool-call-icon-name.ts and tool-call-icon.ts;
// display names & summaries follow vendor/ait/packages/protocol/src/tool-call-display.ts and
// paseo-tool-presentation/catalog.ts.

import type { ToolCallDetail } from "@/contracts";

import type { ToolCallStreamItem } from "../work-details";
import {
  firstNonEmptyLine,
  isPlainRecord,
  readNonEmptyString,
  safeParseInputRecord,
  stripCwdPrefix,
  stripShellBoilerplate,
  summarizeUnknownToolInput,
  toSummaryText,
} from "./summary";
import {
  formatGenericToolName,
  getAitToolLeafName,
  humanizeToolSegment,
  isAitToolName,
  isQuestionnaireToolName,
  isSpeakToolName,
  normalizeToolName,
  parseMcpToolName,
} from "./tool-name";

/** Icon shown in the leading slot of a tool row (matches original Ait). */
export type ToolRowIconKind =
  | "ait"
  | "square_terminal"
  | "eye"
  | "pencil"
  | "search"
  | "bot"
  | "sparkles"
  | "brain"
  | "mic_vocal"
  | "wrench";

/** Domain icon available for expanded cards (Phase 2). */
export type ToolCardIconKind =
  | ToolRowIconKind
  | "folder"
  | "terminal"
  | "calendar_clock"
  | "globe"
  | "camera"
  | "sticky_note"
  | "server"
  | "shield";

/** Card renderer kind associated with each tool in the registry. */
export type ToolCardKind =
  | "shell"
  | "edit"
  | "write"
  | "read"
  | "search"
  | "fetch"
  | "sub_agent"
  | "worktree_setup"
  | "plain_text"
  | "ait_agent_launch"
  | "ait_agent_list"
  | "ait_workspace"
  | "ait_terminal"
  | "ait_schedule"
  | "ait_browser"
  | "generic";

type ToolInput = Readonly<Record<string, unknown>>;
type AitContextExtractor = (input: ToolInput, targetAgent: string | undefined) => unknown;

export interface AitToolRegistryEntry {
  readonly label: string;
  readonly cardIcon: ToolCardIconKind;
  readonly card: ToolCardKind;
  readonly context?: AitContextExtractor;
  readonly promptField?: string;
}

export interface ToolCallRowModel {
  readonly icon: ToolRowIconKind;
  readonly cardIcon: ToolCardIconKind;
  readonly card: ToolCardKind;
  readonly displayName: string;
  readonly summary?: string;
  readonly isAitTool: boolean;
  readonly aitLeafName?: string;
  readonly mcpServer?: string;
  readonly targetAgentId?: string;
  readonly filePath: string | null;
}

export interface ToolCallRowOptions {
  readonly cwd?: string;
  readonly resolveAgentTitle?: (agentId: string) => string | undefined;
}

// ============================================================================
// Ait MCP Tool Registry (one line per tool; former aliases map cleanly)
// ============================================================================

function isPresent(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "number" && Number.isFinite(value);
}

function field(...keys: string[]): AitContextExtractor {
  return (input) => keys.map((key) => input[key]).find(isPresent);
}

function targetAgent(): AitContextExtractor {
  return (_input, agent) => agent;
}

function fieldOrTargetAgent(...keys: string[]): AitContextExtractor {
  return (input, agent) => keys.map((key) => input[key]).find(isPresent) ?? agent;
}

function baseName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const segments = value.split(/[\\/]/).filter((s) => s.length > 0);
  return segments.length > 0 ? segments[segments.length - 1] : undefined;
}

function workspaceContext(): AitContextExtractor {
  return (input) =>
    [input.title, input.branchName, input.branch, baseName(input.path)].find(isPresent);
}

function viewportContext(): AitContextExtractor {
  return (input) =>
    typeof input.width === "number" && typeof input.height === "number"
      ? `${input.width}×${input.height}`
      : undefined;
}

function browserEntry(
  label: string,
  context?: AitContextExtractor,
  cardIcon: ToolCardIconKind = "globe",
): AitToolRegistryEntry {
  return { label, cardIcon, card: "ait_browser", ...(context ? { context } : {}) };
}

const AIT_TOOLS = {
  // Agents
  agent_create: {
    label: "Create agent",
    cardIcon: "bot",
    card: "ait_agent_launch",
    context: field("title", "initialPrompt"),
    promptField: "initialPrompt",
  },
  agent_prompt: {
    label: "Send message",
    cardIcon: "bot",
    card: "ait_agent_launch",
    context: fieldOrTargetAgent("prompt"),
    promptField: "prompt",
  },
  agent_get: { label: "Check agent", cardIcon: "bot", card: "ait_agent_list", context: targetAgent() },
  agent_activity_read: { label: "Read agent activity", cardIcon: "bot", card: "ait_agent_list", context: targetAgent() },
  agent_wait: { label: "Wait for agent", cardIcon: "bot", card: "ait_agent_list", context: targetAgent() },
  agent_list: { label: "List agents", cardIcon: "bot", card: "ait_agent_list" },
  agent_update: { label: "Update agent", cardIcon: "bot", card: "ait_agent_list", context: fieldOrTargetAgent("title", "name") },
  agent_mode_set: { label: "Set agent mode", cardIcon: "shield", card: "generic", context: field("modeId") },
  agent_cancel: { label: "Cancel agent", cardIcon: "bot", card: "generic", context: targetAgent() },
  agent_archive: { label: "Archive agent", cardIcon: "bot", card: "generic", context: targetAgent() },
  kill_agent: { label: "Kill agent", cardIcon: "bot", card: "generic", context: targetAgent() },
  permission_list: { label: "List permissions", cardIcon: "shield", card: "generic" },
  permission_respond: { label: "Respond to permission", cardIcon: "shield", card: "generic", context: targetAgent() },

  // Hosts
  host_list: { label: "List hosts", cardIcon: "server", card: "generic" },

  // Workspaces & scripts
  workspace_create: { label: "Create workspace", cardIcon: "folder", card: "ait_workspace", context: workspaceContext() },
  workspace_list: { label: "List workspaces", cardIcon: "folder", card: "ait_workspace" },
  workspace_rename: { label: "Rename workspace", cardIcon: "folder", card: "ait_workspace", context: field("title") },
  workspace_archive: { label: "Archive workspace", cardIcon: "folder", card: "ait_workspace", context: field("workspaceId") },
  script_list: { label: "List scripts", cardIcon: "terminal", card: "ait_workspace" },
  script_start: { label: "Start script", cardIcon: "terminal", card: "ait_workspace", context: field("scriptName") },
  script_stop: { label: "Stop script", cardIcon: "terminal", card: "ait_workspace", context: field("scriptName") },
  script_run_get: { label: "Check script run", cardIcon: "terminal", card: "ait_workspace", context: field("scriptName", "runId") },
  script_run_wait: { label: "Wait for script", cardIcon: "terminal", card: "ait_workspace", context: field("runId") },

  // Notepad
  notepad_read: { label: "Read notepad", cardIcon: "sticky_note", card: "generic" },
  notepad_write: { label: "Write notepad", cardIcon: "sticky_note", card: "generic", context: field("text") },

  // Terminals
  terminal_create: { label: "Create terminal", cardIcon: "terminal", card: "ait_terminal", context: field("name", "command") },
  terminal_list: { label: "List terminals", cardIcon: "terminal", card: "ait_terminal" },
  terminal_capture: { label: "Read terminal", cardIcon: "terminal", card: "ait_terminal", context: field("terminalId") },
  terminal_send: { label: "Send keys", cardIcon: "terminal", card: "ait_terminal", context: field("keys") },
  terminal_kill: { label: "Kill terminal", cardIcon: "terminal", card: "ait_terminal", context: field("terminalId") },

  // Schedules & heartbeats
  schedule_create: { label: "Create schedule", cardIcon: "calendar_clock", card: "ait_schedule", context: field("name", "cron"), promptField: "prompt" },
  heartbeat_create: { label: "Create heartbeat", cardIcon: "calendar_clock", card: "ait_schedule", context: field("name", "cron"), promptField: "prompt" },
  schedule_update: { label: "Update schedule", cardIcon: "calendar_clock", card: "ait_schedule", context: field("name", "scheduleId", "id"), promptField: "prompt" },
  schedule_list: { label: "List schedules", cardIcon: "calendar_clock", card: "ait_schedule" },
  schedule_get: { label: "Inspect schedule", cardIcon: "calendar_clock", card: "ait_schedule", context: field("scheduleId", "id") },
  schedule_log_read: { label: "Read schedule logs", cardIcon: "calendar_clock", card: "ait_schedule", context: field("scheduleId", "id") },
  schedule_run: { label: "Run schedule", cardIcon: "calendar_clock", card: "ait_schedule", context: field("scheduleId", "id") },
  schedule_pause: { label: "Pause schedule", cardIcon: "calendar_clock", card: "ait_schedule", context: field("scheduleId", "id") },
  schedule_resume: { label: "Resume schedule", cardIcon: "calendar_clock", card: "ait_schedule", context: field("scheduleId", "id") },
  schedule_delete: { label: "Delete schedule", cardIcon: "calendar_clock", card: "ait_schedule", context: field("scheduleId", "id") },
  heartbeat_list: { label: "List heartbeats", cardIcon: "calendar_clock", card: "ait_schedule" },
  heartbeat_delete: { label: "Delete heartbeat", cardIcon: "calendar_clock", card: "ait_schedule", context: field("heartbeatId", "id") },

  // Providers
  provider_list: { label: "List providers", cardIcon: "sparkles", card: "generic" },
  provider_model_list: { label: "List models", cardIcon: "sparkles", card: "generic", context: field("provider") },
  profile_list: { label: "List profiles", cardIcon: "sparkles", card: "generic" },
  provider_get: { label: "Inspect provider", cardIcon: "sparkles", card: "generic", context: field("provider") },
  provider_usage_get: { label: "Check provider usage", cardIcon: "sparkles", card: "generic", context: field("provider") },

  // Browser
  browser_list_hosts: browserEntry("List browser windows"),
  browser_list_tabs: browserEntry("List browser tabs"),
  browser_new_tab: browserEntry("Open browser tab", field("url")),
  browser_close_tab: browserEntry("Close browser tab", field("browserId")),
  browser_navigate: browserEntry("Navigate", field("url")),
  browser_back: browserEntry("Go back"),
  browser_forward: browserEntry("Go forward"),
  browser_reload: browserEntry("Reload page"),
  browser_snapshot: browserEntry("Snapshot page"),
  browser_screenshot: browserEntry("Take screenshot", undefined, "camera"),
  browser_click: browserEntry("Click element", field("ref")),
  browser_hover: browserEntry("Hover element", field("ref")),
  browser_drag: browserEntry("Drag element", field("sourceRef")),
  browser_fill: browserEntry("Fill field", field("ref")),
  browser_select: browserEntry("Select option", field("value", "ref")),
  browser_type: browserEntry("Type text", field("text")),
  browser_keypress: browserEntry("Press key", field("key")),
  browser_upload: browserEntry("Upload files", field("filePaths")),
  browser_wait: browserEntry("Wait for page", field("text", "url")),
  browser_scroll: browserEntry("Scroll page"),
  browser_resize: browserEntry("Resize browser", viewportContext()),
  browser_logs: browserEntry("Read browser logs"),
  browser_evaluate: browserEntry("Run JavaScript", field("function")),
} satisfies Record<string, AitToolRegistryEntry>;

const FORMER_AIT_NAMES: Readonly<Record<string, keyof typeof AIT_TOOLS>> = {
  create_agent: "agent_create",
  send_agent_prompt: "agent_prompt",
  get_agent_status: "agent_get",
  get_agent_activity: "agent_activity_read",
  wait_for_agent: "agent_wait",
  list_agents: "agent_list",
  update_agent: "agent_update",
  set_agent_mode: "agent_mode_set",
  cancel_agent: "agent_cancel",
  archive_agent: "agent_archive",
  list_pending_permissions: "permission_list",
  respond_to_permission: "permission_respond",
  create_workspace: "workspace_create",
  list_workspaces: "workspace_list",
  rename_workspace: "workspace_rename",
  archive_workspace: "workspace_archive",
  list_workspace_scripts: "script_list",
  start_workspace_script: "script_start",
  stop_workspace_script: "script_stop",
  get_workspace_script_run: "script_run_get",
  wait_for_workspace_script: "script_run_wait",
  create_terminal: "terminal_create",
  list_terminals: "terminal_list",
  capture_terminal: "terminal_capture",
  send_terminal_keys: "terminal_send",
  kill_terminal: "terminal_kill",
  create_schedule: "schedule_create",
  create_heartbeat: "heartbeat_create",
  update_schedule: "schedule_update",
  list_schedules: "schedule_list",
  inspect_schedule: "schedule_get",
  schedule_logs: "schedule_log_read",
  run_schedule_once: "schedule_run",
  pause_schedule: "schedule_pause",
  resume_schedule: "schedule_resume",
  delete_schedule: "schedule_delete",
  delete_heartbeat: "heartbeat_delete",
  list_providers: "provider_list",
  list_models: "provider_model_list",
  list_profiles: "profile_list",
  inspect_provider: "provider_get",
};

export function lookupAitToolEntry(leafName: string): AitToolRegistryEntry | undefined {
  if (Object.prototype.hasOwnProperty.call(AIT_TOOLS, leafName)) {
    return AIT_TOOLS[leafName as keyof typeof AIT_TOOLS];
  }
  const canonical = FORMER_AIT_NAMES[leafName];
  return canonical ? AIT_TOOLS[canonical] : undefined;
}

// ============================================================================
// Built-in Detail Kind Mapping
// ============================================================================

const DETAIL_KIND_ICON: Readonly<Record<ToolCallDetail["kind"], ToolRowIconKind>> = {
  shell: "square_terminal",
  read: "eye",
  edit: "pencil",
  write: "pencil",
  search: "search",
  fetch: "search",
  worktree_setup: "square_terminal",
  sub_agent: "bot",
  plain_text: "wrench",
  unknown: "wrench",
};

const VALID_PLAIN_TEXT_ICONS: ReadonlySet<ToolRowIconKind> = new Set([
  "square_terminal",
  "eye",
  "pencil",
  "search",
  "bot",
  "sparkles",
  "brain",
  "mic_vocal",
  "wrench",
]);

function resolvePlainTextIcon(icon?: string): ToolRowIconKind | undefined {
  if (!icon) return undefined;
  const normalized = icon.trim().toLowerCase() as ToolRowIconKind;
  return VALID_PLAIN_TEXT_ICONS.has(normalized) ? normalized : undefined;
}

export function resolveToolRowIcon(toolName: string, detail?: ToolCallDetail): ToolRowIconKind {
  const lowerName = normalizeToolName(toolName);

  if (detail?.kind === "plain_text") {
    const explicit = resolvePlainTextIcon(detail.icon);
    if (explicit) return explicit;
  }

  if (lowerName === "thinking" && (!detail || detail.kind === "unknown")) {
    return "brain";
  }
  if (isSpeakToolName(lowerName)) {
    return "mic_vocal";
  }
  if (isAitToolName(lowerName)) {
    return "ait";
  }
  if (lowerName === "task") {
    return "bot";
  }

  if (detail) {
    return DETAIL_KIND_ICON[detail.kind] ?? "wrench";
  }
  return "wrench";
}

function formatAitContext(value: unknown): string | undefined {
  if (typeof value === "string") return toSummaryText(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) {
    const [first, ...rest] = value;
    const head = typeof first === "string" ? toSummaryText(first) : undefined;
    if (!head) return undefined;
    return rest.length > 0 ? `${head} +${rest.length}` : head;
  }
  return undefined;
}

function withHostPrefix(
  summary: string | undefined,
  input: Readonly<Record<string, unknown>>,
): string | undefined {
  const hostId = readNonEmptyString(input.hostId)?.trim();
  if (!hostId) return summary;
  return toSummaryText(summary ? `on ${hostId} · ${summary}` : `on ${hostId}`);
}

function extractUnknownInput(detail: ToolCallDetail): unknown {
  if (detail.kind !== "unknown") return undefined;
  if (!isPlainRecord(detail.fields)) return undefined;
  if ("input" in detail.fields) return detail.fields.input;
  // Some fixtures place keys directly on `fields` instead of nested under `fields.input`.
  return detail.fields;
}

function extractUnknownOutput(detail: ToolCallDetail): unknown {
  if (detail.kind !== "unknown") return undefined;
  if (!isPlainRecord(detail.fields)) return undefined;
  return detail.fields.output;
}

function extractTargetAgentId(
  input: Readonly<Record<string, unknown>>,
  output: unknown,
): string | undefined {
  const fromInput = readNonEmptyString(input.agentId);
  if (fromInput) return fromInput;
  const outRec = safeParseInputRecord(output);
  const fromOut = readNonEmptyString(outRec.agentId);
  if (fromOut) return fromOut;
  if (isPlainRecord(outRec.agent)) {
    return readNonEmptyString(outRec.agent.id);
  }
  return undefined;
}

function questionnaireSummary(input: unknown): string | undefined {
  const rec = safeParseInputRecord(input);
  const candidates = Array.isArray(rec.steps)
    ? rec.steps
    : Array.isArray(rec.questions)
      ? rec.questions
      : null;
  if (!candidates) return undefined;
  for (const step of candidates) {
    if (isPlainRecord(step)) {
      const q = readNonEmptyString(step.question);
      if (q) return toSummaryText(q);
    }
  }
  return undefined;
}

function toolFilePath(detail: ToolCallDetail): string | null {
  if (detail.kind === "read" || detail.kind === "edit" || detail.kind === "write") {
    return detail.path ? detail.path : null;
  }
  return null;
}

/**
 * Pure presentation model for one tool call row: icon, display name, clean summary,
 * and card metadata for expansion. Never throws on missing fields, huge payloads, or bad JSON.
 */
export function describeToolCallRow(
  item: ToolCallStreamItem,
  options: ToolCallRowOptions = {},
): ToolCallRowModel {
  const detail = item.detail;
  const effectiveName =
    item.toolName.trim() || (detail.kind === "unknown" ? detail.rawName.trim() : "") || detail.kind;
  const lowerName = normalizeToolName(effectiveName);
  const icon = resolveToolRowIcon(effectiveName, detail);
  const filePath = toolFilePath(detail);

  // 1. Ait MCP tools (mcp__ait__*, ait.*)
  const aitLeaf = isAitToolName(effectiveName) ? getAitToolLeafName(effectiveName) : null;
  if (aitLeaf) {
    const entry = lookupAitToolEntry(aitLeaf);
    const rawInput = extractUnknownInput(detail);
    const inputRec = safeParseInputRecord(rawInput);
    const rawOutput = extractUnknownOutput(detail);
    const targetAgentId = extractTargetAgentId(inputRec, rawOutput);
    const resolvedTitle = targetAgentId
      ? (options.resolveAgentTitle?.(targetAgentId) ?? readNonEmptyString(inputRec.title))
      : undefined;
    const targetLabel = resolvedTitle ?? targetAgentId;

    if (entry) {
      const rawCtx = entry.context?.(inputRec, targetLabel);
      const summary = withHostPrefix(formatAitContext(rawCtx), inputRec);
      return {
        icon: "ait",
        cardIcon: entry.cardIcon,
        card: entry.card,
        displayName: entry.label,
        ...(summary ? { summary } : {}),
        isAitTool: true,
        aitLeafName: aitLeaf,
        ...(targetAgentId ? { targetAgentId } : {}),
        filePath,
      };
    }

    const fallbackSummary = withHostPrefix(summarizeUnknownToolInput(rawInput), inputRec);
    return {
      icon: "ait",
      cardIcon: "ait",
      card: "generic",
      displayName: humanizeToolSegment(aitLeaf) || "Ait tool",
      ...(fallbackSummary ? { summary: fallbackSummary } : {}),
      isAitTool: true,
      aitLeafName: aitLeaf,
      ...(targetAgentId ? { targetAgentId } : {}),
      filePath,
    };
  }

  // 2. Canonical typed details
  switch (detail.kind) {
    case "shell": {
      const desc = readNonEmptyString(detail.description);
      const cleanedCmd = detail.command.trim() ? stripShellBoilerplate(detail.command) : "";
      const summary = desc
        ? toSummaryText(firstNonEmptyLine(desc))
        : cleanedCmd
          ? toSummaryText(firstNonEmptyLine(cleanedCmd))
          : item.summary
            ? toSummaryText(stripShellBoilerplate(item.summary))
            : undefined;
      return {
        icon,
        cardIcon: "square_terminal",
        card: "shell",
        displayName: "Shell",
        ...(summary ? { summary } : {}),
        isAitTool: false,
        filePath: null,
      };
    }
    case "read": {
      const summary = detail.path ? toSummaryText(stripCwdPrefix(detail.path, options.cwd)) : undefined;
      return {
        icon,
        cardIcon: "eye",
        card: "read",
        displayName: "Read",
        ...(summary ? { summary } : {}),
        isAitTool: false,
        filePath,
      };
    }
    case "edit": {
      const summary = detail.path ? toSummaryText(stripCwdPrefix(detail.path, options.cwd)) : undefined;
      return {
        icon,
        cardIcon: "pencil",
        card: "edit",
        displayName: "Edit",
        ...(summary ? { summary } : {}),
        isAitTool: false,
        filePath,
      };
    }
    case "write": {
      const summary = detail.path ? toSummaryText(stripCwdPrefix(detail.path, options.cwd)) : undefined;
      return {
        icon,
        cardIcon: "pencil",
        card: "write",
        displayName: "Write",
        ...(summary ? { summary } : {}),
        isAitTool: false,
        filePath,
      };
    }
    case "search": {
      const summary = detail.query ? toSummaryText(detail.query) : undefined;
      return {
        icon,
        cardIcon: "search",
        card: "search",
        displayName: "Search",
        ...(summary ? { summary } : {}),
        isAitTool: false,
        filePath: null,
      };
    }
    case "fetch": {
      const summary = detail.url ? toSummaryText(detail.url) : undefined;
      return {
        icon,
        cardIcon: "globe",
        card: "fetch",
        displayName: "Fetch",
        ...(summary ? { summary } : {}),
        isAitTool: false,
        filePath: null,
      };
    }
    case "worktree_setup": {
      const summary = toSummaryText(detail.branch || detail.step || "");
      return {
        icon,
        cardIcon: "square_terminal",
        card: "worktree_setup",
        displayName: "Worktree setup",
        ...(summary ? { summary } : {}),
        isAitTool: false,
        filePath: null,
      };
    }
    case "sub_agent": {
      const displayName = readNonEmptyString(detail.subAgentType) ?? "Task";
      const summary = toSummaryText(detail.title || "");
      return {
        icon,
        cardIcon: "bot",
        card: "sub_agent",
        displayName,
        ...(summary ? { summary } : {}),
        isAitTool: false,
        filePath: null,
      };
    }
    case "plain_text": {
      const displayName =
        lowerName === "terminal"
          ? "Terminal"
          : lowerName === "plan"
            ? "Plan"
            : formatGenericToolName(effectiveName);
      const summary = toSummaryText(detail.label || "");
      return {
        icon,
        cardIcon: icon,
        card: "plain_text",
        displayName,
        ...(summary ? { summary } : {}),
        isAitTool: false,
        filePath: null,
      };
    }
    case "unknown": {
      const rawInput = extractUnknownInput(detail);
      if (isQuestionnaireToolName(lowerName)) {
        const summary = questionnaireSummary(rawInput);
        return {
          icon,
          cardIcon: "wrench",
          card: "generic",
          displayName: "Ask user",
          ...(summary ? { summary } : {}),
          isAitTool: false,
          filePath: null,
        };
      }
      if (lowerName === "thinking") {
        return {
          icon: "brain",
          cardIcon: "brain",
          card: "generic",
          displayName: "Thinking",
          isAitTool: false,
          filePath: null,
        };
      }
      if (lowerName === "task") {
        const summary = summarizeUnknownToolInput(rawInput, { preferDescription: true });
        return {
          icon: "bot",
          cardIcon: "bot",
          card: "generic",
          displayName: "Task",
          ...(summary ? { summary } : {}),
          isAitTool: false,
          filePath: null,
        };
      }
      if (lowerName === "terminal") {
        const summary = summarizeUnknownToolInput(rawInput);
        return {
          icon,
          cardIcon: "terminal",
          card: "generic",
          displayName: "Terminal",
          ...(summary ? { summary } : {}),
          isAitTool: false,
          filePath: null,
        };
      }

      const mcp = parseMcpToolName(effectiveName);
      const displayName = formatGenericToolName(effectiveName);
      const summary = summarizeUnknownToolInput(rawInput);
      return {
        icon,
        cardIcon: icon,
        card: "generic",
        displayName,
        ...(summary ? { summary } : {}),
        isAitTool: false,
        ...(mcp ? { mcpServer: mcp.server } : {}),
        filePath: null,
      };
    }
  }
}
