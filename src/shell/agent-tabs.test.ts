import { describe, expect, test } from "nsh/test";

import { createMockAitStore } from "@/contracts";

import { openAgentTabs, openTerminalTabs, rootAgentIds, terminalScope } from "./agent-tabs";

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

describe("terminal tabs of a workspace", () => {
  const terminalsShown = (store: ReturnType<typeof emptied>) =>
    store.store
      .openPanels(store.workspaceId, store.serverId)
      .flatMap((panel) => (panel.target.kind === "terminal" ? [panel.target.terminalId] : []));

  test("each terminal gets one tab, and a closed one stays closed", () => {
    const opened = emptied();
    const { store, workspaceId, serverId } = opened;
    const offered = new Set<string>();
    openTerminalTabs(store, ["t2", "t1"], offered);
    expect(terminalsShown(opened)).toEqual(["t1", "t2"]);
    for (const panel of store.openPanels(workspaceId, serverId)) {
      store.closeWorkspacePanel(workspaceId, panel.panelId, serverId);
    }
    openTerminalTabs(store, ["t1", "t2"], offered);
    expect(terminalsShown(opened)).toEqual([]);
  });

  test("a restored workspace is watched only once its Host lists it", () => {
    const { store, workspaceId, serverId } = emptied();
    expect(terminalScope(store)).toBe(`${serverId}\n${workspaceId}`);
    expect(terminalScope({ ...store, workspaces: () => [] })).toBe("");
  });

  test("an already-open terminal tab is not duplicated", () => {
    const opened = emptied();
    const { store, workspaceId, serverId } = opened;
    store.openWorkspaceTarget({ kind: "terminal", terminalId: "t1" }, "center", {
      serverId,
      workspaceId,
    });
    openTerminalTabs(store, ["t1", "t2"], new Set());
    expect(terminalsShown(opened)).toEqual(["t1", "t2"]);
  });
});
