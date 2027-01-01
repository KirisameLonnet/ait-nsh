import { describe, expect, test } from "nsh/test";

import { createMockAitStore } from "@/contracts";

import { openAgentTabs, rootAgentIds } from "./agent-tabs";

function emptied() {
  const store = createMockAitStore();
  const workspaceId = store.activeWorkspaceId()!;
  const serverId = store.activeServerId()!;
  for (const panel of store.openPanels(workspaceId, serverId)) {
    store.closeWorkspacePanel(workspaceId, panel.panelId, serverId);
  }
  const shown = () =>
    store
      .openPanels(workspaceId, serverId)
      .flatMap((panel) => (panel.target.kind === "agent" ? [panel.target.agentId] : []))
      .sort();
  const roots = rootAgentIds(store.agentsForWorkspace(workspaceId, serverId));
  return { store, workspaceId, serverId, shown, roots };
}

describe("agent tabs of a workspace", () => {
  test("opening an empty workspace shows its root agents, one in front", () => {
    const { store, workspaceId, serverId, shown, roots } = emptied();
    expect(roots.length > 0).toBe(true);
    openAgentTabs(store, new Set());
    expect(shown()).toEqual([...roots]);
    expect(store.activePanelId(workspaceId, serverId) != null).toBe(true);
  });

  test("a closed tab is not opened again", () => {
    const { store, workspaceId, serverId, shown } = emptied();
    const offered = new Set<string>();
    openAgentTabs(store, offered);
    for (const panel of store.openPanels(workspaceId, serverId)) {
      store.closeWorkspacePanel(workspaceId, panel.panelId, serverId);
    }
    openAgentTabs(store, offered);
    expect(shown()).toEqual([]);
  });

  test("a subagent gets no tab of its own", () => {
    const agent = (id: string, parentAgentId?: string) => ({ id, parentAgentId }) as never;
    expect(rootAgentIds([agent("b", "a"), agent("a"), agent("c", "elsewhere")])).toEqual(["a", "c"]);
  });
});
