// Which composer receives something a workbench panel hands over (a file, review comments).
import type { AitStorePort, WorkspaceTabTarget } from "@/contracts";

/**
 * The agent or draft tab in front, else any open agent/draft tab, else the most recently updated agent.
 */
export function composerTarget(
  store: AitStorePort,
  workspaceId: string,
  serverId?: string,
): { readonly composerKey: string; readonly target: WorkspaceTabTarget } | undefined {
  const panels = store.openPanels(workspaceId, serverId);
  const activeId = store.activePanelId(workspaceId, serverId);
  const active = panels.find((panel) => panel.panelId === activeId);
  if (active?.target.kind === "agent") {
    return { composerKey: active.target.agentId, target: active.target };
  }
  if (active?.target.kind === "draft") {
    return { composerKey: active.target.draftId, target: active.target };
  }
  const agentPanels = panels.filter((panel) => panel.target.kind === "agent");
  const lastAgent = agentPanels[agentPanels.length - 1];
  if (lastAgent?.target.kind === "agent") {
    return { composerKey: lastAgent.target.agentId, target: lastAgent.target };
  }
  const draftPanels = panels.filter((panel) => panel.target.kind === "draft");
  const lastDraft = draftPanels[draftPanels.length - 1];
  if (lastDraft?.target.kind === "draft") {
    return { composerKey: lastDraft.target.draftId, target: lastDraft.target };
  }
  const agentId = [...store.agentsForWorkspace(workspaceId, serverId)].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  )[0]?.id;
  return agentId ? { composerKey: agentId, target: { kind: "agent", agentId } } : undefined;
}
