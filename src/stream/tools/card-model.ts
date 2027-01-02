// Pure data models for expanded tool cards (generic 3-section cards & dedicated Ait cards).
// Decomposes nested objects and MCP JSON envelopes into clean readable key-value rows;
// never dumps raw JSON directly (raw payload is exposed separately for the on-demand "Raw" toggle).

import type { Agent, AgentStatus, ToolCallDetail } from "@/contracts";

import type { ToolCallStreamItem } from "../work-details";
import { lookupAitToolEntry, type ToolCallRowModel } from "./registry";
import { isPlainRecord, readNonEmptyString, safeParseInputRecord } from "./summary";

export interface CardFieldRow {
  readonly key: string;
  readonly label: string;
  readonly value: string;
  readonly mono: boolean;
}

export interface CardProseBlock {
  readonly label?: string;
  readonly text: string;
}

export interface CardCodeBlock {
  readonly label?: string;
  readonly text: string;
  readonly language?: string;
}

export interface CardSection {
  readonly title: "Prompt" | "Details" | "Result";
  readonly prose: readonly CardProseBlock[];
  readonly fields: readonly CardFieldRow[];
  readonly codeBlocks: readonly CardCodeBlock[];
}

export interface GenericCardModel {
  readonly sections: readonly CardSection[];
  readonly images: readonly string[];
  readonly rawJson: string | null;
}

export interface AgentLaunchCardModel {
  readonly targetAgentId?: string;
  readonly targetServerId?: string;
  readonly title: string;
  readonly providerId?: string;
  readonly providerLabel?: string;
  readonly modelLabel?: string;
  readonly status?: AgentStatus | string;
  readonly prompt?: string;
  readonly details: readonly CardFieldRow[];
  readonly resultProse?: string;
  readonly resultFields: readonly CardFieldRow[];
  readonly rawJson: string | null;
}

export interface AgentListCardEntry {
  readonly id?: string;
  readonly serverId?: string;
  readonly title: string;
  readonly providerId?: string;
  readonly modelLabel?: string;
  readonly status?: AgentStatus | string;
}

export interface AgentListCardModel {
  readonly agents: readonly AgentListCardEntry[];
  readonly activities: readonly string[];
  readonly details: readonly CardFieldRow[];
  readonly resultFields: readonly CardFieldRow[];
  readonly rawJson: string | null;
}

export interface WorkspaceCardModel {
  readonly heading: string;
  readonly fields: readonly CardFieldRow[];
  readonly resultFields: readonly CardFieldRow[];
  readonly rawJson: string | null;
}

export interface TerminalCardModel {
  readonly heading: string;
  readonly fields: readonly CardFieldRow[];
  readonly outputText?: string;
  readonly rawJson: string | null;
}

export interface ScheduleCardModel {
  readonly heading: string;
  readonly fields: readonly CardFieldRow[];
  readonly prompt?: string;
  readonly resultFields: readonly CardFieldRow[];
  readonly rawJson: string | null;
}

export interface BrowserCardModel {
  readonly heading: string;
  readonly fields: readonly CardFieldRow[];
  readonly images: readonly string[];
  readonly outputText?: string;
  readonly rawJson: string | null;
}

// ============================================================================
// Field labels, monospace rules, MCP unwrapping & nested decomposition
// ============================================================================

const FIELD_LABELS: Readonly<Record<string, string>> = {
  agentId: "Agent",
  archivedAgentIds: "Archived agents",
  baseBranch: "Base branch",
  branchName: "Branch",
  branch: "Branch",
  browserId: "Browser tab",
  clearExpires: "Clear expiry",
  currentModeId: "Mode",
  cwd: "Directory",
  deltaX: "Delta X",
  deltaY: "Delta Y",
  doubleClick: "Double click",
  expiresIn: "Expires in",
  expiresAt: "Expires",
  filePaths: "Files",
  fullPage: "Full page",
  heartbeatId: "Heartbeat",
  hostId: "Host",
  initialPrompt: "Prompt",
  id: "ID",
  isolation: "Isolation",
  lastMessage: "Last message",
  maxEntries: "Max entries",
  maxRuns: "Max runs",
  modeId: "Mode",
  modelId: "Model",
  newMode: "New mode",
  nextRunAt: "Next run",
  notifyOnFinish: "Notify on finish",
  prNumber: "Pull request",
  projectId: "Project",
  providerId: "Provider",
  removedDirectory: "Removed directory",
  requestId: "Request",
  runId: "Run",
  scheduleId: "Schedule",
  scriptName: "Script",
  sessionMode: "Session mode",
  sinceHours: "Since (hours)",
  sourceRef: "Source",
  targetRef: "Target",
  terminalId: "Terminal",
  thinkingOptionId: "Thinking",
  timeoutMs: "Timeout (ms)",
  updateCount: "Updates",
  workspaceId: "Workspace",
  worktreeSlug: "Worktree",
};

const MONO_KEYS = new Set([
  "command",
  "cmd",
  "cwd",
  "path",
  "filepath",
  "file_path",
  "filepaths",
  "worktreepath",
  "branch",
  "branchname",
  "basebranch",
  "worktreeslug",
  "url",
  "cron",
  "code",
  "script",
  "source",
  "sql",
  "patch",
  "diff",
  "function",
  "keys",
  "ref",
  "sourceref",
  "targetref",
  "agentid",
  "workspaceid",
  "projectid",
  "terminalid",
  "scheduleid",
  "heartbeatid",
  "runid",
  "requestid",
  "browserid",
  "id",
]);

const CODE_KEYS = new Set([
  "code",
  "script",
  "source",
  "command",
  "cmd",
  "sql",
  "patch",
  "diff",
  "function",
]);

const PROSE_KEYS = new Set([
  "prompt",
  "initialprompt",
  "message",
  "lastmessage",
  "summary",
  "description",
  "body",
  "notes",
  "text",
]);

const IMAGE_PLACEHOLDERS = new Set(["[Image]", "[Image attachment]"]);
const MAX_JSON_PARSE = 131_072;

export function humanizeFieldKey(key: string): string {
  const known = FIELD_LABELS[key];
  if (known) return known;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._-]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return key;
  const sentence = words.join(" ").toLowerCase();
  return `${sentence[0]!.toUpperCase()}${sentence.slice(1)}`;
}

export function isMonoField(key: string, value?: string): boolean {
  const leaf = key.split(".").pop() ?? key;
  if (MONO_KEYS.has(leaf.toLowerCase())) return true;
  if (value && (/^(?:\/|~\/|[A-Za-z]:\\|https?:\/\/)/.test(value.trim()))) {
    return true;
  }
  return false;
}

function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_JSON_PARSE) return undefined;
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isContentBlockArray(value: unknown): value is Array<Record<string, unknown>> {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => isPlainRecord(entry) && typeof entry.type === "string")
  );
}

/** Unwraps MCP result envelopes (`structuredContent`, text content blocks, JSON-encoded strings). */
export function unwrapMcpPayload(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || IMAGE_PLACEHOLDERS.has(trimmed)) return undefined;
    return tryParseJson(trimmed) ?? value;
  }
  if (isContentBlockArray(value)) {
    const texts = value
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => (b.text as string).trim())
      .filter((t) => t.length > 0 && !IMAGE_PLACEHOLDERS.has(t));
    if (texts.length === 1) {
      return tryParseJson(texts[0]!) ?? texts[0]!;
    }
    return texts.length > 0 ? texts.join("\n\n") : undefined;
  }
  if (isPlainRecord(value)) {
    if (value.structuredContent !== undefined && value.structuredContent !== null) {
      return unwrapMcpPayload(value.structuredContent);
    }
    if (isContentBlockArray(value.content)) {
      return unwrapMcpPayload(value.content);
    }
  }
  return value;
}

/** Extracts displayable image sources from `detail.images`, MCP image blocks, or screenshot fields. */
export function extractCardImages(detail: ToolCallDetail, output: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (src: string | undefined) => {
    if (!src) return;
    const trimmed = src.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };

  if (detail.kind === "unknown" && Array.isArray(detail.images)) {
    for (const img of detail.images) add(img);
  }

  const visit = (node: unknown, depth: number) => {
    if (depth > 3 || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry, depth + 1);
      return;
    }
    if (!isPlainRecord(node)) return;
    if (node.type === "image" && typeof node.data === "string" && node.data.trim().length > 0) {
      const mime = typeof node.mimeType === "string" && node.mimeType.trim() ? node.mimeType.trim() : "image/png";
      add(node.data.startsWith("data:") ? node.data : `data:${mime};base64,${node.data}`);
      return;
    }
    for (const key of ["imageUrl", "dataUrl", "screenshotUrl", "image", "screenshot"]) {
      const val = readNonEmptyString(node[key]);
      if (val && /^(?:data:image\/|https?:\/\/|file:\/\/|\/)/.test(val.trim())) {
        add(val);
      }
    }
    if (Array.isArray(node.content)) visit(node.content, depth + 1);
    if (isPlainRecord(node.structuredContent)) visit(node.structuredContent, depth + 1);
  };

  visit(output, 0);
  return out;
}

export function extractUnknownIo(detail: ToolCallDetail): { input: unknown; output: unknown } {
  if (detail.kind !== "unknown" || !isPlainRecord(detail.fields)) {
    return { input: undefined, output: undefined };
  }
  const hasExplicit = "input" in detail.fields || "output" in detail.fields;
  if (hasExplicit) {
    return { input: detail.fields.input, output: detail.fields.output };
  }
  return { input: detail.fields, output: undefined };
}

export function formatRawPayload(input: unknown, output: unknown): string | null {
  const payload: Record<string, unknown> = {};
  if (input !== undefined && input !== null && input !== "") {
    payload.input = unwrapMcpPayload(input) ?? input;
  }
  if (output !== undefined && output !== null && output !== "") {
    payload.output = unwrapMcpPayload(output) ?? output;
  }
  if (Object.keys(payload).length === 0) return null;
  try {
    return JSON.stringify(payload, null, 2);
  } catch {
    return String(payload);
  }
}

/** Splits `"antigravity/gemini-4-neon"` or `"claude"` into provider icon ID + model label. */
export function parseProviderAndModel(
  providerRaw?: string,
  modelRaw?: string,
): { providerId?: string; providerLabel?: string; modelLabel?: string } {
  const raw = providerRaw?.trim() ?? "";
  let providerId: string | undefined;
  let modelLabel = modelRaw?.trim() || undefined;

  if (raw.includes("/")) {
    const slash = raw.indexOf("/");
    const head = raw.slice(0, slash).trim();
    const tail = raw.slice(slash + 1).trim();
    if (head) providerId = head.toLowerCase();
    if (!modelLabel && tail) modelLabel = tail;
  } else if (raw) {
    providerId = raw.toLowerCase();
  }

  // Normalize common aliases to match `ProviderIcon` keys.
  if (providerId === "anthropic") providerId = "claude";
  if (providerId === "openai") providerId = "codex";

  const providerLabel = providerId
    ? providerId === "omp"
      ? "Oh My Pi"
      : `${providerId[0]!.toUpperCase()}${providerId.slice(1)}`
    : undefined;

  return { providerId, providerLabel, modelLabel };
}

function formatPrimitive(value: unknown): string {
  if (value === null) return "None";
  if (value === undefined) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

interface CollectTarget {
  readonly prose: CardProseBlock[];
  readonly fields: CardFieldRow[];
  readonly codeBlocks: CardCodeBlock[];
}

function pushField(
  target: CollectTarget,
  key: string,
  label: string,
  value: string,
  monoOverride?: boolean,
) {
  const trimmed = value.trim();
  if (!trimmed) return;
  target.fields.push({
    key,
    label,
    value: trimmed,
    mono: monoOverride ?? isMonoField(key, trimmed),
  });
}

/**
 * Recursively decomposes arbitrary values into readable prose, aligned key-value rows,
 * or code blocks — never emitting raw JSON blobs directly.
 */
function collectStructuredValue(
  target: CollectTarget,
  value: unknown,
  opts: {
    readonly prefix: string;
    readonly depth: number;
    readonly omitKeys?: ReadonlySet<string>;
    readonly keyOrder?: readonly string[];
  },
): void {
  const unwrapped = unwrapMcpPayload(value);
  if (unwrapped === null || unwrapped === undefined) return;

  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    if (!trimmed) return;
    if (trimmed.length > 110 || trimmed.includes("\n")) {
      target.prose.push({ text: trimmed });
    } else {
      pushField(target, opts.prefix, "Value", trimmed);
    }
    return;
  }

  if (typeof unwrapped !== "object") {
    pushField(target, opts.prefix, "Value", formatPrimitive(unwrapped));
    return;
  }

  if (Array.isArray(unwrapped)) {
    if (unwrapped.length === 0) return;
    const allPrimitives = unwrapped.every((v) => v === null || typeof v !== "object");
    if (allPrimitives) {
      pushField(
        target,
        opts.prefix,
        "Items",
        unwrapped.map(formatPrimitive).filter(Boolean).join(", "),
      );
      return;
    }
    unwrapped.slice(0, 12).forEach((entry, idx) => {
      if (isPlainRecord(entry)) {
        const heading =
          readNonEmptyString(entry.title) ??
          readNonEmptyString(entry.name) ??
          readNonEmptyString(entry.id) ??
          `Item ${idx + 1}`;
        const summaryParts = Object.entries(entry)
          .filter(
            ([k, v]) =>
              v !== undefined &&
              v !== null &&
              v !== "" &&
              typeof v !== "object" &&
              k !== "title" &&
              k !== "name",
          )
          .slice(0, 3)
          .map(([k, v]) => `${humanizeFieldKey(k)}: ${formatPrimitive(v)}`);
        pushField(
          target,
          `${opts.prefix}.${idx}`,
          heading,
          summaryParts.length > 0 ? summaryParts.join(" · ") : "Present",
          false,
        );
      } else {
        pushField(target, `${opts.prefix}.${idx}`, `Item ${idx + 1}`, formatPrimitive(entry));
      }
    });
    if (unwrapped.length > 12) {
      pushField(target, `${opts.prefix}.more`, "More", `+${unwrapped.length - 12} more items`, false);
    }
    return;
  }

  // Plain object: order keys, omit specified keys, decompose nested records cleanly.
  const rec = unwrapped as Record<string, unknown>;
  const keys = Object.keys(rec).filter(
    (k) => !opts.omitKeys?.has(k) && rec[k] !== undefined && rec[k] !== null && rec[k] !== "",
  );
  if (opts.keyOrder && opts.keyOrder.length > 0) {
    const rank = new Map(opts.keyOrder.map((k, i) => [k, i]));
    keys.sort((a, b) => (rank.get(a) ?? 999) - (rank.get(b) ?? 999) || a.localeCompare(b));
  }

  for (const key of keys) {
    const child = rec[key];
    const fieldKey = opts.prefix ? `${opts.prefix}.${key}` : key;
    const label = humanizeFieldKey(key);
    const lowerKey = key.toLowerCase();

    // Unwrap JSON-encoded nested string values (e.g. labels or MCP payloads).
    if (typeof child === "string") {
      const trimmed = child.trim();
      if (!trimmed) continue;
      const parsedChild = tryParseJson(trimmed);
      if (parsedChild !== undefined && opts.depth < 3) {
        if (isPlainRecord(parsedChild)) {
          collectStructuredValue(target, parsedChild, { prefix: fieldKey, depth: opts.depth + 1 });
          continue;
        }
        if (Array.isArray(parsedChild) && parsedChild.every((v) => typeof v !== "object")) {
          pushField(target, fieldKey, label, parsedChild.map(formatPrimitive).join(", "));
          continue;
        }
      }
      if (CODE_KEYS.has(lowerKey) && (trimmed.includes("\n") || trimmed.length > 80 || lowerKey === "code")) {
        target.codeBlocks.push({ label, text: trimmed });
        continue;
      }
      if (
        (PROSE_KEYS.has(lowerKey) || (!isMonoField(key, trimmed) && (trimmed.includes("\n") || trimmed.length > 110))) &&
        !CODE_KEYS.has(lowerKey)
      ) {
        target.prose.push({ label, text: trimmed });
        continue;
      }
      pushField(target, fieldKey, label, trimmed);
      continue;
    }

    if (typeof child === "number" || typeof child === "boolean" || typeof child === "bigint") {
      pushField(target, fieldKey, label, formatPrimitive(child));
      continue;
    }

    if (Array.isArray(child)) {
      if (child.length === 0) continue;
      if (child.every((v) => v === null || typeof v !== "object")) {
        pushField(target, fieldKey, label, child.map(formatPrimitive).filter(Boolean).join(", "));
      } else if (opts.depth < 2) {
        collectStructuredValue(target, child, { prefix: fieldKey, depth: opts.depth + 1 });
      } else {
        pushField(target, fieldKey, label, `${child.length} items`, false);
      }
      continue;
    }

    if (isPlainRecord(child)) {
      const subEntries = Object.entries(child).filter(
        ([, v]) => v !== undefined && v !== null && v !== "",
      );
      if (subEntries.length === 0) continue;
      if (opts.depth < 3) {
        // Flatten wrapper objects like `settings`, `agent`, `metadata` into readable key-value rows.
        collectStructuredValue(target, child, { prefix: fieldKey, depth: opts.depth + 1 });
      } else {
        const inline = subEntries
          .slice(0, 4)
          .map(([sk, sv]) => `${humanizeFieldKey(sk)}: ${formatPrimitive(sv)}`)
          .join(" · ");
        pushField(target, fieldKey, label, inline, false);
      }
    }
  }
}

// ============================================================================
// Generic 3-Section Card Model (Prompt / Details / Result)
// ============================================================================

export function buildGenericCardModel(
  tool: ToolCallStreamItem,
  model: ToolCallRowModel,
): GenericCardModel {
  const { input, output } = extractUnknownIo(tool.detail);
  const images = extractCardImages(tool.detail, output);
  const rawJson = formatRawPayload(input, output);

  const entry = model.aitLeafName ? lookupAitToolEntry(model.aitLeafName) : undefined;
  const inputRec = safeParseInputRecord(input);
  const promptKey =
    entry?.promptField ??
    (readNonEmptyString(inputRec.initialPrompt)
      ? "initialPrompt"
      : readNonEmptyString(inputRec.prompt)
        ? "prompt"
        : undefined);

  const sections: CardSection[] = [];

  // 1. Prompt section
  if (promptKey) {
    const promptText = readNonEmptyString(inputRec[promptKey]);
    if (promptText) {
      sections.push({
        title: "Prompt",
        prose: [{ text: promptText.trim() }],
        fields: [],
        codeBlocks: [],
      });
    }
  }

  // 2. Details section (input without promptField)
  const detailsAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  const omit = promptKey ? new Set([promptKey]) : undefined;
  collectStructuredValue(detailsAcc, input, { prefix: "in", depth: 0, omitKeys: omit });
  if (
    detailsAcc.prose.length > 0 ||
    detailsAcc.fields.length > 0 ||
    detailsAcc.codeBlocks.length > 0
  ) {
    sections.push({
      title: "Details",
      prose: detailsAcc.prose,
      fields: detailsAcc.fields,
      codeBlocks: detailsAcc.codeBlocks,
    });
  }

  // 3. Result section (unwrapped output, decomposed cleanly)
  const resultAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  collectStructuredValue(resultAcc, output, { prefix: "out", depth: 0 });
  if (
    resultAcc.prose.length > 0 ||
    resultAcc.fields.length > 0 ||
    resultAcc.codeBlocks.length > 0
  ) {
    sections.push({
      title: "Result",
      prose: resultAcc.prose,
      fields: resultAcc.fields,
      codeBlocks: resultAcc.codeBlocks,
    });
  }

  return { sections, images, rawJson };
}

// ============================================================================
// Dedicated Ait Card Models (Item 4)
// ============================================================================

export function buildAgentLaunchCardModel(
  tool: ToolCallStreamItem,
  model: ToolCallRowModel,
  liveAgent?: Agent,
  ownerServerId?: string,
): AgentLaunchCardModel {
  const { input, output } = extractUnknownIo(tool.detail);
  const inputRec = safeParseInputRecord(input);
  const unwrappedOut = unwrapMcpPayload(output);
  const outRec = isPlainRecord(unwrappedOut) ? unwrappedOut : {};
  const outAgent = isPlainRecord(outRec.agent) ? outRec.agent : {};

  const targetAgentId =
    model.targetAgentId ??
    readNonEmptyString(inputRec.agentId) ??
    readNonEmptyString(outRec.agentId) ??
    readNonEmptyString(outAgent.id);

  const targetServerId = readNonEmptyString(inputRec.hostId)?.trim() || liveAgent?.serverId || ownerServerId;

  const title =
    liveAgent?.title ||
    readNonEmptyString(inputRec.title) ||
    readNonEmptyString(outAgent.title) ||
    readNonEmptyString(outRec.title) ||
    targetAgentId ||
    model.displayName;

  const rawProvider =
    liveAgent?.providerId ||
    readNonEmptyString(inputRec.provider) ||
    readNonEmptyString(outAgent.provider);
  const rawModel =
    liveAgent?.modelId ||
    readNonEmptyString(inputRec.model) ||
    readNonEmptyString(inputRec.modelId) ||
    readNonEmptyString(outAgent.modelId);
  const { providerId, providerLabel, modelLabel } = parseProviderAndModel(rawProvider, rawModel);

  const status =
    liveAgent?.status ??
    readNonEmptyString(outAgent.status) ??
    readNonEmptyString(outRec.status) ??
    (tool.status === "running" ? "running" : undefined);

  const prompt =
    readNonEmptyString(inputRec.initialPrompt) ?? readNonEmptyString(inputRec.prompt);

  // Remaining concise details (exclude fields already surfaced in header & prompt)
  const detailsAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  const omitDetails = new Set([
    "title",
    "provider",
    "model",
    "modelId",
    "initialPrompt",
    "prompt",
    "agentId",
  ]);
  collectStructuredValue(detailsAcc, inputRec, {
    prefix: "in",
    depth: 0,
    omitKeys: omitDetails,
    keyOrder: ["cwd", "workspaceId", "modeId", "settings", "hostId"],
  });

  const resultProse = readNonEmptyString(outRec.lastMessage);
  const resultFields: CardFieldRow[] = [];
  const cwdOut = readNonEmptyString(outRec.cwd) ?? readNonEmptyString(outAgent.cwd);
  if (cwdOut && !detailsAcc.fields.some((f) => f.label === "Directory")) {
    resultFields.push({ key: "out.cwd", label: "Directory", value: cwdOut, mono: true });
  }
  const modeOut = readNonEmptyString(outRec.currentModeId);
  if (modeOut) {
    resultFields.push({ key: "out.mode", label: "Mode", value: modeOut, mono: false });
  }

  return {
    targetAgentId,
    targetServerId,
    title,
    providerId,
    providerLabel,
    modelLabel,
    status,
    prompt: prompt?.trim(),
    details: detailsAcc.fields,
    resultProse: resultProse?.trim(),
    resultFields,
    rawJson: formatRawPayload(input, output),
  };
}

export function buildAgentListCardModel(
  tool: ToolCallStreamItem,
  model: ToolCallRowModel,
  resolveAgent?: (agentId: string, serverId?: string) => Agent | undefined,
  ownerServerId?: string,
): AgentListCardModel {
  const { input, output } = extractUnknownIo(tool.detail);
  const inputRec = safeParseInputRecord(input);
  const unwrappedOut = unwrapMcpPayload(output);
  const outRec = isPlainRecord(unwrappedOut) ? unwrappedOut : {};
  const targetServerId = readNonEmptyString(inputRec.hostId)?.trim() || ownerServerId;

  const agents: AgentListCardEntry[] = [];
  const seenIds = new Set<string>();

  const pushAgentObj = (raw: Record<string, unknown>) => {
    const id = readNonEmptyString(raw.id) ?? readNonEmptyString(raw.agentId);
    if (id && seenIds.has(id)) return;
    if (id) seenIds.add(id);
    const live = id ? resolveAgent?.(id, targetServerId) : undefined;
    const { providerId, modelLabel } = parseProviderAndModel(
      live?.providerId ?? readNonEmptyString(raw.provider) ?? readNonEmptyString(raw.providerId),
      live?.modelId ?? readNonEmptyString(raw.modelId) ?? readNonEmptyString(raw.model),
    );
    const title =
      live?.title ||
      readNonEmptyString(raw.title) ||
      readNonEmptyString(raw.name) ||
      id ||
      "Untitled agent";
    const status = live?.status ?? readNonEmptyString(raw.status);
    agents.push({ id, serverId: live?.serverId ?? targetServerId, title, providerId, modelLabel, status });
  };

  if (Array.isArray(outRec.agents)) {
    for (const item of outRec.agents) {
      if (isPlainRecord(item)) pushAgentObj(item);
    }
  } else if (Array.isArray(unwrappedOut)) {
    for (const item of unwrappedOut) {
      if (isPlainRecord(item) && (item.id || item.agentId || item.title)) {
        pushAgentObj(item);
      }
    }
  } else if (isPlainRecord(outRec.agent)) {
    pushAgentObj(outRec.agent);
  } else if (readNonEmptyString(outRec.agentId) || readNonEmptyString(outRec.id)) {
    pushAgentObj(outRec);
  }

  // Ensure the targeted agent appears even while waiting or when output only has activity rows.
  const targetId = model.targetAgentId ?? readNonEmptyString(inputRec.agentId);
  if (targetId && !seenIds.has(targetId)) {
    const live = resolveAgent?.(targetId, targetServerId);
    const { providerId, modelLabel } = parseProviderAndModel(live?.providerId, live?.modelId);
    agents.unshift({
      id: targetId,
      serverId: live?.serverId ?? targetServerId,
      title: live?.title || targetId,
      providerId,
      modelLabel,
      status: live?.status ?? readNonEmptyString(outRec.status),
    });
  }

  // Activity rows for agent_activity_read
  const activities: string[] = [];
  const rawEntries = Array.isArray(outRec.entries)
    ? outRec.entries
    : Array.isArray(outRec.messages)
      ? outRec.messages
      : Array.isArray(outRec.items)
        ? outRec.items
        : [];
  for (const entry of rawEntries.slice(0, 12)) {
    if (typeof entry === "string" && entry.trim()) {
      activities.push(entry.trim());
    } else if (isPlainRecord(entry)) {
      const line =
        readNonEmptyString(entry.summary) ??
        readNonEmptyString(entry.text) ??
        readNonEmptyString(entry.message) ??
        readNonEmptyString(entry.content);
      if (line) activities.push(line.trim());
    }
  }

  const detailsAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  collectStructuredValue(detailsAcc, inputRec, {
    prefix: "in",
    depth: 0,
    omitKeys: new Set(["agentId"]),
  });

  const resultFields: CardFieldRow[] = [];
  if (typeof outRec.count === "number") {
    resultFields.push({ key: "out.count", label: "Count", value: String(outRec.count), mono: false });
  }
  const waitReason = readNonEmptyString(outRec.reason);
  if (waitReason) {
    resultFields.push({ key: "out.reason", label: "Reason", value: waitReason, mono: false });
  }

  return {
    agents,
    activities,
    details: detailsAcc.fields,
    resultFields,
    rawJson: formatRawPayload(input, output),
  };
}

export function buildWorkspaceCardModel(
  tool: ToolCallStreamItem,
  model: ToolCallRowModel,
): WorkspaceCardModel {
  const { input, output } = extractUnknownIo(tool.detail);
  const inputRec = safeParseInputRecord(input);
  const unwrappedOut = unwrapMcpPayload(output);
  const outRec = isPlainRecord(unwrappedOut) ? unwrappedOut : {};

  const heading =
    readNonEmptyString(inputRec.title) ??
    readNonEmptyString(inputRec.scriptName) ??
    readNonEmptyString(inputRec.branchName) ??
    readNonEmptyString(inputRec.branch) ??
    readNonEmptyString(outRec.title) ??
    model.displayName;

  const detailsAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  collectStructuredValue(detailsAcc, inputRec, {
    prefix: "in",
    depth: 0,
    keyOrder: ["branchName", "baseBranch", "branch", "isolation", "path", "scriptName", "hostId", "workspaceId"],
  });

  const resultAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  collectStructuredValue(resultAcc, outRec, {
    prefix: "out",
    depth: 0,
    keyOrder: ["status", "workspaceId", "projectId", "runId", "removedDirectory"],
  });

  return {
    heading,
    fields: detailsAcc.fields.slice(0, 6),
    resultFields: resultAcc.fields.slice(0, 4),
    rawJson: formatRawPayload(input, output),
  };
}

export function buildTerminalCardModel(
  tool: ToolCallStreamItem,
  model: ToolCallRowModel,
): TerminalCardModel {
  const { input, output } = extractUnknownIo(tool.detail);
  const inputRec = safeParseInputRecord(input);
  const unwrappedOut = unwrapMcpPayload(output);
  const outRec = isPlainRecord(unwrappedOut) ? unwrappedOut : {};

  const heading =
    readNonEmptyString(inputRec.name) ??
    readNonEmptyString(inputRec.command) ??
    readNonEmptyString(inputRec.terminalId) ??
    model.displayName;

  const detailsAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  collectStructuredValue(detailsAcc, inputRec, {
    prefix: "in",
    depth: 0,
    keyOrder: ["command", "keys", "cwd", "terminalId", "lines", "hostId"],
  });

  const outputText =
    typeof unwrappedOut === "string"
      ? unwrappedOut.trim()
      : readNonEmptyString(outRec.output) ?? readNonEmptyString(outRec.text) ?? readNonEmptyString(outRec.content);

  return {
    heading,
    fields: detailsAcc.fields.slice(0, 5),
    outputText: outputText?.trim() || undefined,
    rawJson: formatRawPayload(input, output),
  };
}

export function buildScheduleCardModel(
  tool: ToolCallStreamItem,
  model: ToolCallRowModel,
): ScheduleCardModel {
  const { input, output } = extractUnknownIo(tool.detail);
  const inputRec = safeParseInputRecord(input);
  const unwrappedOut = unwrapMcpPayload(output);
  const outRec = isPlainRecord(unwrappedOut) ? unwrappedOut : {};

  const heading =
    readNonEmptyString(inputRec.name) ??
    readNonEmptyString(outRec.name) ??
    readNonEmptyString(inputRec.scheduleId) ??
    readNonEmptyString(inputRec.heartbeatId) ??
    model.displayName;

  const prompt = readNonEmptyString(inputRec.prompt);
  const detailsAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  collectStructuredValue(detailsAcc, inputRec, {
    prefix: "in",
    depth: 0,
    omitKeys: new Set(["prompt"]),
    keyOrder: ["cron", "timezone", "provider", "cwd", "maxRuns", "expiresIn", "scheduleId", "heartbeatId"],
  });

  const resultAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  collectStructuredValue(resultAcc, outRec, {
    prefix: "out",
    depth: 0,
    keyOrder: ["status", "nextRunAt", "expiresAt", "scheduleId", "heartbeatId"],
  });

  return {
    heading,
    fields: detailsAcc.fields.slice(0, 6),
    prompt: prompt?.trim(),
    resultFields: resultAcc.fields.slice(0, 4),
    rawJson: formatRawPayload(input, output),
  };
}

export function buildBrowserCardModel(
  tool: ToolCallStreamItem,
  model: ToolCallRowModel,
): BrowserCardModel {
  const { input, output } = extractUnknownIo(tool.detail);
  const inputRec = safeParseInputRecord(input);
  const unwrappedOut = unwrapMcpPayload(output);
  const outRec = isPlainRecord(unwrappedOut) ? unwrappedOut : {};
  const images = extractCardImages(tool.detail, output);

  const heading =
    readNonEmptyString(inputRec.url) ??
    readNonEmptyString(outRec.url) ??
    readNonEmptyString(inputRec.ref) ??
    model.displayName;

  const detailsAcc: CollectTarget = { prose: [], fields: [], codeBlocks: [] };
  collectStructuredValue(detailsAcc, inputRec, {
    prefix: "in",
    depth: 0,
    keyOrder: ["url", "ref", "sourceRef", "targetRef", "text", "value", "key", "browserId"],
  });

  const outputText =
    typeof unwrappedOut === "string"
      ? unwrappedOut.trim()
      : readNonEmptyString(outRec.snapshot) ?? readNonEmptyString(outRec.text) ?? readNonEmptyString(outRec.logs);

  return {
    heading,
    fields: detailsAcc.fields.slice(0, 5),
    images,
    outputText: outputText?.trim() || undefined,
    rawJson: formatRawPayload(input, output),
  };
}
