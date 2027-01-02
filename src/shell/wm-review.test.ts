import { describe, expect, test } from "nsh/test";

import {
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  type InteractionPort,
  type OpenWorkspacePanel,
} from "@/contracts";
import { clearDraftText } from "@/composer";
import { createClientState, createDraftStorage } from "@/runtime/client-state";
import { createInteraction } from "@/runtime/interaction";
import type { CorePort } from "@/runtime/host";

import { createShellActions, endingTerminal, isEmptyDraftPanel } from "./actions";
import {
  closeConfirm,
  closeConfirmOptions,
  getDockLayout,
  getRightDockMeta,
  registerPaneZoomRestore,
  resetDockLayoutMemory,
  setCloseConfirm,
  setDockLayout,
} from "./state";
import {
  reconcileLayout,
  tabGroups,
} from "./dock-layout";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    async getItem(key: string) {
      return data.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

describe("WM review findings", () => {
  test("1. isEmptyDraftPanel consults composer saved draft text and attachments (even unmounted after restart)", async () => {
    resetDockLayoutMemory();
    const store = createMockAitStore();
    const daemon = createMockDaemonClient();
    const registry = createPanelRegistry();
    const ws = store.activeWorkspace()!;

    // Seed persisted ait.drafts for two unmounted drafts (simulating restart before ComposerBar mounts):
    // - draft-att: attachments only (text is empty, store attachments are empty because core owns them)
    // - draft-text: saved text only, never mounted after restart
    // - draft-empty: neither text nor attachments
    const storage = memoryStorage({
      "ait.drafts": JSON.stringify({
        [`draft:${ws.serverId}/draft-att`]: {
          text: "",
          attachments: [{ kind: "file", path: "/tmp/spec.md" }],
        },
        [`draft:${ws.serverId}/draft-text`]: {
          text: "Saved draft before restart",
          attachments: [],
        },
      }),
    });
    const draftStorage = createDraftStorage(storage);
    await draftStorage.loaded;
    const interaction: InteractionPort = createInteraction({} as unknown as CorePort, draftStorage);

    const makeDraft = (draftId: string): OpenWorkspacePanel => ({
      panelId: `panel-draft:${draftId}`,
      serverId: ws.serverId,
      workspaceId: ws.id,
      zone: "right",
      target: { kind: "draft", draftId },
    });

    clearDraftText("draft-att");
    clearDraftText("draft-text");
    clearDraftText("draft-empty");

    // 1a. Direct helper checks: attachments-only and unmounted saved-text drafts are NOT empty.
    expect(isEmptyDraftPanel(store, makeDraft("draft-att"), interaction)).toBe(false);
    expect(isEmptyDraftPanel(store, makeDraft("draft-text"), interaction)).toBe(false);
    expect(isEmptyDraftPanel(store, makeDraft("draft-empty"), interaction)).toBe(true);

    // 1b. Closing them from a non-default pane relocates the two non-empty drafts to default strip
    //     and destroys only the truly empty draft!
    store.openWorkspaceTarget({ kind: "draft", draftId: "draft-att" }, "right");
    store.openWorkspaceTarget({ kind: "draft", draftId: "draft-text" }, "right");
    store.openWorkspaceTarget({ kind: "draft", draftId: "draft-empty" }, "right");
    setDockLayout(
      ws.id,
      {
        center: { type: "tabs", panels: ["panel-agent-foundation"], activeIndex: 0 },
        right: {
          layout: {
            type: "tabs",
            panels: ["panel-draft:draft-att", "panel-draft:draft-text", "panel-draft:draft-empty"],
            activeIndex: 0,
          },
          size: 320,
          open: true,
        },
      },
      ws.serverId,
    );

    const shell = createShellActions(store, daemon, registry, () => "desktop", interaction);
    const rightPanels = store
      .openPanels(ws.id, ws.serverId)
      .filter((p) => p.target.kind === "draft");
    shell.closeNow(rightPanels);

    const layout = getDockLayout(ws.id, ws.serverId)!;
    const defaultPanels = tabGroups({ center: layout.center })[0]!.panels;
    expect(defaultPanels).toContain("panel-draft:draft-att");
    expect(defaultPanels).toContain("panel-draft:draft-text");
    expect(defaultPanels).not.toContain("panel-draft:draft-empty");
  });

  test("2. replaceWorkspacePanel (first send and /clear) renames the panel ID in place in the dock layout", () => {
    resetDockLayoutMemory();
    const store = createMockAitStore();
    const ws = store.activeWorkspace()!;

    // Draft lives in a non-default split pane at index 1 (between Changes and Files),
    // even though its stored store zone is "center".
    store.openWorkspaceTarget({ kind: "changes_tree" }, "right");
    store.openWorkspaceTarget({ kind: "draft", draftId: "d1" }, "center");
    store.openWorkspaceTarget({ kind: "files" }, "right");
    store.selectWorkspacePanel(ws.id, "panel-draft:d1", ws.serverId);

    const initialLayout = {
      center: { type: "tabs" as const, panels: ["panel-agent-foundation"], activeIndex: 0 },
      right: {
        layout: {
          type: "tabs" as const,
          panels: ["panel-changes_tree", "panel-draft:d1", "panel-files"],
          activeIndex: 1,
        },
        size: 320,
        open: true,
      },
    };

    // First send: draft -> agent (replaces panel-draft:d1 with panel-agent:a-first).
    store.replaceWorkspacePanel(ws.id, "panel-draft:d1", { kind: "agent", agentId: "a-first" }, ws.serverId);
    const afterFirstSend = reconcileLayout(initialLayout, store.openPanels(ws.id, ws.serverId), {
      activeId: store.activePanelId(ws.id, ws.serverId),
      reveal: true,
    });
    expect(tabGroups({ center: afterFirstSend.center })[0]!.panels).toEqual(["panel-agent-foundation"]);
    expect(afterFirstSend.right?.layout).toEqual({
      type: "tabs",
      panels: ["panel-changes_tree", "panel-agent:a-first", "panel-files"],
      activeIndex: 1,
    });

    // /clear while another tab in the same group is selected: agent -> new draft stays at index 1 without stealing selection.
    const unselectedLayout = {
      ...afterFirstSend,
      right: {
        ...afterFirstSend.right!,
        layout: {
          type: "tabs" as const,
          panels: ["panel-changes_tree", "panel-agent:a-first", "panel-files"],
          activeIndex: 0,
        },
      },
    };
    store.selectWorkspacePanel(ws.id, "panel-changes_tree", ws.serverId);
    store.replaceWorkspacePanel(ws.id, "panel-agent:a-first", { kind: "draft", draftId: "d2" }, ws.serverId);
    const afterClear = reconcileLayout(unselectedLayout, store.openPanels(ws.id, ws.serverId), {
      activeId: store.activePanelId(ws.id, ws.serverId),
      reveal: false,
    });
    expect(afterClear.right?.layout).toEqual({
      type: "tabs",
      panels: ["panel-changes_tree", "panel-draft:d2", "panel-files"],
      activeIndex: 0,
    });
  });

  test("3. centerPanels includes session panels opened in right/bottom panes so they remain visible on tablet/compact", () => {
    resetDockLayoutMemory();
    const store = createMockAitStore();
    const daemon = createMockDaemonClient();
    const registry = createPanelRegistry();

    store.openWorkspaceTarget({ kind: "agent", agentId: "side-agent" }, "right");
    store.openWorkspaceTarget({ kind: "draft", draftId: "bottom-draft" }, "bottom");
    store.openWorkspaceTarget({ kind: "files" }, "right");

    const tabletShell = createShellActions(store, daemon, registry, () => "tablet");
    const compactShell = createShellActions(store, daemon, registry, () => "compact");
    const tabletIds = tabletShell.centerPanels().map((p) => p.panelId);
    const compactIds = compactShell.centerPanels().map((p) => p.panelId);

    for (const ids of [tabletIds, compactIds]) {
      expect(ids).toContain("panel-agent-foundation");
      expect(ids).toContain("panel-agent:side-agent");
      expect(ids).toContain("panel-draft:bottom-draft");
      // Non-session right-pane explorer tabs still stay in the explorer, not centerPanels.
      expect(ids).not.toContain("panel-files");
    }
  });

  test("4. replacing a terminal request timestamp ID with the real terminal ID persists it and keeps its bottom/split pane", async () => {
    const storage = memoryStorage();
    const scope = { serverId: "host-local", workspaceId: "wks-foundation" };
    const client = createClientState(storage, () => scope);
    await client.restore();

    const reqId = "1767225600001";
    client.members.openWorkspaceTarget({ kind: "terminal", terminalId: reqId }, "bottom");
    // Before swap: timestamp request ID is filtered out of persisted workspace layout.
    const beforeSaved = JSON.parse(storage.data.get("ait.workspaceLayout") ?? "{}") as {
      panels?: Record<string, readonly OpenWorkspacePanel[]>;
    };
    const scopeKey = `${scope.serverId}::${scope.workspaceId}`;
    expect(beforeSaved.panels?.[scopeKey] ?? []).toHaveLength(0);

    // Dock layout has the terminal in the bottom pane alongside another terminal.
    const beforeDock = {
      center: { type: "tabs" as const, panels: ["panel-agent-foundation"], activeIndex: 0 },
      bottom: {
        layout: {
          type: "tabs" as const,
          panels: ["panel-terminal:existing", `panel-terminal:${reqId}`],
          activeIndex: 1,
        },
        size: 240,
        open: true,
      },
    };

    // Once created, TerminalPanel swaps request ID for real terminal ID in place.
    client.members.replaceWorkspacePanel(
      scope.workspaceId,
      `panel-terminal:${reqId}`,
      { kind: "terminal", terminalId: "term-real-99" },
      scope.serverId,
    );

    const afterSaved = JSON.parse(storage.data.get("ait.workspaceLayout") ?? "{}") as {
      panels?: Record<string, readonly OpenWorkspacePanel[]>;
    };
    expect(afterSaved.panels?.[scopeKey]?.map((p) => p.panelId)).toEqual(["panel-terminal:term-real-99"]);

    const afterDock = reconcileLayout(
      beforeDock,
      [
        { panelId: "panel-agent-foundation", zone: "center" },
        { panelId: "panel-terminal:existing", zone: "bottom" },
        ...client.members.openPanels(scope.workspaceId, scope.serverId),
      ],
      { activeId: client.members.activePanelId(scope.workspaceId, scope.serverId), reveal: true },
    );
    expect(afterDock.bottom?.layout).toEqual({
      type: "tabs",
      panels: ["panel-terminal:existing", "panel-terminal:term-real-99"],
      activeIndex: 1,
    });
  });

  test("6. opening an already-open session selects it in place", () => {
    resetDockLayoutMemory();
    const store = createMockAitStore();
    const daemon = createMockDaemonClient();
    const registry = createPanelRegistry();
    const ws = store.activeWorkspace()!;

    // Session a-side is already open in the right pane (behind Files); center holds foundation.
    store.openWorkspaceTarget({ kind: "agent", agentId: "a-side" }, "right");
    store.openWorkspaceTarget({ kind: "files" }, "right");
    setDockLayout(
      ws.id,
      {
        center: { type: "tabs", panels: ["panel-agent-foundation"], activeIndex: 0 },
        right: {
          layout: {
            type: "tabs",
            panels: ["panel-agent:a-side", "panel-files"],
            activeIndex: 1,
          },
          size: 320,
          open: true,
        },
      },
      ws.serverId,
    );
    store.selectWorkspacePanel(ws.id, "panel-agent-foundation", ws.serverId);

    const shell = createShellActions(store, daemon, registry, () => "desktop");
    // Re-opening a-side from center (or with center anchor) must select it WHERE IT IS (right pane),
    // NOT move it into center or duplicate it!
    shell.open({ kind: "agent", agentId: "a-side" }, "center", {
      anchorPanelId: "panel-agent-foundation",
    });

    const afterOpen = getDockLayout(ws.id, ws.serverId)!;
    expect(tabGroups({ center: afterOpen.center })[0]!.panels).toEqual(["panel-agent-foundation"]);
    expect(afterOpen.right?.layout).toEqual({
      type: "tabs",
      panels: ["panel-agent:a-side", "panel-files"],
      activeIndex: 0,
    });
    expect(store.activePanelId(ws.id, ws.serverId)).toBe("panel-agent:a-side");
  });

  test("7. endingTerminal falls back to real target.terminalId for unmounted tabs, confirms close, kills terminal, and ignores non-real IDs", () => {
    resetDockLayoutMemory();
    setCloseConfirm(null);
    const store = createMockAitStore();
    const baseDaemon = createMockDaemonClient();
    const killed: string[] = [];
    const daemon = {
      ...baseDaemon,
      forServer() {
        return daemon;
      },
      terminals(workspaceId: string) {
        const base = baseDaemon.terminals(workspaceId);
        return {
          ...base,
          async kill(terminalId: string) {
            killed.push(terminalId);
          },
        };
      },
    };
    const registry = createPanelRegistry();
    const ws = store.activeWorkspace()!;

    const makeTerm = (terminalId: string): OpenWorkspacePanel => ({
      panelId: `panel-terminal:${terminalId}`,
      serverId: ws.serverId,
      workspaceId: ws.id,
      zone: "bottom",
      target: { kind: "terminal", terminalId },
    });

    const realUnmounted = makeTerm("term-never-shown-7");
    const requestUnmounted = makeTerm("1767225600009");
    const mainUnmounted = makeTerm("main");
    const emptyUnmounted = makeTerm("");

    expect(endingTerminal(store, realUnmounted)).toBe("term-never-shown-7");
    expect(endingTerminal(store, requestUnmounted)).toBeUndefined();
    expect(endingTerminal(store, mainUnmounted)).toBeUndefined();
    expect(endingTerminal(store, emptyUnmounted)).toBeUndefined();

    store.openWorkspaceTarget({ kind: "terminal", terminalId: "term-never-shown-7" }, "bottom");
    const panel = store
      .openPanels(ws.id, ws.serverId)
      .find((p) => p.panelId === "panel-terminal:term-never-shown-7")!;
    const shell = createShellActions(store, daemon, registry, () => "desktop");

    // Closing asks for confirmation instead of silently dropping the unmounted real terminal.
    shell.requestClose([panel]);
    expect(closeConfirm()?.map((p) => p.panelId)).toEqual(["panel-terminal:term-never-shown-7"]);

    // Confirming close kills the terminal on the host.
    setCloseConfirm(null);
    shell.closeNow([panel]);
    expect(killed).toEqual(["term-never-shown-7"]);
  });

  test("8. closePane with a terminal delays unzoom until confirmed and does not reopen empty right dock", () => {
    resetDockLayoutMemory();
    setCloseConfirm(null);
    const store = createMockAitStore();
    const baseDaemon = createMockDaemonClient();
    const killed: string[] = [];
    const daemon = {
      ...baseDaemon,
      forServer() {
        return daemon;
      },
      terminals(workspaceId: string) {
        const base = baseDaemon.terminals(workspaceId);
        return {
          ...base,
          async kill(terminalId: string) {
            killed.push(terminalId);
          },
        };
      },
    };
    const registry = createPanelRegistry();
    const ws = store.activeWorkspace()!;
    let unzoomed = 0;
    const stopZoom = registerPaneZoomRestore(ws.id, () => { unzoomed += 1; }, ws.serverId);
    try {
      store.openWorkspaceTarget({ kind: "terminal", terminalId: "term-right-1" }, "right");
      setDockLayout(
        ws.id,
        {
          center: { type: "tabs", panels: ["panel-agent-foundation"], activeIndex: 0 },
          right: {
            layout: { type: "tabs", panels: ["panel-terminal:term-right-1"], activeIndex: 0 },
            size: 320,
            open: true,
          },
        },
        ws.serverId,
      );
      const shell = createShellActions(store, daemon, registry, () => "desktop");
      shell.closePane("panel-terminal:term-right-1");
      // Confirmation is pending: pane must not have been unzoomed yet (in case the user cancels).
      expect(closeConfirm()?.map((p) => p.panelId)).toEqual(["panel-terminal:term-right-1"]);
      expect(closeConfirmOptions()).toEqual({ closingPane: true });
      expect(unzoomed).toBe(0);

      // Confirming the dialog closes the pane, kills the terminal, unzooms, and keeps empty right dock closed.
      const pending = closeConfirm()!;
      const opts = closeConfirmOptions();
      setCloseConfirm(null);
      shell.closeNow(pending, opts);
      expect(killed).toEqual(["term-right-1"]);
      expect(unzoomed).toBe(1);
      expect(getRightDockMeta(ws.id, ws.serverId).emptyOpen).toBe(false);
    } finally {
      stopZoom();
    }
  });
});
