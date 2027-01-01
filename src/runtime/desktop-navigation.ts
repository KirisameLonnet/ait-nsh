// Where a deep link or a pressed notification leads. Links carry the Host's own ids; the UI ports
// carry `serverId/id`, and the entity may still be loading when the link arrives.

import type { AitStorePort } from "@/contracts";

import { key } from "./keys";

export interface NavigationTarget {
  readonly kind: "agent" | "workspace";
  readonly serverId: string;
  /** Bare or already `serverId/id`. */
  readonly id: string;
}

export type NavigationOutcome = "done" | "loading" | "unknown_host";

/** Selects the target if the store has it. Only navigates: nothing is written to a Host. */
export function navigate(store: AitStorePort, target: NavigationTarget): NavigationOutcome {
  const { serverId, id } = target;
  if (!store.hosts().some((host) => host.id === serverId)) return "unknown_host";
  if (target.kind === "workspace") {
    const workspace =
      store.workspaceById(key(serverId, id), serverId) ?? store.workspaceById(id, serverId);
    if (!workspace || workspace.serverId !== serverId) return "loading";
    store.selectWorkspace(serverId, workspace.id);
    return "done";
  }
  const agent = store.agentById(key(serverId, id), serverId) ?? store.agentById(id, serverId);
  if (!agent || agent.serverId !== serverId) return "loading";
  store.selectWorkspace(serverId, agent.workspaceId);
  store.openWorkspaceTarget({ kind: "agent", agentId: agent.id }, "center", {
    serverId,
    workspaceId: agent.workspaceId,
  });
  return "done";
}
