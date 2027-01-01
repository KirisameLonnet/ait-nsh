// Opening a workspace shows what runs in it, as the original's `reconcileWorkspaceTabs` does: every
// root agent that is not archived and every terminal no script owns gets a tab.

import { computed, effect, signal, untracked } from "nsh";

import type { Agent, AitStorePort, DaemonClientPort } from "@/contracts";
import { newTerminalRequest, ownTerminals } from "@/panels/terminal";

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

const bare = (id: string) => id.slice(id.lastIndexOf("/") + 1);

/**
 * Opens tabs for the selected workspace's terminals that were not offered before. A script's
 * terminal belongs to the scripts menu, and an open dock ("main" or "New terminal") already lists
 * every terminal.
 */
export function openTerminalTabs(
  store: AitStorePort,
  terminalIds: readonly string[],
  offered: Set<string>,
): void {
  const workspaceId = store.activeWorkspaceId();
  const serverId = store.activeServerId();
  if (!workspaceId || !serverId) return;
  const scripts = new Set(
    store
      .workspaceScripts(workspaceId, serverId)
      .flatMap((script) => (script.terminalId ? [bare(script.terminalId)] : [])),
  );
  for (const terminalId of [...terminalIds].sort()) {
    const key = `${serverId}\n${terminalId}`;
    if (offered.has(key)) continue;
    offered.add(key);
    if (scripts.has(bare(terminalId)) || ownTerminals.has(terminalId)) continue;
    const shown = store.openPanels(workspaceId, serverId).some(({ target }) => {
      if (target.kind !== "terminal") return false;
      const id = target.terminalId;
      return id === terminalId || id === "main" || newTerminalRequest(id) !== undefined;
    });
    if (shown) continue;
    store.openWorkspaceTarget({ kind: "terminal", terminalId }, "center", {
      serverId,
      workspaceId,
      background: store.activePanelId(workspaceId, serverId) != null,
    });
  }
}

/**
 * The selected workspace whose terminals can be watched, as `serverId\nworkspaceId`. A restored
 * selection comes before its Host's tree: until the workspace is listed there is nothing to watch.
 */
export function terminalScope(store: AitStorePort): string {
  const workspaceId = store.activeWorkspaceId();
  const serverId = store.activeServerId();
  const listed = store.workspaces().some((one) => one.id === workspaceId);
  return serverId && listed ? `${serverId}\n${workspaceId}` : "";
}

/** Call from a component body. */
export function useWorkspaceTabs(store: AitStorePort, daemon: DaemonClientPort): void {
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

  const scope = computed(() => terminalScope(store));
  const listed = signal<{ scope: string; ids: readonly string[] } | null>(null);
  effect(() => {
    const watched = scope();
    if (!watched) return;
    const [serverId, workspaceId] = watched.split("\n") as [string, string];
    // A Host without terminals has none to show; the terminal panel reports its own failures.
    return untracked(() =>
      daemon
        .forServer(serverId)
        .terminals(workspaceId)
        .watch(
          (terminals) => listed.set({ scope: watched, ids: terminals.map((one) => one.id) }),
          () => {},
        ),
    );
  });
  const offeredTerminals = new Set<string>();
  effect(() => {
    const next = listed();
    if (!next || next.scope !== scope() || ownTerminals.pending()) return;
    untracked(() => openTerminalTabs(store, next.ids, offeredTerminals));
  });
}
