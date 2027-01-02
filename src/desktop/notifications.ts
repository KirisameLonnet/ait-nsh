// System notifications: payload formatting (1:1 with upstream agent-attention-notification.ts),
// deduplication (1:1 with notification-dedup.ts), foreground suppression, click navigation
// (no direct approve/deny action buttons), and app icon badge count.

import {
  Notifications,
  type NotificationPermission,
  type NotificationPress,
  type ShowNotificationOptions,
} from "nsh";

import type { AitStorePort, NotificationPrefs } from "@/contracts";

export type AttentionReason = "finished" | "error" | "permission" | "question";

export interface NotificationTarget {
  readonly kind: "agent";
  readonly serverId: string;
  readonly workspaceId?: string;
  readonly agentId: string;
}

export interface AgentNotificationInput {
  readonly reason: AttentionReason;
  readonly serverId: string;
  readonly workspaceId: string;
  readonly agentId: string;
  readonly title?: string | null;
  readonly assistantMessage?: string | null;
  readonly permissionTitle?: string | null;
  readonly permissionDescription?: string | null;
  readonly permissionId?: string | null;
  readonly dedupKey?: string | null;
}

export interface NotificationPayload {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly target: NotificationTarget;
}

export interface ForegroundContext {
  readonly visible: boolean;
  readonly focused: boolean;
  readonly serverId: string | null;
  readonly agentId: string | null;
}

export interface DesktopNotificationClient {
  permission(): Promise<NotificationPermission>;
  show(options: ShowNotificationOptions): Promise<boolean>;
  setBadge(count: number): Promise<void>;
  on(event: "press", listener: (press: NotificationPress) => void): () => void;
}

const PREVIEW_LIMIT = 220;
const DEDUP_WINDOW_MS = 24 * 60 * 60_000;
const TERMINAL_DEDUP_WINDOW_MS = 5_000;
const DEDUP_MAX_ENTRIES = 4_096;
const AGENT_ID_PREFIX = "ait:agent:";

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncateText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const trimmed = text.slice(0, Math.max(0, limit - 3)).trimEnd();
  return trimmed.length > 0 ? `${trimmed}...` : text.slice(0, limit);
}

/** Strips common Markdown markers to plain single-line preview text (matches upstream). */
export function stripMarkdownToText(markdown: string): string {
  let text = markdown.replace(/\r\n/g, "\n");
  text = text.replace(/^\s*```[^\n]*$/gm, "");
  text = text.replace(/^\s*~~~[^\n]*$/gm, "");
  text = text.replace(/!\[([^\]]*)\]\((?:[^()\\]|\\.)*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\((?:[^()\\]|\\.)*\)/g, "$1");
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s{0,3}>+\s?/gm, "");
  text = text.replace(/^\s{0,3}(?:[*+-]|\d+\.)\s+/gm, "");
  text = text.replace(/^\s{0,3}(?:[-*_]\s*){3,}$/gm, "");
  text = text.replace(/`([^`]+)`/g, "$1");
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1");
  text = text.replace(/__([^_]+)__/g, "$1");
  text = text.replace(/\*([^*\n]+)\*/g, "$1");
  text = text.replace(/_([^_\n]+)_/g, "$1");
  text = text.replace(/~~([^~]+)~~/g, "$1");
  text = text.replace(/<([^>\n]+)>/g, "$1");
  return text;
}

function previewText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = normalizeText(stripMarkdownToText(raw));
  return normalized ? truncateText(normalized, PREVIEW_LIMIT) : null;
}

/** Encodes a navigation target inside a notification id so cold-start clicks still route. */
export function encodeAgentNotificationId(target: NotificationTarget): string {
  const s = encodeURIComponent(target.serverId);
  const w = encodeURIComponent(target.workspaceId ?? "");
  const a = encodeURIComponent(target.agentId);
  return `${AGENT_ID_PREFIX}${s}:${w}:${a}`;
}

/** Decodes a notification id produced by `encodeAgentNotificationId`; rejects malformed ids. */
export function decodeAgentNotificationId(id: string): NotificationTarget | null {
  if (!id.startsWith(AGENT_ID_PREFIX)) return null;
  const rest = id.slice(AGENT_ID_PREFIX.length);
  const parts = rest.split(":");
  if (parts.length !== 3) return null;
  try {
    const serverId = decodeURIComponent(parts[0] ?? "").trim();
    const workspaceId = decodeURIComponent(parts[1] ?? "").trim();
    const agentId = decodeURIComponent(parts[2] ?? "").trim();
    if (!serverId || !agentId) return null;
    if (serverId.includes("\0") || agentId.includes("\0") || workspaceId.includes("\0")) return null;
    return {
      kind: "agent",
      serverId,
      workspaceId: workspaceId || undefined,
      agentId,
    };
  } catch {
    return null;
  }
}

/** Builds a notification payload without action buttons (approvals stay in-app). */
export function buildAgentNotificationPayload(input: AgentNotificationInput): NotificationPayload {
  const label = input.title?.trim() || "Agent";
  let title: string;
  let preview: string | null = null;
  let fallback: string;
  switch (input.reason) {
    case "permission":
      title = `${label} needs permission`;
      preview = previewText(
        [input.permissionTitle?.trim(), input.permissionDescription?.trim()]
          .filter((part, idx, arr) => Boolean(part) && (idx === 0 || part !== arr[0]))
          .join(" - "),
      );
      fallback = "Permission requested.";
      break;
    case "question":
      title = `${label} has a question`;
      preview = previewText(input.permissionTitle ?? input.permissionDescription);
      fallback = "Waiting for your answer.";
      break;
    case "error":
      title = `${label} failed`;
      fallback = "Encountered an error.";
      break;
    case "finished":
      title = `${label} finished`;
      preview = previewText(input.assistantMessage);
      fallback = "Finished working.";
      break;
  }
  const target: NotificationTarget = {
    kind: "agent",
    serverId: input.serverId,
    workspaceId: input.workspaceId,
    agentId: input.agentId,
  };
  return {
    id: encodeAgentNotificationId(target),
    title,
    body: preview ?? fallback,
    target,
  };
}

/** True when the user is actively viewing this exact agent in a focused foreground window. */
export function isViewingAgent(
  context: ForegroundContext,
  serverId: string,
  agentId: string,
): boolean {
  return (
    context.visible &&
    context.focused &&
    context.serverId === serverId &&
    context.agentId === agentId
  );
}

/** Maps an attention reason to the Notifications preference switch that controls it. */
export function isReasonEnabled(reason: AttentionReason, prefs: NotificationPrefs): boolean {
  if (!prefs.enabled) return false;
  switch (reason) {
    case "permission":
    case "question":
      return prefs.needsInput;
    case "finished":
      return prefs.completed;
    case "error":
      return prefs.failed;
  }
}

/** Bounded deduplication window matching upstream `notification-dedup.ts`. */
export class NotificationDeduper {
  private readonly delivered = new Map<string, number>();

  /** Claims `key` for delivery; returns `false` when already claimed inside the TTL window. */
  claim(
    key: string | null | undefined,
    options?: { readonly isTerminal?: boolean; readonly nowMs?: number },
  ): boolean {
    if (!key || key.length > 4_096) return true;
    const now = options?.nowMs ?? Date.now();
    const expiry = this.delivered.get(key) ?? 0;
    if (expiry > now) return false;
    this.delivered.delete(key);
    this.delivered.set(key, now + (options?.isTerminal ? TERMINAL_DEDUP_WINDOW_MS : DEDUP_WINDOW_MS));
    while (this.delivered.size > DEDUP_MAX_ENTRIES) {
      const oldest = this.delivered.keys().next().value;
      if (oldest === undefined) break;
      this.delivered.delete(oldest);
    }
    return true;
  }

  /** Clears recorded keys (used in tests or on sign-out). */
  clear(): void {
    this.delivered.clear();
  }
}

/** Counts agents needing user attention across all workspaces for the Dock / taskbar badge. */
export function countAttentionBadge(
  store: Pick<AitStorePort, "workspaces" | "agentsForWorkspace" | "pendingPermissions">,
): number {
  let count = 0;
  const seen = new Set<string>();
  for (const workspace of store.workspaces()) {
    for (const agent of store.agentsForWorkspace(workspace.id, workspace.serverId)) {
      const key = `${agent.serverId}:${agent.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const pending = store.pendingPermissions(agent.id, agent.serverId).length;
      if (
        pending > 0 ||
        agent.status === "waiting_permission" ||
        agent.status === "error" ||
        agent.unread
      ) {
        count += 1;
      }
    }
  }
  return count;
}

/** Updates the app badge count, swallowing unsupported-platform or denied-permission errors. */
export async function syncAppBadge(
  count: number,
  client: Pick<DesktopNotificationClient, "setBadge"> = Notifications,
): Promise<void> {
  const normalized = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  try {
    await client.setBadge(normalized);
  } catch {
    // Badge is best-effort on platforms without notification permission or badge support.
  }
}

/**
 * Registers the notification click handler so pressing a banner navigates to the target
 * conversation and focuses the window. Returns an unsubscribe callback.
 */
export function attachNotificationPressHandler(
  onNavigate: (target: NotificationTarget) => void,
  client: Pick<DesktopNotificationClient, "on"> = Notifications,
): () => void {
  return client.on("press", (press) => {
    const target = decodeAgentNotificationId(press.id);
    if (target) onNavigate(target);
  });
}

/** Dispatches a single agent notification with setting, foreground, permission, and dedup checks. */
export async function dispatchAgentNotification(
  input: AgentNotificationInput,
  deps: {
    readonly prefs: NotificationPrefs;
    readonly foreground: ForegroundContext;
    readonly deduper: NotificationDeduper;
    readonly client?: Pick<DesktopNotificationClient, "permission" | "show">;
    readonly nowMs?: number;
  },
): Promise<boolean> {
  // Never consume the dedup window when muted by preferences or active foreground view.
  if (!isReasonEnabled(input.reason, deps.prefs)) return false;
  if (isViewingAgent(deps.foreground, input.serverId, input.agentId)) return false;
  const client = deps.client ?? Notifications;
  let permission: NotificationPermission;
  try {
    permission = await client.permission();
  } catch {
    return false;
  }
  if (permission !== "granted") return false;
  const key =
    input.dedupKey ??
    JSON.stringify([
      input.serverId,
      input.agentId,
      input.reason,
      input.permissionId ?? "",
    ]);
  if (!deps.deduper.claim(key, { nowMs: deps.nowMs })) return false;
  const payload = buildAgentNotificationPayload(input);
  try {
    return await client.show({
      id: payload.id,
      title: payload.title,
      body: payload.body,
      silent: !deps.prefs.sound,
    });
  } catch {
    return false;
  }
}
