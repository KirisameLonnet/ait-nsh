// Pure helpers for quota-limit recovery scheduling, matching upstream `panels/quota-resume.tsx`.

import type { QuotaFailureInfo, ScheduleEntry } from "@/contracts";

/** Providers may still reject requests just after their advertised reset time. */
export const RESET_GRACE_MS = 2 * 60_000;

export const QUOTA_RESUME_NAME = "Auto-resume";
export const QUOTA_RESUME_PROMPT =
  "Continue the unfinished task from where you stopped. Check progress first to avoid repeating completed actions.";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_DT_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Parses `runtimeInfo.extra.quotaFailure` safely. Returns `undefined` when invalid. */
export function parseQuotaFailure(raw: unknown): QuotaFailureInfo | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  if (!UUID_RE.test(id)) return undefined;

  let resetsAt: string | undefined;
  if (typeof obj.resetsAt === "string" && Number.isFinite(Date.parse(obj.resetsAt))) {
    resetsAt = obj.resetsAt;
  }

  let window: string | undefined;
  if (typeof obj.window === "string" && obj.window.trim().length > 0 && obj.window.length <= 8) {
    window = obj.window.trim();
  }

  return {
    id,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(window !== undefined ? { window } : {}),
  };
}

/** Formats an ISO timestamp as local `YYYY-MM-DD HH:mm`. */
export function formatLocalDateTime(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** Parses local `YYYY-MM-DD HH:mm` (or `YYYY-MM-DDTHH:mm`) to an ISO UTC string. */
export function parseLocalDateTime(value: string): string | null {
  const match = LOCAL_DT_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  return date.toISOString();
}

/** Short human-readable label for a timestamp relative to `now`. */
export function localTimeLabel(iso: string, now: number): string {
  const formatted = formatLocalDateTime(iso);
  if (!formatted) return "";
  const date = new Date(iso);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return formatted.slice(-5);
  if (date.getFullYear() === today.getFullYear()) return formatted.slice(5);
  return formatted;
}

/** Compact remaining duration (`42s`, `15m`, `1h 20m`, `2d 3h`). */
export function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

/** Default suggested resume ISO time (rounded up to the next minute after reset + grace). */
export function suggestedResumeAt(failure: QuotaFailureInfo, now: number): string | null {
  if (!failure.resetsAt) return null;
  const resetMs = Date.parse(failure.resetsAt);
  if (!Number.isFinite(resetMs)) return null;
  const autoAt = resetMs + RESET_GRACE_MS;
  if (autoAt <= now) return null;
  return new Date(Math.ceil(autoAt / 60_000) * 60_000).toISOString();
}

/** Finds an active (non-completed) scheduled resume matching this quota failure and agent. */
export function findScheduledResume(
  schedules: readonly ScheduleEntry[],
  quotaFailureId: string,
  agentId: string,
): ScheduleEntry | undefined {
  return schedules.find(
    (task) =>
      task.quotaFailureId === quotaFailureId &&
      task.targetType === "agent" &&
      task.targetAgentId === agentId &&
      task.status !== "completed",
  );
}

/** Formats a provider id into a readable label matching upstream fallback. */
export function formatProviderLabel(providerId: string): string {
  if (!providerId) return "Provider";
  return providerId
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Builds a one-shot `ScheduleEntry` payload for `daemon.saveSchedule`. */
export function buildQuotaResumeSchedule(input: {
  readonly serverId: string;
  readonly workspaceId: string;
  readonly agentId: string;
  readonly quotaFailureId: string;
  readonly runAtIso: string;
}): ScheduleEntry {
  return {
    id: `quota-resume-${input.quotaFailureId}`,
    serverId: input.serverId,
    workspaceId: input.workspaceId,
    name: QUOTA_RESUME_NAME,
    prompt: QUOTA_RESUME_PROMPT,
    quotaFailureId: input.quotaFailureId,
    status: "upcoming",
    cadence: { kind: "once", at: input.runAtIso },
    targetType: "agent",
    targetAgentId: input.agentId,
    maxRuns: 1,
  };
}
