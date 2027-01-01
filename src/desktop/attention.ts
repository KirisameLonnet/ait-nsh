// Which agents newly ask for attention between two looks at the store (upstream sends these as the
// Host's attention events). Agents seen for the first time are history, not news.

import type { AttentionReason } from "./notifications";

export interface AgentAttentionSnap {
  readonly status: string;
  readonly updatedAt: number;
  readonly permissions: readonly {
    readonly id: string;
    readonly kind: string;
    readonly title?: string;
    readonly reason?: string;
  }[];
}

export interface AttentionEvent {
  readonly reason: AttentionReason;
  /** One per occurrence: a later turn of the same agent is a new one. */
  readonly dedupKey: string;
  readonly permissionId?: string;
  readonly permissionTitle?: string;
  readonly permissionDescription?: string;
}

export function attentionEvents(
  agentKey: string,
  previous: AgentAttentionSnap | undefined,
  next: AgentAttentionSnap,
): AttentionEvent[] {
  if (!previous) return [];
  const event = (reason: AttentionReason, occurrence: string | number): AttentionEvent => ({
    reason,
    dedupKey: JSON.stringify([agentKey, reason, occurrence]),
  });

  const known = new Set(previous.permissions.map((request) => request.id));
  // An agent that was already waiting and shows its first request now has only just loaded it.
  const loadedLate = previous.status === "waiting_permission" && known.size === 0;
  const requests = loadedLate ? [] : next.permissions.filter((request) => !known.has(request.id));
  if (requests.length > 0) {
    return requests.map((request) => ({
      ...event(request.kind === "question" ? "question" : "permission", request.id),
      permissionId: request.id,
      permissionTitle: request.title,
      permissionDescription: request.reason,
    }));
  }

  if (next.status === previous.status) return [];
  if (next.status === "waiting_permission") return [event("permission", next.updatedAt)];
  if (next.status === "error") return [event("error", next.updatedAt)];
  if (next.status === "idle" && previous.status === "running") {
    return [event("finished", next.updatedAt)];
  }
  return [];
}
