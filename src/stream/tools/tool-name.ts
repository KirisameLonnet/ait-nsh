// Pure tool-name normalization, Ait namespace detection, and MCP name humanization.
// Follows vendor/ait/packages/protocol/src/tool-name-normalization.ts plus third-party MCP formatting.

const TOOL_TOKEN_REGEX = /[a-z0-9]+/g;

/** MCP server name the daemon registers its own agent tools under. */
const AIT_TOOL_NAMESPACE = "ait";

export interface ParsedMcpToolName {
  readonly server: string;
  readonly tool: string;
}

export function normalizeToolName(name: string): string {
  return name.trim().toLowerCase();
}

export function tokenizeToolName(name: string): string[] {
  const normalized = normalizeToolName(name);
  return normalized.match(TOOL_TOKEN_REGEX) ?? [];
}

export function getToolLeafName(name: string): string | null {
  const tokens = tokenizeToolName(name);
  return tokens.length > 0 ? tokens[tokens.length - 1]! : null;
}

export function isSpeakToolName(name: string): boolean {
  return getToolLeafName(name) === "speak";
}

function isAitToolNamespace(segment: string): boolean {
  return segment === AIT_TOOL_NAMESPACE || segment.startsWith(`${AIT_TOOL_NAMESPACE}_`);
}

/** Extracts the leaf tool name for an Ait MCP tool (`mcp__ait__*`, `mcp__ait_*__*`, `ait.*`). */
export function getAitToolLeafName(name: string): string | null {
  const normalized = normalizeToolName(name);
  if (!normalized) return null;
  if (normalized.includes("__")) {
    const segments = normalized.split("__").filter((s) => s.length > 0);
    if (segments.length >= 3 && segments[0] === "mcp" && isAitToolNamespace(segments[1]!)) {
      return segments.slice(2).join("__");
    }
    return null;
  }
  if (normalized.includes(".")) {
    const [namespace, ...rest] = normalized.split(".");
    if (namespace && rest.length > 0 && isAitToolNamespace(namespace)) {
      const leaf = rest.join(".").trim();
      return leaf.length > 0 ? leaf : null;
    }
    return null;
  }
  return null;
}

export function isAitToolName(name: string): boolean {
  const normalized = normalizeToolName(name);
  if (!normalized || isSpeakToolName(normalized)) {
    return false;
  }
  return getAitToolLeafName(normalized) !== null;
}

/**
 * Parses a standard MCP-prefixed tool name `mcp__<server>__<tool>` (any server).
 * Returns `null` if the name does not follow the `mcp__` convention.
 */
export function parseMcpToolName(name: string): ParsedMcpToolName | null {
  const trimmed = name.trim();
  if (!trimmed.toLowerCase().startsWith("mcp__")) return null;
  const segments = trimmed.split("__").filter((s) => s.length > 0);
  if (segments.length < 3 || segments[0]!.toLowerCase() !== "mcp") return null;
  const server = segments[1]!.trim();
  const tool = segments.slice(2).join("_").trim();
  if (!server || !tool) return null;
  return { server, tool };
}

/**
 * Turns a snake_case, kebab-case, dot.case, or camelCase tool segment into clean sentence case.
 * Example: `"list_pull_requests"` -> `"List pull requests"`, `"ToolSearch"` -> `"Tool search"`.
 */
export function humanizeToolSegment(segment: string): string {
  const trimmed = segment.trim();
  if (!trimmed) return "";
  const spaced = trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[._:/-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!spaced) return trimmed;
  const lower = spaced.toLowerCase();
  return `${lower[0]!.toUpperCase()}${lower.slice(1)}`;
}

const KNOWN_SERVER_LABELS: Readonly<Record<string, string>> = {
  github: "GitHub",
  gitlab: "GitLab",
  gitea: "Gitea",
  linear: "Linear",
  jira: "Jira",
  slack: "Slack",
  notion: "Notion",
  figma: "Figma",
  playwright: "Playwright",
  puppeteer: "Puppeteer",
  postgres: "Postgres",
  postgresql: "PostgreSQL",
  sqlite: "SQLite",
  filesystem: "Filesystem",
  fetch: "Fetch",
  memory: "Memory",
  sentry: "Sentry",
  stripe: "Stripe",
  vercel: "Vercel",
  cloudflare: "Cloudflare",
  docker: "Docker",
  kubernetes: "Kubernetes",
  k8s: "K8s",
  aws: "AWS",
  gcp: "GCP",
};

/** Formats a third-party MCP server name into a concise title-cased label. */
export function formatMcpServerName(server: string): string {
  const trimmed = server.trim();
  if (!trimmed) return "";
  const direct = KNOWN_SERVER_LABELS[trimmed.toLowerCase()];
  if (direct) return direct;
  return trimmed
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[._-]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const known = KNOWN_SERVER_LABELS[word.toLowerCase()];
      if (known) return known;
      const lower = word.toLowerCase();
      return `${lower[0]!.toUpperCase()}${lower.slice(1)}`;
    })
    .join(" ");
}

/** Formats any non-Ait tool name cleanly without exposing raw `mcp__` prefixes or `__` separators. */
export function formatGenericToolName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "Tool";
  const mcp = parseMcpToolName(trimmed);
  if (mcp) {
    const serverLabel = formatMcpServerName(mcp.server);
    const toolLabel = humanizeToolSegment(mcp.tool);
    if (serverLabel && toolLabel) return `${serverLabel} · ${toolLabel}`;
    return toolLabel || serverLabel || "Tool";
  }
  if (trimmed.includes("__")) {
    const parts = trimmed.split("__").filter((s) => s.length > 0);
    if (parts.length >= 2) {
      const head = formatMcpServerName(parts[0]!);
      const tail = humanizeToolSegment(parts.slice(1).join("_"));
      if (head && tail) return `${head} · ${tail}`;
    }
  }
  return humanizeToolSegment(trimmed) || trimmed;
}

// Questionnaire tool names across providers (MiniMax, DeepSeek, Antigravity, Claude).
const QUESTION_LEAF_NAMES = new Set([
  "ask_user",
  "ask_question",
  "ask_user_question",
  "request_user_input",
  "askuserquestion",
  "requestuserinput",
  "questionnaire",
]);

export function isQuestionnaireToolName(name: string): boolean {
  const normalized = normalizeToolName(name).replace(/[\s-]+/g, "_");
  if (!normalized) return false;
  if (QUESTION_LEAF_NAMES.has(normalized)) return true;
  for (const leaf of QUESTION_LEAF_NAMES) {
    if (
      normalized.endsWith(`.${leaf}`) ||
      normalized.endsWith(`:${leaf}`) ||
      normalized.endsWith(`__${leaf}`)
    ) {
      return true;
    }
  }
  return false;
}
