// Opening a workspace shows its agents, as the original's `reconcileWorkspaceTabs` does: every root
// agent that is not archived gets a tab.

import { computed, effect, untracked } from "nsh";

import type { Agent, AitStorePort } from "@/contracts";

/** The agents a workspace shows by itself: those no other agent of the same workspace started. */
export function rootAgentIds(agents: readonly Agent[]): readonly string[] {
  const here = new Set(agents.map((agent) => agent.id));
  return agents
    .filter((agent) => !agent.parentAgentId || !here.has(agent.parentAgentId))
    .map((agent) => agent.id)
    .sort();
}

/**
 * Opens the tabs of the selected workspace's agents that were not offered before. An agent is offered
 * once: a tab the user closes stays closed while its archive is still on the way.
 */
export function openAgentTabs(store: AitStorePort, offered: Set<string>): void {
  const workspaceId = store.activeWorkspaceId();
  const serverId = store.activeServerId();
  if (!workspaceId || !serverId) return;
  for (const agentId of rootAgentIds(store.agentsForWorkspace(workspaceId, serverId))) {
    const key = `${serverId}\n${agentId}`;
    if (offered.has(key)) continue;
    offered.add(key);
    const open = store.openPanels(workspaceId, serverId);
    if (open.some((panel) => panel.target.kind === "agent" && panel.target.agentId === agentId)) {
      continue;
    }
    // Only an empty workspace gets the new tab in front.
    store.openWorkspaceTarget({ kind: "agent", agentId }, "center", {
      serverId,
      workspaceId,
      background: store.activePanelId(workspaceId, serverId) != null,
    });
  }
}

/** Call from a component body. */
export function useAgentTabs(store: AitStorePort): void {
  const offered = new Set<string>();
  // Changes only when the selection or its agents do, not with every streamed token.
  const agents = computed(() => {
    const workspaceId = store.activeWorkspaceId();
    const serverId = store.activeServerId();
    if (!workspaceId || !serverId) return "";
    const ids = rootAgentIds(store.agentsForWorkspace(workspaceId, serverId));
    return [serverId, workspaceId, ...ids].join("\n");
  });
  effect(() => {
    if (agents()) untracked(() => openAgentTabs(store, offered));
  });
}
