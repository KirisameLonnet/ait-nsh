// Text scrubbing and clamping so notification history and cards never store full transcripts or secrets.

import type { NotificationScope } from "./types";

export const MAX_TITLE_LENGTH = 100;
export const MAX_BODY_LENGTH = 160;
export const MAX_CARD_TITLE_LENGTH = 36;
export const MAX_CARD_BODY_LENGTH = 72;

const SECRET_PATTERNS: readonly RegExp[] = [
  // Bearer / Basic authorization headers
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  // Query / key-value secret params (`token=...`, `api_key=...`, `password=...`, etc.)
  /\b(token|access_token|refresh_token|id_token|api[_-]?key|secret|password|passwd|auth|authorization|session[_-]?id)\s*[:=]\s*["']?[^\s&"',;)}\]]+/gi,
  // Common provider / forge / chat secret prefixes
  /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g,
  // JWT three-segment base64url strings
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
];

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

const MAY_CONTAIN_SECRET = /(?:Bearer|Basic|token|key|secret|pass|auth|session|sk-|gh[pousr]_|github_pat_|xox|AIza|eyJ)/i;

/** Removes credentials/tokens, collapses whitespace, and caps length so full messages are never kept. */
export function scrubNotificationText(raw: string, maxLength: number): string {
  let cleaned = stripMarkdown(raw);
  if (MAY_CONTAIN_SECRET.test(cleaned)) {
    for (const pattern of SECRET_PATTERNS) {
      cleaned = cleaned.replace(pattern, (match, key?: string) =>
        typeof key === "string" && key.length > 0 && /[:=]/.test(match)
          ? `${key}=[redacted]`
          : "[redacted]",
      );
    }
  }
  const normalized = cleaned.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  const sliced = normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd();
  return sliced.length > 0 ? `${sliced}…` : normalized.slice(0, maxLength);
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
