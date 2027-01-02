import { describe, expect, test } from "nsh/test";

import { clearDraftText, hasDraftText, setDraftText } from "@/composer";
import {
  APP_SCOPE,
  WORK_DETAIL_LEVELS,
  type AitStorePort,
  type DaemonClientPort,
  type WorkspaceDescriptor,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
} from "@/contracts";
import { registerShownTerminal } from "@/panels/terminal";
import {
  clearSessionWorkDetailOverrides,
  sessionWorkDetailOverride,
  setSessionWorkDetailOverride,
} from "@/stream";

import { createShellActions, defaultRightKindsForWorkspace } from "./actions";
import { shellCommands } from "./commands";
import { defaultTabGroup, reconcileLayout, regionOfPanel, tabGroups } from "./dock-layout";
import { registerAllPanels } from "./register-panels";
import {
  clearPaneZoomRestores,
  closeConfirm,
  getDockLayout,
  getRightDockMeta,
  registerPaneZoomRestore,
  resetDockLayoutMemory,
  setCloseConfirm,
  setDockLayout,
} from "./state";

const AGENT = "panel-agent-foundation";

function addWorkspaces(
  base: AitStorePort,
  extra: readonly WorkspaceDescriptor[],
): AitStorePort {
  const all = () => [...base.workspaces(), ...extra];
  return {
    ...base,
    workspaces: all,
    workspaceById: (id, sid) =>
      base.workspaceById(id, sid) ??
      extra.find((w) => w.id === id && (sid == null || w.serverId === sid)),
    activeWorkspace: () => {
      const id = base.activeWorkspaceId();
      const sid = base.activeServerId() ?? undefined;
      return id ? all().find((w) => w.id === id && (sid == null || w.serverId === sid)) : undefined;
    },
  };
}

function setUp(extraWorkspaces: readonly WorkspaceDescriptor[] = []) {
  resetDockLayoutMemory();
  const store = extraWorkspaces.length > 0 ? addWorkspaces(createMockAitStore(), extraWorkspaces) : createMockAitStore();
  const registry = registerAllPanels(createPanelRegistry());
  const shell = createShellActions(store, createMockDaemonClient(), registry, () => "desktop");
  const workspaceId = store.activeWorkspaceId()!;
  const serverId = store.activeServerId()!;
  const arrange = () =>
    setDockLayout(
      workspaceId,
      reconcileLayout(undefined, store.openPanels(workspaceId, serverId), {
        activeId: store.activePanelId(workspaceId, serverId),
      }),
      serverId,
    );
  return { store, shell, registry, workspaceId, serverId, arrange };
}

describe("shell actions", () => {
  test("closing any terminal tab asks Close terminal? first, then kills it on closeNow", async () => {
    const { store, workspaceId, serverId } = setUp();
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
        .openPanels(workspaceId, serverId)
        .find(({ target }) => target.kind === "terminal" && target.terminalId === terminalId)!;
    };
    const one = tab("t1");
    shell.requestClose([one]);
    expect(closeConfirm()?.map((panel) => panel.panelId)).toEqual([one.panelId]);
    expect(killed).toEqual([]);
    setCloseConfirm(null);
    shell.closeNow([one]);
    expect(killed).toEqual(["t1"]);
    expect(
      store.openPanels(workspaceId, serverId).some(({ target }) => target.kind === "terminal"),
    ).toBe(false);
  });

  test("close tab acts on the selected dock panel, not the agent beside it", () => {
    const { store, shell, arrange } = setUp();
    shell.open({ kind: "files" }, "right");
    arrange();
    expect(shell.focusedPanel()?.target.kind).toBe("files");
    expect(shell.currentPanel()?.panelId).toBe(AGENT);
  });

  test("closing the selected tab selects its neighbor, not a dock panel", () => {
    const { store, shell, workspaceId, serverId, arrange } = setUp();
    shell.open({ kind: "files" }, "right");
    shell.open({ kind: "draft", draftId: "1" }, "center");
    arrange();
    const draft = shell.currentPanel()!;
    // The mock store alone would select the last open panel; put the dock panel last.
    shell.open({ kind: "changes_tree" }, "right");
    arrange();
    store.selectWorkspacePanel(workspaceId, draft.panelId, serverId);
    shell.closeNow([draft]);
    expect(store.activePanelId(workspaceId, serverId)).toBe(AGENT);
  });

  test("first toggleExplorer opens Changes, Files, PR for Git workspace and only Files for non-Git", () => {
    const plainWorkspace: WorkspaceDescriptor = {
      id: "wks-plain",
      serverId: "host-local",
      projectId: "proj-plain",
      projectName: "plain-dir",
      title: "Plain Dir",
      path: "/tmp/plain",
      isolation: "local",
      status: "done",
      unread: false,
      pinned: false,
      updatedAt: 1,
      labelIds: [],
    };
    const { store, shell, workspaceId, serverId } = setUp([plainWorkspace]);
    expect(defaultRightKindsForWorkspace(store, workspaceId, serverId)).toEqual([
      "changes_tree",
      "files",
      "pull_request",
    ]);
    shell.toggleExplorer();
    const gitRightKinds = store
      .openPanels(workspaceId, serverId)
      .filter((p) => p.zone === "right")
      .map((p) => p.target.kind);
    expect(gitRightKinds).toEqual(["changes_tree", "files", "pull_request"]);

    // Add a non-Git project matching wks-plain on the same host.
    store.upsertProject({
      id: "proj-plain",
      serverId,
      name: "plain-dir",
      rootPath: "/tmp/plain",
      git: false,
    });
    store.selectWorkspace(serverId, "wks-plain");
    expect(defaultRightKindsForWorkspace(store, "wks-plain", serverId)).toEqual(["files"]);
    shell.toggleExplorer();
    expect(
      store
        .openPanels("wks-plain", serverId)
        .filter((p) => p.zone === "right")
        .map((p) => p.target.kind),
    ).toEqual(["files"]);
  });

  test("closing all right-dock tabs keeps right dock open in empty launcher state", () => {
    const { store, shell, workspaceId, serverId, arrange } = setUp();
    shell.toggleExplorer();
    arrange();
    const rightPanels = store.openPanels(workspaceId, serverId).filter((p) => p.zone === "right");
    expect(rightPanels.length).toBe(3);
    shell.closeNow(rightPanels);
    expect(getRightDockMeta(workspaceId, serverId).emptyOpen).toBe(true);
    // Opening a tab into right clears emptyOpen.
    shell.open({ kind: "files" }, "right");
    expect(getRightDockMeta(workspaceId, serverId).emptyOpen).toBe(false);
  });

  test("movePanelToZone and splitTab move/split any panel freely without leaking across workspaces or hosts", () => {
    const remoteSameId: WorkspaceDescriptor = {
      id: "wks-foundation", // Same workspaceId, different serverId!
      serverId: "host-remote",
      projectId: "proj-remote",
      projectName: "remote-repo",
      title: "Remote Same ID",
      branch: "main",
      path: "/remote/repo",
      isolation: "local",
      status: "done",
      unread: false,
      pinned: false,
      updatedAt: 2,
      labelIds: [],
    };
    const { store, shell, workspaceId, serverId, arrange } = setUp([remoteSameId]);
    arrange();
    const agent = store.openPanels(workspaceId, serverId).find((p) => p.panelId === AGENT)!;

    // Move agent to right dock ("Move to side").
    shell.movePanelToZone(agent, "right");
    expect(regionOfPanel(getDockLayout(workspaceId, serverId)!, AGENT)).toBe("right");

    // Register the remote host for the same-id workspace.
    store.upsertHost(
      {
        id: "host-remote",
        name: "Remote Host",
        isLocal: false,
        preferredKind: "directTcp",
        endpoints: [],
      },
      {
        serverId: "host-remote",
        status: "online",
        features: {
          workspaceNotepad: false,
          hostQueue: false,
          browserAutomation: false,
          realtimeVoice: false,
          dictation: false,
          schedules: false,
          terminalProfiles: false,
          scripts: false,
        },
      },
    );
    store.selectWorkspace("host-remote", workspaceId);
    shell.open({ kind: "draft", draftId: "remote-draft" }, "center");
    setDockLayout(
      workspaceId,
      reconcileLayout(undefined, store.openPanels(workspaceId, "host-remote"), {
        activeId: store.activePanelId(workspaceId, "host-remote"),
      }),
      "host-remote",
    );

    // The two hosts with identical workspaceId have completely separate layouts & panels.
    expect(getDockLayout(workspaceId, serverId)).not.toBe(getDockLayout(workspaceId, "host-remote"));
    expect(tabGroups(getDockLayout(workspaceId, serverId)!).flatMap((g) => g.panels)).toEqual([
      AGENT,
    ]);
    expect(tabGroups(getDockLayout(workspaceId, "host-remote")!).flatMap((g) => g.panels)).toEqual([
      "panel-draft:remote-draft",
    ]);

    // Attempting to open with an anchor from host-local while on host-remote does not leak.
    shell.open({ kind: "files" }, undefined, { anchorPanelId: AGENT });
    expect(
      store.openPanels(workspaceId, serverId).some((p) => p.target.kind === "files"),
    ).toBe(false);
    expect(
      store.openPanels(workspaceId, "host-remote").some((p) => p.target.kind === "files"),
    ).toBe(true);
  });

  test("split command and splitPane share one path that restores a maximized pane before splitting", () => {
    clearPaneZoomRestores();
    const { store, shell, workspaceId, serverId, arrange } = setUp();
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

  test("relocates non-default pane sessions on close without archiving/prompting, closes empty drafts and non-sessions directly", () => {
    const { store, shell, workspaceId, serverId, arrange } = setUp();
    const daemon = shell.daemon;
    setCloseConfirm(null);
    const archived: string[] = [];
    const killed: string[] = [];
    const baseForServer = daemon.forServer.bind(daemon);
    (daemon as { forServer: DaemonClientPort["forServer"] }).forServer = (sid: string) => {
      const client = baseForServer(sid);
      return {
        ...client,
        archiveAgent: async (id: string) => {
          archived.push(id);
        },
        terminals: (ws: string) => {
          const base = client.terminals(ws);
          return {
            ...base,
            kill: async (id: string) => {
              killed.push(id);
            },
          };
        },
      };
    };

    // Add a working root agent in a second pane alongside a non-empty draft, empty draft, files, and terminal.
    store.upsertAgent({
      id: "agent-working-2",
      serverId,
      workspaceId,
      title: "Working Agent 2",
      providerId: "claude",
      modelId: "sonnet",
      modeId: "default",
      subagents: [],
      status: "running",
      unread: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    shell.open({ kind: "agent", agentId: "agent-working-2" }, "right");
    shell.open({ kind: "draft", draftId: "draft-keep" }, "right");
    shell.open({ kind: "draft", draftId: "draft-blank" }, "right");
    shell.open({ kind: "files" }, "right");
    shell.open({ kind: "terminal", terminalId: "term-side" }, "right");
    const unregisterTerm = registerShownTerminal(
      { serverId, workspaceId, targetId: "term-side" },
      () => ({ id: "term-side", title: "zsh" }),
    );
    setDraftText("draft-keep", "unsent prompt text");
    clearDraftText("draft-blank");
    arrange();

    try {
      const byId = (id: string) =>
        store.openPanels(workspaceId, serverId).find((p) => p.panelId === id)!;

      // 1. Closing a working root agent in the right (non-default) pane: NO confirm dialog, NO archive, moves to end of default!
      shell.requestClose([byId("panel-agent:agent-working-2")]);
      expect(closeConfirm()).toBeNull();
      expect(archived).toEqual([]);
      expect(defaultTabGroup(getDockLayout(workspaceId, serverId)!)?.panels).toEqual([
        AGENT,
        "panel-agent:agent-working-2",
      ]);
      // Default pane keeps AGENT active (index 0).
      expect(defaultTabGroup(getDockLayout(workspaceId, serverId)!)?.activeIndex).toBe(0);

      // 2. Closing a terminal in the non-default pane still asks confirmation & kills on closeNow.
      shell.requestClose([byId("panel-terminal:term-side")]);
      expect(closeConfirm()?.map((p) => p.panelId)).toEqual(["panel-terminal:term-side"]);
      shell.closeNow(closeConfirm()!);
      setCloseConfirm(null);
      expect(killed).toEqual(["term-side"]);

      // 3. Closing the entire right pane: non-empty draft relocates with text preserved; empty draft & files close directly; pane collapses & focuses default.
      shell.closePane("panel-files");
      expect(closeConfirm()).toBeNull();
      expect(hasDraftText("draft-keep")).toBe(true);
      expect(store.openPanels(workspaceId, serverId).map((p) => p.panelId)).toEqual([
        AGENT,
        "panel-agent:agent-working-2",
        "panel-draft:draft-keep",
      ]);
      expect(getDockLayout(workspaceId, serverId)?.right).toBeUndefined();
      expect(store.activePanelId(workspaceId, serverId)).toBe(AGENT);

      // 4. Now in the default (lone) pane, closing the working root agent DOES prompt & archive.
      shell.requestClose([byId("panel-agent:agent-working-2")]);
      expect(closeConfirm()?.map((p) => p.panelId)).toEqual(["panel-agent:agent-working-2"]);
      shell.closeNow(closeConfirm()!);
      setCloseConfirm(null);
      expect(archived).toEqual(["agent-working-2"]);
    } finally {
      unregisterTerm();
      clearDraftText("draft-keep");
      setCloseConfirm(null);
    }
  });
});

describe("app pages without a workspace", () => {
  test("open under APP_SCOPE one at a time, and picking a workspace closes them", () => {
    const { store, shell, workspaceId, serverId } = setUp();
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
