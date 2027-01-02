// Parses `<ait-input kind="...">` envelopes (and legacy `<ait-*>` fences) into human-readable
// labels, one-line summaries, and unescaped details, mirroring upstream
// `crates/domain/src/input_envelope.rs` and `apps/mobile/src/components/message.tsx`.

export type InputEnvelopeOrigin =
  | {
      readonly kind: "schedule";
      readonly scheduleId: string;
      readonly runId: string;
      readonly name?: string;
    }
  | { readonly kind: "bot_instructions" }
  | { readonly kind: "bot_wake" }
  | { readonly kind: "ticket_pull"; readonly ticketId: string; readonly pull: number }
  | { readonly kind: "ticket_answer"; readonly ticketId: string }
  | { readonly kind: "agent_notice" }
  | { readonly kind: "other"; readonly rawKind: string };

export interface ParsedInputEnvelope {
  readonly origin: InputEnvelopeOrigin;
  /** Human-readable origin label matching upstream (`Agent notice · Ait`, etc.). */
  readonly label: string;
  /** Unescaped display text without the `<ait-input>` wrapper. */
  readonly text: string;
  /** Concise one-line summary for collapsed display. */
  readonly summary: string;
  /** True when `text` has additional lines or detail beyond `summary`. */
  readonly hasDetails: boolean;
}

const OPEN = "<ait-input";
const CLOSE = "</ait-input>";
const LEGACY_SCHEDULE: readonly [string, string] = ["<ait-system>", "</ait-system>"];
const LEGACY_INSTRUCTIONS: readonly [string, string] = [
  "<ait-bot-instructions>",
  "</ait-bot-instructions>",
];
const LEGACY_WAKE: readonly [string, string] = ["<ait-notifications>", "</ait-notifications>"];

const SUMMARY_MAX_CHARS = 120;

const SYSTEM_ORIGIN_KINDS = new Set([
  "agent_notice",
  "bot_wake",
  "bot_instructions",
  "schedule",
  "ticket_pull",
  "ticket_answer",
]);

function trimNewline(body: string): string {
  let out = body;
  if (out.startsWith("\n")) out = out.slice(1);
  if (out.endsWith("\n")) out = out.slice(0, -1);
  return out;
}

function unescapeBody(text: string): string {
  if (!text.includes("<\\/") && !text.includes("<\\ait-")) return text;
  return text.replaceAll("<\\ait-", "<ait-").replaceAll("<\\/", "</");
}

function unescapeAttribute(value: string): string {
  if (!value.includes("&")) return value;
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function readAttribute(attributes: string, name: string): string | undefined {
  let rest = attributes;
  while (true) {
    const eq = rest.indexOf('="');
    if (eq < 0) return undefined;
    const key = rest.slice(0, eq).trim();
    const after = rest.slice(eq + 2);
    const quote = after.indexOf('"');
    if (quote < 0) return undefined;
    if (key === name) return after.slice(0, quote);
    rest = after.slice(quote + 1);
  }
}

function parseLegacyHeading(
  heading: string,
): { readonly name?: string; readonly scheduleId: string; readonly runId: string } | null {
  if (!heading.startsWith("Schedule ")) return null;
  const rest = heading.slice("Schedule ".length);
  let name: string | undefined;
  let ids: string;
  if (rest.startsWith('"')) {
    const split = rest.lastIndexOf('" fired (');
    if (split < 1) return null;
    name = rest.slice(1, split);
    ids = rest.slice(split + '" fired ('.length);
  } else if (rest.startsWith("fired (")) {
    ids = rest.slice("fired (".length);
  } else {
    return null;
  }
  if (!ids.startsWith("id=") || !ids.endsWith(").")) return null;
  const inner = ids.slice("id=".length, -").".length);
  const sep = inner.indexOf(", run=");
  if (sep < 0) return null;
  return {
    name,
    scheduleId: inner.slice(0, sep),
    runId: inner.slice(sep + ", run=".length),
  };
}

/** Human-readable origin label matching upstream `en/message.ts`. */
export function formatOriginLabel(
  origin: InputEnvelopeOrigin | string | null | undefined,
): string | undefined {
  if (!origin) return undefined;
  if (typeof origin === "string") {
    switch (origin) {
      case "agent_notice":
        return "Agent notice · Ait";
      case "bot_wake":
        return "Ait notifications";
      case "bot_instructions":
        return "Sent by Ait";
      case "schedule":
        return "Schedule · Ait";
      case "ticket_pull":
        return "Pull request · Ait";
      case "ticket_answer":
        return "Answer to your question · Ait";
      case "other":
        return undefined;
      default:
        return origin;
    }
  }
  switch (origin.kind) {
    case "schedule":
      return origin.name
        ? `Schedule “${origin.name}” · run ${origin.runId}`
        : `Schedule · run ${origin.runId}`;
    case "bot_wake":
      return "Ait notifications";
    case "bot_instructions":
      return "Sent by Ait";
    case "ticket_pull":
      return `Pull request #${origin.pull} · Ait`;
    case "ticket_answer":
      return "Answer to your question · Ait";
    case "agent_notice":
      return "Agent notice · Ait";
    case "other":
      return "System notice · Ait";
  }
}

/** True when an origin kind identifies an automated Ait input rather than user-typed prose. */
export function isSystemInputOrigin(originKind: string | undefined): boolean {
  return originKind !== undefined && (SYSTEM_ORIGIN_KINDS.has(originKind) || originKind === "other");
}

/** Extracts a concise one-line human summary and whether extra detail remains to expand. */
export function summarizeSystemNotice(
  text: string,
  fallbackLabel = "Agent notice · Ait",
): { readonly summary: string; readonly hasDetails: boolean } {
  const trimmed = text.trim();
  if (!trimmed) return { summary: fallbackLabel, hasDetails: false };
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const firstLine = (lines[0] ?? "").replace(/^[-*]\s+/, "").trim();
  const clipped =
    firstLine.length > SUMMARY_MAX_CHARS
      ? `${firstLine.slice(0, SUMMARY_MAX_CHARS - 1).trimEnd()}…`
      : firstLine;
  const hasDetails = lines.length > 1 || clipped !== trimmed;
  return { summary: clipped || fallbackLabel, hasDetails };
}

function buildParsed(origin: InputEnvelopeOrigin, text: string): ParsedInputEnvelope {
  const label = formatOriginLabel(origin) ?? "System notice · Ait";
  const { summary, hasDetails } = summarizeSystemNotice(text, label);
  return { origin, label, text, summary, hasDetails };
}

function parseCurrent(rest: string): ParsedInputEnvelope | null {
  const gt = rest.indexOf(">");
  if (gt < 0) return null;
  const attributes = rest.slice(0, gt);
  const afterOpen = rest.slice(gt + 1);
  const closeIdx = afterOpen.indexOf(CLOSE);
  if (closeIdx < 0) return null;
  const rawBody = trimNewline(afterOpen.slice(0, closeIdx));
  const tail = afterOpen.slice(closeIdx + CLOSE.length);
  const kind = readAttribute(attributes, "kind");
  if (!kind) return null;

  if (kind === "bot_instructions") {
    return buildParsed({ kind: "bot_instructions" }, tail.trimStart());
  }
  if (tail.trim().length > 0) return null;

  const text = unescapeBody(rawBody);
  switch (kind) {
    case "agent_notice":
      return buildParsed({ kind: "agent_notice" }, text);
    case "bot_wake":
      return buildParsed({ kind: "bot_wake" }, text);
    case "schedule": {
      const scheduleId = readAttribute(attributes, "schedule-id");
      const runId = readAttribute(attributes, "run-id");
      if (!scheduleId || !runId) return null;
      const name = readAttribute(attributes, "name");
      return buildParsed(
        {
          kind: "schedule",
          scheduleId: unescapeAttribute(scheduleId),
          runId: unescapeAttribute(runId),
          ...(name !== undefined ? { name: unescapeAttribute(name) } : {}),
        },
        text,
      );
    }
    case "ticket_pull": {
      const ticketId = readAttribute(attributes, "ticket-id");
      const pullRaw = readAttribute(attributes, "pull");
      const pull = pullRaw !== undefined ? Number.parseInt(pullRaw, 10) : Number.NaN;
      if (!ticketId || !Number.isFinite(pull)) return null;
      return buildParsed({ kind: "ticket_pull", ticketId: unescapeAttribute(ticketId), pull }, text);
    }
    case "ticket_answer": {
      const ticketId = readAttribute(attributes, "ticket-id");
      if (!ticketId) return null;
      return buildParsed({ kind: "ticket_answer", ticketId: unescapeAttribute(ticketId) }, text);
    }
    default:
      return buildParsed({ kind: "other", rawKind: kind }, text);
  }
}

function fencedBody(input: string, [open, close]: readonly [string, string]): string | null {
  if (!input.startsWith(open) || !input.endsWith(close)) return null;
  return trimNewline(input.slice(open.length, input.length - close.length));
}

/**
 * Parses an `<ait-input kind="...">...</ait-input>` (or legacy `<ait-*>`) envelope.
 * Returns `null` for ordinary user messages (including ones that merely quote `<ait-input>`).
 */
export function parseAitInputEnvelope(input: string): ParsedInputEnvelope | null {
  const trimmed = input.trim();
  if (trimmed.startsWith(OPEN)) return parseCurrent(trimmed.slice(OPEN.length));

  const legacySched = fencedBody(trimmed, LEGACY_SCHEDULE);
  if (legacySched !== null) {
    const nl = legacySched.indexOf("\n");
    if (nl < 0) return null;
    const heading = parseLegacyHeading(legacySched.slice(0, nl));
    if (!heading) return null;
    return buildParsed({ kind: "schedule", ...heading }, legacySched.slice(nl + 1));
  }

  const legacyWake = fencedBody(trimmed, LEGACY_WAKE);
  if (legacyWake !== null) {
    return buildParsed({ kind: "bot_wake" }, unescapeBody(legacyWake));
  }

  if (trimmed.startsWith(LEGACY_INSTRUCTIONS[0])) {
    const closeIdx = trimmed.indexOf(LEGACY_INSTRUCTIONS[1], LEGACY_INSTRUCTIONS[0].length);
    if (closeIdx >= 0) {
      return buildParsed(
        { kind: "bot_instructions" },
        trimmed.slice(closeIdx + LEGACY_INSTRUCTIONS[1].length).trimStart(),
      );
    }
  }

  return null;
}
