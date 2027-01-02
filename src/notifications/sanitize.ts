// Text scrubbing and clamping so notification history and cards never store full transcripts or secrets.

import type { NotificationScope } from "./types";

export const MAX_TITLE_LENGTH = 100;
export const MAX_BODY_LENGTH = 280;
export const MAX_CARD_TITLE_LENGTH = 36;
export const MAX_CARD_BODY_LENGTH = 72;

// Pre-filter must match every pattern scrubbed below so no secret ever bypasses redaction.
const MAY_CONTAIN_SECRET =
  /(?:Bearer|Basic|token|key|secret|pass|auth|session|cred|sk-|gh[pousr]_|github_pat_|gl[a-z]{2,3}-|xox|AIza|AKIA|eyJ|@)/i;

// 1. URL embedded credentials: `https://user:pass@host`, `http://oauth2:glpat-xxx@host`, etc.
const URL_CRED_PATTERN = /(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@"'()[\]]+:)([^/\s@"'()[\]]+)(@)/gi;
// 2. Bare `user:password@host` (e.g. `oauth2:glpat-xxx@gitlab.example.com` or `user:secret@host`), excluding `mailto:`.
const BARE_CRED_PATTERN =
  /((?:^|[\s"'(\[])(?!mailto:)[A-Za-z0-9._-]+:)([^/\s@"'()[\]]+)(@[A-Za-z0-9.-]+(?::\d+)?)/gi;
// 3. Bearer / Basic auth headers
const AUTH_HEADER_PATTERN = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
// 4. Key-value / env / query / JSON pairs (including `GITHUB_TOKEN=...`, `client_secret=...`,
//    any `*_TOKEN` / `*_SECRET` / `*_KEY` / `*_PASSWORD` / `*_PASSWD`, and quoted JSON `{"password": "..."}`).
const KV_SECRET_PATTERN =
  /(["']?)([A-Za-z0-9_-]*(?:token|secret|password|passwd|auth(?:orization)?|session[_-]?id|credential|(?:api|access|private|secret|signing|client|ssh|encryption)[_-]?key|[A-Za-z0-9]+[_-]key))\1(\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&"',;)}\]]+)/gi;
// 5. Space-separated CLI flags: `--token <val>`, `--password <val>`, `--secret <val>`, `--api-key <val>`, etc.
const CLI_FLAG_SECRET_PATTERN =
  /(--[A-Za-z0-9-]*(?:token|password|passwd|secret|key|auth))(\s+)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"';)}\]]+)/gi;
// 6. Known standalone provider / forge / chat / cloud token prefixes and JWTs.
const TOKEN_PREFIX_PATTERN =
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|gl(?:pat|oas|rt|dt|cbt)-[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g;

function stripMarkdown(raw: string): string {
  if (!/[`*_~[\]\r]/.test(raw)) return raw;
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1");
}

function redactSecrets(text: string): string {
  if (!MAY_CONTAIN_SECRET.test(text)) return text;
  let cleaned = text;
  cleaned = cleaned.replace(URL_CRED_PATTERN, "$1[redacted]$3");
  cleaned = cleaned.replace(BARE_CRED_PATTERN, "$1[redacted]$3");
  cleaned = cleaned.replace(AUTH_HEADER_PATTERN, "[redacted]");
  cleaned = cleaned.replace(KV_SECRET_PATTERN, "$1$2$1$3[redacted]");
  cleaned = cleaned.replace(CLI_FLAG_SECRET_PATTERN, "$1$2[redacted]");
  cleaned = cleaned.replace(TOKEN_PREFIX_PATTERN, "[redacted]");
  return cleaned;
}

/** Removes credentials/tokens, collapses whitespace, and caps length so full messages are never kept. */
export function scrubNotificationText(raw: string, maxLength: number): string {
  const cleaned = redactSecrets(stripMarkdown(raw));
  const normalized = cleaned.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  const sliced = normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd();
  return sliced.length > 0 ? `${sliced}…` : normalized.slice(0, maxLength);
}

/** Deterministic, secret-free short hash for stable deduplication ids (FNV-1a 32-bit). */
export function stableNotificationHash(raw: string): string {
  const safe = scrubNotificationText(raw, MAX_BODY_LENGTH);
  let hash = 0x811c9dc5;
  for (let i = 0; i < safe.length; i += 1) {
    hash ^= safe.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Formats a single-line title for a toast card. */
export function clampCardTitle(raw: string): string {
  return scrubNotificationText(raw, MAX_CARD_TITLE_LENGTH);
}

/** Formats a compact two-line summary for a toast card. */
export function clampCardBody(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const text = scrubNotificationText(raw, MAX_CARD_BODY_LENGTH);
  return text || undefined;
}

/** Keeps only safe string fields on a scope object. */
export function sanitizeScope(scope: NotificationScope | undefined): NotificationScope | undefined {
  if (!scope || typeof scope !== "object") return undefined;
  const clean = (val: unknown, max = 128): string | undefined => {
    if (typeof val !== "string") return undefined;
    const trimmed = val.trim();
    return trimmed ? scrubNotificationText(trimmed, max) : undefined;
  };
  const next: {
    serverId?: string;
    workspaceId?: string;
    workspaceName?: string;
    agentId?: string;
    terminalId?: string;
    scheduleId?: string;
    downloadId?: string;
    path?: string;
  } = {};
  const serverId = clean(scope.serverId);
  const workspaceId = clean(scope.workspaceId);
  const workspaceName = clean(scope.workspaceName, 80);
  const agentId = clean(scope.agentId);
  const terminalId = clean(scope.terminalId);
  const scheduleId = clean(scope.scheduleId);
  const downloadId = clean(scope.downloadId);
  const path = clean(scope.path, 240);
  if (serverId) next.serverId = serverId;
  if (workspaceId) next.workspaceId = workspaceId;
  if (workspaceName) next.workspaceName = workspaceName;
  if (agentId) next.agentId = agentId;
  if (terminalId) next.terminalId = terminalId;
  if (scheduleId) next.scheduleId = scheduleId;
  if (downloadId) next.downloadId = downloadId;
  if (path) next.path = path;
  return Object.keys(next).length > 0 ? next : undefined;
}
