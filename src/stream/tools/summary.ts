// Pure summary formatting, shell boilerplate stripping, path trimming, and safe JSON extraction.

/**
 * Prompts and results can be one enormous line. Summaries are capped here so no
 * consumer relies on its renderer to clip them.
 */
export const MAX_SUMMARY_CHARS = 120;
// Bounds the whitespace scan: inputs can be megabytes.
const SCAN_WINDOW_CHARS = MAX_SUMMARY_CHARS * 4;
// Bounds JSON.parse attempts on string inputs so huge malformed strings stay O(1).
const MAX_JSON_PARSE_CHARS = 65_536;

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.trim().length > 0 ? value : undefined;
}

function dropTrailingHighSurrogate(text: string): string {
  if (text.length === 0) return text;
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? text.slice(0, -1) : text;
}

export function toSummaryText(value: string): string | undefined {
  if (!value) return undefined;
  const isPartial = value.length > SCAN_WINDOW_CHARS;
  const collapsed = value.slice(0, SCAN_WINDOW_CHARS).replace(/\s+/g, " ").trim();
  if (!collapsed) return undefined;
  if (collapsed.length <= MAX_SUMMARY_CHARS && !isPartial) return collapsed;
  const kept = dropTrailingHighSurrogate(collapsed.slice(0, MAX_SUMMARY_CHARS - 1)).trimEnd();
  return kept ? `${kept}…` : undefined;
}

export function firstNonEmptyLine(text: string): string {
  const window = text.slice(0, SCAN_WINDOW_CHARS * 2);
  for (const line of window.split(/\r?\n/)) {
    if (line.trim().length > 0) return line;
  }
  return "";
}

export function stripCwdPrefix(filePath: string, cwd?: string): string {
  if (!cwd || !filePath) return filePath;
  const normalizedCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedPath = filePath.replace(/\\/g, "/");
  if (!normalizedCwd) return filePath;
  const prefix = `${normalizedCwd}/`;
  if (normalizedPath.startsWith(prefix)) {
    return normalizedPath.slice(prefix.length);
  }
  if (normalizedPath === normalizedCwd) {
    return ".";
  }
  return filePath;
}

/**
 * Splits off the first shell statement delimited by `&&`, `;`, or `\n` at top-level quoting depth.
 * Returns `null` when there is no delimiter (single statement).
 */
function splitFirstShellStatement(input: string): { head: string; rest: string } | null {
  let quote: "'" | '"' | null = null;
  let parenDepth = 0;
  let braceDepth = 0;
  const len = input.length;

  for (let i = 0; i < len; i++) {
    const ch = input[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth--;
      continue;
    }
    if (ch === "{") {
      braceDepth++;
      continue;
    }
    if (ch === "}" && braceDepth > 0) {
      braceDepth--;
      continue;
    }
    if (parenDepth > 0 || braceDepth > 0) continue;

    if (ch === "&" && input[i + 1] === "&") {
      return { head: input.slice(0, i).trim(), rest: input.slice(i + 2).trim() };
    }
    if (ch === ";" || ch === "\n") {
      return { head: input.slice(0, i).trim(), rest: input.slice(i + 1).trim() };
    }
  }
  return null;
}

const LEADING_BOILERPLATE_RE =
  /^(?:cd(?:\s+|$)|pushd(?:\s+|$)|export\s+[A-Za-z_][A-Za-z0-9_]*=|unset\s+[A-Za-z_][A-Za-z0-9_]*|set\s+-[a-zA-Z]+|set\s+-o\s+\S+)/;

function isLeadingBoilerplateStatement(statement: string): boolean {
  const trimmed = statement.trim();
  if (!trimmed) return true;
  // Never strip a statement that pipes or redirects output meaningfully.
  if (trimmed.includes("|")) return false;
  return LEADING_BOILERPLATE_RE.test(trimmed);
}

/**
 * Strips leading `cd ... &&`, `export ...;`, and `set -e;` boilerplate from a shell command
 * so the row summary starts with the actual command being run.
 * If stripping would leave nothing, returns the original trimmed command.
 */
export function stripShellBoilerplate(command: string): string {
  const original = command.trim();
  if (!original) return "";

  let current = original;
  // Guard against pathological inputs with thousands of semicolons.
  for (let steps = 0; steps < 12; steps++) {
    const split = splitFirstShellStatement(current);
    if (!split) break;
    if (!isLeadingBoilerplateStatement(split.head)) break;
    if (!split.rest) break;
    current = split.rest;
  }
  return current || original;
}

/**
 * Parses a tool input payload into a plain object without ever throwing on malformed JSON.
 * Handles plain objects as well as JSON-encoded object strings.
 */
export function safeParseInputRecord(raw: unknown): Readonly<Record<string, unknown>> {
  if (isPlainRecord(raw)) return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{") && trimmed.length <= MAX_JSON_PARSE_CHARS) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (isPlainRecord(parsed)) return parsed;
      } catch {
        return {};
      }
    }
  }
  return {};
}

// Keys that name what an unknown tool call acts on, preferred for the one-line summary.
const SUMMARY_KEYS = [
  "skill",
  "name",
  "title",
  "command",
  "cmd",
  "query",
  "url",
  "path",
  "file_path",
  "filePath",
  "pattern",
  "description",
  "prompt",
  "select",
  "code",
  "repo",
  "id",
] as const;

/** Extracts a single readable summary line from an unknown tool's input payload. */
export function summarizeUnknownToolInput(
  input: unknown,
  options?: { readonly preferDescription?: boolean },
): string | undefined {
  if (input === null || input === undefined) return undefined;

  let record: Readonly<Record<string, unknown>> | null = null;
  if (isPlainRecord(input)) {
    record = input;
  } else if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith("{") && trimmed.length <= MAX_JSON_PARSE_CHARS) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (isPlainRecord(parsed)) {
          record = parsed;
        }
      } catch {
        // Malformed JSON: fall through to bounded first-line text summary.
      }
    }
    if (!record) {
      return toSummaryText(firstNonEmptyLine(trimmed));
    }
  } else {
    return undefined;
  }

  // Shell-like inputs with both `description` and `command`: prefer `description`.
  const desc = readNonEmptyString(record.description);
  if (
    desc &&
    (options?.preferDescription ||
      readNonEmptyString(record.command) !== undefined ||
      readNonEmptyString(record.cmd) !== undefined)
  ) {
    return toSummaryText(firstNonEmptyLine(desc));
  }

  for (const key of SUMMARY_KEYS) {
    const value = readNonEmptyString(record[key]);
    if (!value) continue;
    const cleaned =
      key === "command" || key === "cmd" ? stripShellBoilerplate(value) : firstNonEmptyLine(value);
    const summarized = toSummaryText(cleaned);
    if (summarized) return summarized;
  }

  for (const value of Object.values(record)) {
    const text = readNonEmptyString(value);
    if (text) {
      const summarized = toSummaryText(firstNonEmptyLine(text));
      if (summarized) return summarized;
    }
  }

  return undefined;
}
