// Persistence for per-device Notification Center history (latest 200 items, no full messages or tokens).
// Also persists the active account key so account switches or sign-outs across restarts clear stale items.

import { Storage } from "nsh";

import {
  MAX_BODY_LENGTH,
  MAX_TITLE_LENGTH,
  sanitizeScope,
  scrubNotificationText,
} from "./sanitize";
import type {
  NotificationLevel,
  NotificationRecord,
  NotificationStorageAdapter,
} from "./types";

export const NOTIFICATIONS_STORAGE_KEY = "ait.notifications.history.v1";
export const MAX_PERSISTED_NOTIFICATIONS = 200;

const STORAGE_VERSION = 1;
const VALID_LEVELS: ReadonlySet<string> = new Set<NotificationLevel>([
  "info",
  "success",
  "warning",
  "error",
  "attention",
]);

interface PersistedNotificationItem {
  readonly id: string;
  readonly source: string;
  readonly level: NotificationLevel;
  readonly title: string;
  readonly body?: string;
  readonly scope?: NotificationRecord["scope"];
  readonly sticky: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly read: boolean;
  readonly accountKey?: string;
}

interface PersistedPayload {
  readonly version: number;
  readonly accountKey?: string | null;
  readonly items: readonly PersistedNotificationItem[];
}

export interface PersistedNotificationState {
  readonly accountKey: string | null;
  readonly items: NotificationRecord[];
}

function defaultDurationForLevel(level: NotificationLevel, sticky: boolean): number {
  if (sticky || level === "error" || level === "attention") return Number.POSITIVE_INFINITY;
  if (level === "warning") return 8_000;
  return 5_000;
}

/** Serializes up to `MAX_PERSISTED_NOTIFICATIONS` items plus the active account key (scrubbed, zero callbacks/tokens). */
export function serializeNotificationState(
  records: readonly NotificationRecord[],
  accountKey: string | null = null,
): string {
  const sorted = [...records]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_PERSISTED_NOTIFICATIONS);
  const items: PersistedNotificationItem[] = sorted.map((record) => ({
    id: record.id,
    source: record.source,
    level: record.level,
    title: scrubNotificationText(record.title, MAX_TITLE_LENGTH),
    ...(record.body ? { body: scrubNotificationText(record.body, MAX_BODY_LENGTH) } : {}),
    ...(record.scope ? { scope: sanitizeScope(record.scope) } : {}),
    sticky: record.sticky,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    read: record.read,
    ...(record.accountKey ? { accountKey: record.accountKey } : {}),
  }));
  const payload: PersistedPayload = {
    version: STORAGE_VERSION,
    accountKey: accountKey ?? null,
    items,
  };
  return JSON.stringify(payload);
}

/** Backwards-compatible wrapper that serializes notifications without an explicit account key. */
export function serializeNotifications(
  records: readonly NotificationRecord[],
  accountKey: string | null = null,
): string {
  return serializeNotificationState(records, accountKey);
}

/** Parses persisted notification state; returns empty state on corrupt or incompatible data. */
export function parseNotificationState(raw: string | null | undefined): PersistedNotificationState {
  if (!raw || typeof raw !== "string") return { accountKey: null, items: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { accountKey: null, items: [] };
  }
  if (!parsed || typeof parsed !== "object") return { accountKey: null, items: [] };
  const obj = parsed as { version?: unknown; accountKey?: unknown; items?: unknown };
  if (obj.version !== STORAGE_VERSION || !Array.isArray(obj.items)) {
    return { accountKey: null, items: [] };
  }

  const persistedAccountKey =
    typeof obj.accountKey === "string" && obj.accountKey.trim()
      ? obj.accountKey.trim()
      : null;

  const seen = new Set<string>();
  const valid: NotificationRecord[] = [];
  for (const candidate of obj.items) {
    if (!candidate || typeof candidate !== "object") continue;
    const item = candidate as Record<string, unknown>;
    if (
      typeof item.id !== "string" ||
      !item.id.trim() ||
      typeof item.source !== "string" ||
      !item.source.trim() ||
      typeof item.title !== "string" ||
      !item.title.trim() ||
      typeof item.createdAt !== "number" ||
      !Number.isFinite(item.createdAt)
    ) {
      continue;
    }
    const id = item.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);

    const level: NotificationLevel =
      typeof item.level === "string" && VALID_LEVELS.has(item.level)
        ? (item.level as NotificationLevel)
        : "info";
    const sticky =
      typeof item.sticky === "boolean"
        ? item.sticky
        : level === "error" || level === "attention";
    const updatedAt =
      typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)
        ? item.updatedAt
        : item.createdAt;
    const title = scrubNotificationText(item.title, MAX_TITLE_LENGTH);
    if (!title) continue;
    const body =
      typeof item.body === "string" && item.body.trim()
        ? scrubNotificationText(item.body, MAX_BODY_LENGTH)
        : undefined;
    const scope = sanitizeScope(item.scope as NotificationRecord["scope"] | undefined);
    const accountKey =
      typeof item.accountKey === "string" && item.accountKey.trim()
        ? item.accountKey.trim()
        : undefined;

    valid.push({
      id,
      source: item.source.trim(),
      level,
      title,
      ...(body ? { body } : {}),
      ...(scope ? { scope } : {}),
      sticky,
      durationMs: defaultDurationForLevel(level, sticky),
      createdAt: item.createdAt,
      updatedAt,
      read: item.read === true,
      ...(accountKey ? { accountKey } : {}),
    });
    if (valid.length >= MAX_PERSISTED_NOTIFICATIONS) break;
  }
  valid.sort((a, b) => b.updatedAt - a.updatedAt);
  return { accountKey: persistedAccountKey, items: valid };
}

/** Parses persisted notifications; returns an empty list on corrupt or incompatible data. */
export function parseNotifications(raw: string | null | undefined): NotificationRecord[] {
  return parseNotificationState(raw).items;
}

/** Loads persisted notification state from `Storage`, tolerating storage errors or corrupt JSON. */
export async function loadPersistedNotificationState(
  storage: NotificationStorageAdapter = Storage,
): Promise<PersistedNotificationState> {
  try {
    const raw = await storage.getItem(NOTIFICATIONS_STORAGE_KEY);
    return parseNotificationState(raw);
  } catch {
    return { accountKey: null, items: [] };
  }
}

/** Loads persisted history items from `Storage`, tolerating storage errors or corrupt JSON. */
export async function loadPersistedNotifications(
  storage: NotificationStorageAdapter = Storage,
): Promise<NotificationRecord[]> {
  return (await loadPersistedNotificationState(storage)).items;
}

/** Saves history and active account key to `Storage`, ignoring transient persistence failures. */
export async function savePersistedNotifications(
  records: readonly NotificationRecord[],
  storage: NotificationStorageAdapter = Storage,
  accountKey: string | null = null,
): Promise<void> {
  try {
    await storage.setItem(
      NOTIFICATIONS_STORAGE_KEY,
      serializeNotificationState(records, accountKey),
    );
  } catch {
    // Best-effort persistence: never crash UI on quota or unavailable storage.
  }
}
