// Which composer receives something a workbench panel hands over (a file, review comments).
import type { AitStorePort, WorkspaceTabTarget } from "@/contracts";

export interface ComposerRecipient {
  readonly composerKey: string;
  readonly target: WorkspaceTabTarget;
  readonly label: string;
  readonly providerId?: string;
}

/**
 * All eligible agent (or fallback draft) recipients in the workspace.
 * Prefers open agent tabs in tab order, then open draft tabs, then non-archived workspace agents.
 */
export function composerTargets(
  store: AitStorePort,
  workspaceId: string,
  serverId?: string,
): readonly ComposerRecipient[] {
  const agents = store.agentsForWorkspace(workspaceId, serverId);
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const panels = store.openPanels(workspaceId, serverId);

  const openAgents: ComposerRecipient[] = [];
  const seen = new Set<string>();
  for (const panel of panels) {
    if (panel.target.kind !== "agent") continue;
    const { agentId } = panel.target;
    if (seen.has(agentId)) continue;
    seen.add(agentId);
    const agent = agentById.get(agentId);
    openAgents.push({
      composerKey: agentId,
      target: panel.target,
      label: agent?.title?.trim() || panel.title || "Agent",
      providerId: agent?.providerId,
    });
  }
  if (openAgents.length > 0) return openAgents;

  const openDrafts: ComposerRecipient[] = [];
  for (const panel of panels) {
    if (panel.target.kind !== "draft") continue;
    openDrafts.push({
      composerKey: panel.target.draftId,
      target: panel.target,
      label: panel.title || "New agent",
    });
  }
  if (openDrafts.length > 0) return openDrafts;

  return [...agents]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((agent) => ({
      composerKey: agent.id,
      target: { kind: "agent" as const, agentId: agent.id },
      label: agent.title?.trim() || "Agent",
      providerId: agent.providerId,
    }));
}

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
