import { describe, expect, test } from "nsh/test";

import {
  APP_SCOPE,
  WORK_DETAIL_LEVELS,
  type DaemonClientPort,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
} from "@/contracts";
import {
  clearSessionWorkDetailOverrides,
  sessionWorkDetailOverride,
  setSessionWorkDetailOverride,
} from "@/stream";

import { createShellActions } from "./actions";
import { shellCommands } from "./commands";
import { reconcileLayout } from "./dock-layout";
import {
  clearPaneZoomRestores,
  closeConfirm,
  getDockLayout,
  registerPaneZoomRestore,
  setCloseConfirm,
  setDockLayout,
} from "./state";

const AGENT = "panel-agent-foundation";

function setUp() {
  const store = createMockAitStore();
  const shell = createShellActions(
    store,
    createMockDaemonClient(),
    createPanelRegistry(),
    () => "desktop",
  );
  const workspaceId = store.activeWorkspaceId()!;
  const arrange = () =>
    setDockLayout(
      workspaceId,
      reconcileLayout(undefined, store.openPanels(workspaceId), {
        activeId: store.activePanelId(workspaceId),
      }),
    );
  return { store, shell, workspaceId, arrange };
}

describe("shell actions", () => {
  test("closing a terminal's tab asks, then ends the terminal; the dock's own tab does neither", async () => {
    const { store, workspaceId } = setUp();
    const killed: string[] = [];
    const base = createMockDaemonClient();
    const daemon = {
      ...base,
      terminals: (id: string) => ({
        ...base.terminals(id),
        kill: async (terminalId: string) => void killed.push(terminalId),
      }),
    };
    const client: DaemonClientPort = { ...daemon, forServer: () => client };
    const shell = createShellActions(store, client, createPanelRegistry(), () => "desktop");
    const tab = (terminalId: string) => {
      shell.open({ kind: "terminal", terminalId });
      return store
        .openPanels(workspaceId)
        .find(({ target }) => target.kind === "terminal" && target.terminalId === terminalId)!;
    };
    const one = tab("t1");
    shell.requestClose([one]);
    expect(closeConfirm()?.map((panel) => panel.panelId)).toEqual([one.panelId]);
    expect(killed).toEqual([]);
    setCloseConfirm(null);
    shell.closeNow([one]);
    expect(killed).toEqual(["t1"]);

    shell.requestClose([tab("main")]);
    expect(closeConfirm()).toBe(null);
    expect(killed).toEqual(["t1"]);
    expect(store.openPanels(workspaceId).some(({ target }) => target.kind === "terminal")).toBe(false);
  });

  test("close tab acts on the selected dock panel, not the agent beside it", () => {
    const { store, shell, arrange } = setUp();
    shell.open({ kind: "files" }, "right");
    arrange();
    expect(shell.focusedPanel()?.target.kind).toBe("files");
    expect(shell.currentPanel()?.panelId).toBe(AGENT);
  });

  test("closing the selected tab selects its neighbor, not a dock panel", () => {
    const { store, shell, workspaceId, arrange } = setUp();
    shell.open({ kind: "files" }, "right");
    shell.open({ kind: "draft", draftId: "1" });
    arrange();
    const draft = shell.currentPanel()!;
    // The mock store alone would select the last open panel; put the dock panel last.
    shell.open({ kind: "changes_tree" }, "right");
    arrange();
    store.selectWorkspacePanel(workspaceId, draft.panelId);
    shell.closeNow([draft]);
    expect(store.activePanelId(workspaceId)).toBe(AGENT);
  });

  test("split command and splitPane share one path that restores a maximized pane before splitting", () => {
    clearPaneZoomRestores();
    const { store, shell, workspaceId, arrange } = setUp();
    const serverId = store.activeServerId() ?? undefined;
    arrange();
    let restored = 0;
    const unregister = registerPaneZoomRestore(
      workspaceId,
      () => {
        restored += 1;
      },
      serverId,
    );
    try {
      const splitRight = shellCommands(shell).find((c) => c.id === "shell.split-right");
      expect(splitRight).toBeDefined();
      splitRight!.run();
      expect(restored).toBe(1);
      expect(getDockLayout(workspaceId, serverId)?.center).toMatchObject({
        type: "split",
        axis: "horizontal",
      });

      const splitDown = shellCommands(shell).find((c) => c.id === "shell.split-down");
      expect(splitDown).toBeDefined();
      splitDown!.run();
      expect(restored).toBe(2);
    } finally {
      unregister();
      clearPaneZoomRestores();
    }
  });

  test("work details commands expose all four levels and clear active session override", () => {
    clearSessionWorkDetailOverrides();
    const { store, shell } = setUp();
    const cmds = shellCommands(shell);
    for (const level of WORK_DETAIL_LEVELS) {
      expect(cmds.some((c) => c.id === `stream.work-details.${level}`)).toBe(true);
    }
    expect(cmds.some((c) => c.id === "stream.toggle-tool-details")).toBe(false);

    setSessionWorkDetailOverride("agent-foundation", "compact");
    const verbose = cmds.find((c) => c.id === "stream.work-details.verbose")!;
    verbose.run();
    expect(store.settings().toolDetailDensity).toBe("verbose");
    expect(sessionWorkDetailOverride("agent-foundation")).toBe(null);

    const compact = cmds.find((c) => c.id === "stream.work-details.compact")!;
    compact.run();
    expect(store.settings().toolDetailDensity).toBe("compact");
  });
});

describe("app pages without a workspace", () => {
  test("open under APP_SCOPE one at a time, and picking a workspace closes them", () => {
    const { store, shell, workspaceId } = setUp();
    const serverId = store.activeServerId()!;
    store.selectWorkspace(serverId, "");
    const shown = () => store.openPanels(APP_SCOPE).map((panel) => panel.target.kind);

    shell.open({ kind: "files" });
    expect(shown()).toEqual([]);
    for (const kind of ["taskboard", "sessions", "schedule", "bots"] as const) {
      shell.open({ kind }, "center");
      expect(shown()).toEqual([kind]);
    }
    // A workspace's Bot is a tab of that workspace, not an app page.
    shell.open({ kind: "bots", workspaceId }, "center");
    expect(shown()).toEqual(["bots"]);
    expect(store.activePanelId(APP_SCOPE)).toBe("panel-bots");

    store.selectWorkspace(serverId, workspaceId);
    expect(shown()).toEqual([]);
  });
});
