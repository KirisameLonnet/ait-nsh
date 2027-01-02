// Navigation and tab lifecycle shared by every frame, the menus and the shortcuts.

import { batch, context, windowSize } from "nsh";

import {
  type AitStorePort,
  type DaemonClientPort,
  isAppTarget,
  type OpenWorkspacePanel,
  type PanelHostZone,
  type PanelRegistryPort,
  resolvePanelZone,
  resolvePreferredZone,
  type WorkspaceTabTarget,
} from "@/contracts";
import { isReadOnly } from "@/panels/files";
import { shownTerminal } from "@/panels/terminal";
import { toast } from "@/ui";

import { shouldYieldExplorerToNavigation } from "./desktop-layout";
import { closeDocks, displayedPanels, reconcileLayout, splitOff, tabGroups } from "./dock-layout";
import {
  drawerOpen,
  explorerOpen,
  type ExplorerKind,
  getDockLayout,
  rememberActivePanel,
  restoreZoomedPane,
  setAnchorPanelId,
  setCloseConfirm,
  setDockLayout,
  setDrawerOpen,
  setExplorerKind,
  setExplorerOpen,
  setSidebarVisible,
  setSwitcherOpen,
  sidebarVisible,
  sidebarWidth,
} from "./state";
import { applyTabOrder, savedTabOrder } from "./tab-order";

export type ShellMode = "desktop" | "tablet" | "compact";

export const EXPLORER_KINDS: readonly ExplorerKind[] = ["changes_tree", "files", "pull_request"];

export interface ShellActions {
  readonly store: AitStorePort;
  readonly daemon: DaemonClientPort;
  readonly registry: PanelRegistryPort;
  readonly mode: () => ShellMode;
  /** The panel the center shows: the selected one, else a displayed one, else the last. */
  readonly currentPanel: () => OpenWorkspacePanel | undefined;
  /** What "close tab" acts on: the selected panel while it is on screen, in any dock. */
  readonly focusedPanel: () => OpenWorkspacePanel | undefined;
  readonly centerPanels: () => readonly OpenWorkspacePanel[];
  open(target: WorkspaceTabTarget, zone?: PanelHostZone): void;
  newDraft(anchorPanelId?: string): void;
  /** Splits a new draft off the anchor (or focused) pane, restoring any maximized pane first. */
  splitPane(direction: "right" | "down", anchorPanelId?: string): void;
  selectPanel(panel: OpenWorkspacePanel): void;
  /** The next or previous tab of the focused pane. */
  cyclePanel(step: 1 | -1): void;
  /** The tab at `index` of the focused pane. */
  selectPaneTab(index: number): void;
  /** Closes tabs; root agents are archived, after a confirmation if one is still working. */
  requestClose(panels: readonly OpenWorkspacePanel[]): void;
  closeNow(panels: readonly OpenWorkspacePanel[]): void;
  toggleSidebar(): void;
  toggleFocusMode(): void;
  toggleExplorer(): void;
  toggleBottom(): void;
}

function isRootAgent(store: AitStorePort, panel: OpenWorkspacePanel): boolean {
  if (panel.target.kind !== "agent") return false;
  const agent = store.agentById(panel.target.agentId, panel.serverId);
  return agent != null && agent.parentAgentId == null;
}

export function isWorkingRootAgent(store: AitStorePort, panel: OpenWorkspacePanel): boolean {
  if (panel.target.kind !== "agent" || !isRootAgent(store, panel)) return false;
  const status = store.agentById(panel.target.agentId, panel.serverId)?.status;
  return status === "running" || status === "waiting_permission";
}

/** The terminal that ends with this tab: none in the dock, which lists them all, nor for a viewer. */
export function endingTerminal(store: AitStorePort, panel: OpenWorkspacePanel): string | undefined {
  if (panel.target.kind !== "terminal" || panel.target.terminalId === "main") return undefined;
  if (isReadOnly(store, panel.workspaceId, "terminal.kill.request")) return undefined;
  return shownTerminal(panel)?.id;
}

/** The notepad needs the experimental flag and a host that offers it. */
export function notepadAvailable(store: AitStorePort): boolean {
  const serverId = store.activeServerId();
  return (
    store.settings().experimentalFeatures &&
    serverId != null &&
    store.hostSnapshot(serverId)?.features.workspaceNotepad === true
  );
}

/** Targets that stack as a 92% sheet over the conversation on a phone. */
function opensAsSheet(
  store: AitStorePort,
  registry: PanelRegistryPort,
  target: WorkspaceTabTarget,
  serverId?: string,
): boolean {
  switch (target.kind) {
    case "provider_subagent":
    case "file":
    case "turn_file_diff":
      return true;
    case "agent":
      return store.agentById(target.agentId, serverId)?.parentAgentId != null;
    default:
      return registry.get(target.kind)?.compactSheet != null;
  }
}

export function createShellActions(
  store: AitStorePort,
  daemon: DaemonClientPort,
  registry: PanelRegistryPort,
  mode: () => ShellMode,
): ShellActions {
  const activeScope = () => {
    const workspaceId = store.activeWorkspaceId();
    const serverId = store.activeServerId() ?? undefined;
    return workspaceId ? { workspaceId, serverId } : null;
  };
  const panels = () => {
    const scope = activeScope();
    return scope ? store.openPanels(scope.workspaceId, scope.serverId) : [];
  };
  const centerPanels = () => {
    const scope = activeScope();
    const center = panels().filter((p) => p.zone === "center");
    return scope ? applyTabOrder(center, savedTabOrder(scope.workspaceId, scope.serverId)) : center;
  };
  const currentPanel = () => {
    const scope = activeScope();
    if (!scope) return undefined;
    const center = centerPanels();
    const activeId = store.activePanelId(scope.workspaceId, scope.serverId);
    const active = center.find((p) => p.panelId === activeId);
    if (active) return active;
    const layout = getDockLayout(scope.workspaceId, scope.serverId);
    const shown = layout ? displayedPanels(layout) : [];
    return (
      shown.flatMap((id) => center.find((p) => p.panelId === id) ?? [])[0] ??
      center[center.length - 1]
    );
  };

  const focusedPanel = () => {
    const scope = activeScope();
    if (!scope) return undefined;
    const layout = getDockLayout(scope.workspaceId, scope.serverId);
    if (mode() !== "desktop" || !layout) return currentPanel();
    const activeId = store.activePanelId(scope.workspaceId, scope.serverId);
    const visible = store.settings().focusMode ? closeDocks(layout) : layout;
    const onScreen = displayedPanels({
      center: visible.center,
      left: visible.left?.open === false ? null : visible.left,
      right: visible.right?.open === false ? null : visible.right,
      bottom: visible.bottom?.open === false ? null : visible.bottom,
    });
    const active = panels().find((p) => p.panelId === activeId);
    return active && onScreen.includes(active.panelId) ? active : currentPanel();
  };

  /** The center tabs of the focused pane (every center tab where there are no panes). */
  const paneTabs = () => {
    const list = centerPanels();
    const current = currentPanel();
    const layout =
      mode() === "desktop" && current
        ? getDockLayout(current.workspaceId, current.serverId)
        : undefined;
    const group = layout && tabGroups(layout).find((g) => g.panels.includes(current!.panelId));
    return group ? group.panels.flatMap((id) => list.find((p) => p.panelId === id) ?? []) : list;
  };
  const select = (panel: OpenWorkspacePanel) => {
    store.selectWorkspacePanel(panel.workspaceId, panel.panelId, panel.serverId);
    rememberActivePanel(panel.workspaceId, panel.panelId, panel.serverId);
  };

  /** The tab that takes over when `panel` closes: its right neighbor, else its left one. */
  const neighborOf = (panel: OpenWorkspacePanel) => {
    const open = new Set(
      store.openPanels(panel.workspaceId, panel.serverId).map((p) => p.panelId),
    );
    const layout =
      mode() === "desktop" ? getDockLayout(panel.workspaceId, panel.serverId) : undefined;
    const group = layout && tabGroups(layout).find((g) => g.panels.includes(panel.panelId));
    const ids = (group?.panels ?? centerPanels().map((p) => p.panelId)).filter((id) =>
      open.has(id),
    );
    const index = ids.indexOf(panel.panelId);
    return ids[index + 1] ?? ids[index - 1];
  };

  /** Asking for something focus mode hides ends focus mode. Returns whether it was on. */
  const leaveFocusMode = () => {
    const focused = store.settings().focusMode;
    if (focused) store.updateSettings({ focusMode: false });
    return focused;
  };

  const open = (target: WorkspaceTabTarget, zone?: PanelHostZone) => {
    const serverId = store.activeServerId();
    const workspaceId = store.activeWorkspaceId();
    if (!serverId || !workspaceId) {
      if (isAppTarget(target)) store.openWorkspaceTarget(target, "center");
      return;
    }
    const registration = registry.get(target.kind);
    const preferredZone = resolvePreferredZone(store.settings(), target);
    const resolvedZone = resolvePanelZone(registration, zone, preferredZone);
    if (mode() !== "desktop") {
      const explorer = EXPLORER_KINDS.find((kind) => kind === target.kind);
      if (explorer) {
        batch(() => {
          leaveFocusMode();
          setExplorerKind(explorer);
          setExplorerOpen(true);
        });
        return;
      }
      if (mode() === "compact" && opensAsSheet(store, registry, target, serverId)) {
        store.pushCompactSheet({
          serverId,
          workspaceId,
          target,
          canPromoteToTab: registration?.compactSheet?.openAsTab ?? true,
        });
        return;
      }
    }
    store.openWorkspaceTarget(target, resolvedZone);
    const nextActive = store.activePanelId(workspaceId, serverId);
    if (nextActive) rememberActivePanel(workspaceId, nextActive, serverId);
  };

  const closeNow = (list: readonly OpenWorkspacePanel[]) => {
    for (const panel of list) {
      const archive = isRootAgent(store, panel);
      const terminalId = endingTerminal(store, panel);
      const next =
        store.activePanelId(panel.workspaceId, panel.serverId) === panel.panelId
          ? neighborOf(panel)
          : undefined;
      batch(() => {
        store.closeWorkspacePanel(panel.workspaceId, panel.panelId, panel.serverId);
        if (next) {
          store.selectWorkspacePanel(panel.workspaceId, next, panel.serverId);
          rememberActivePanel(panel.workspaceId, next, panel.serverId);
        } else {
          rememberActivePanel(
            panel.workspaceId,
            store.activePanelId(panel.workspaceId, panel.serverId),
            panel.serverId,
          );
        }
      });
      if (terminalId !== undefined) {
        daemon
          .forServer(panel.serverId)
          .terminals(panel.workspaceId)
          .kill(terminalId)
          .catch((error: unknown) => {
            toast.error("Could not close the terminal", {
              description: error instanceof Error ? error.message : String(error),
            });
          });
      }
      if (archive && panel.target.kind === "agent") {
        daemon
          .forServer(panel.serverId)
          .archiveAgent(panel.target.agentId)
          .catch((error: unknown) => {
            // Put the tab back: the agent was not archived.
            if (
              store.activeWorkspaceId() === panel.workspaceId &&
              store.activeServerId() === panel.serverId
            ) {
              store.openWorkspaceTarget(
                panel.target,
                resolvePanelZone(registry.get(panel.target.kind), panel.zone),
              );
            }
            toast.error("Could not archive the agent", {
              description: error instanceof Error ? error.message : String(error),
            });
          });
      }
    }
  };

  const toggleDock = (zone: "right" | "bottom", openPanels: () => void) => {
    const reveal = leaveFocusMode();
    const scope = activeScope();
    if (!scope) return;
    const layout = getDockLayout(scope.workspaceId, scope.serverId);
    const region = layout?.[zone];
    if (layout && region) {
      setDockLayout(
        scope.workspaceId,
        {
          ...layout,
          [zone]: { ...region, open: reveal || !(region.open ?? true) },
        },
        scope.serverId,
      );
      return;
    }
    const previous = currentPanel();
    batch(() => {
      openPanels();
      // Opening the dock must not take the selection away from the conversation.
      if (previous) {
        store.selectWorkspacePanel(scope.workspaceId, previous.panelId, scope.serverId);
        rememberActivePanel(scope.workspaceId, previous.panelId, scope.serverId);
      }
    });
  };

  return {
    store,
    daemon,
    registry,
    mode,
    currentPanel,
    focusedPanel,
    centerPanels,
    open,
    newDraft(anchorPanelId) {
      batch(() => {
        setAnchorPanelId(anchorPanelId ?? currentPanel()?.panelId ?? null);
        open({ kind: "draft", draftId: `${Date.now()}` }, "center");
      });
    },
    splitPane(direction, anchorPanelId) {
      if (mode() !== "desktop") return;
      const scope = activeScope();
      const anchorId = anchorPanelId ?? focusedPanel()?.panelId;
      if (!scope || !anchorId) return;
      const { workspaceId, serverId } = scope;
      // A maximized pane would cover the new one.
      restoreZoomedPane(workspaceId, serverId);
      batch(() => {
        const before = new Set(store.openPanels(workspaceId, serverId).map((p) => p.panelId));
        setAnchorPanelId(anchorId);
        open({ kind: "draft", draftId: `${Date.now()}` }, "center");
        const nextPanels = store.openPanels(workspaceId, serverId);
        const added = nextPanels.find((p) => !before.has(p.panelId));
        if (!added) return;
        const next = reconcileLayout(getDockLayout(workspaceId, serverId), nextPanels, {
          activeId: added.panelId,
          anchorId,
        });
        setDockLayout(workspaceId, splitOff(next, added.panelId, direction), serverId);
      });
    },
    selectPanel: select,
    cyclePanel(step) {
      const list = paneTabs();
      const current = currentPanel();
      if (!current || list.length < 2) return;
      const index = list.findIndex((p) => p.panelId === current.panelId);
      const next = list[(index + step + list.length) % list.length];
      if (next) select(next);
    },
    selectPaneTab(index) {
      const panel = paneTabs()[index];
      if (panel) select(panel);
    },
    requestClose(list) {
      const closable = list.filter((p) => registry.get(p.target.kind)?.closable !== false);
      const asks = (p: OpenWorkspacePanel) =>
        isWorkingRootAgent(store, p) || endingTerminal(store, p) !== undefined;
      if (closable.some(asks)) setCloseConfirm(closable);
      else closeNow(closable);
    },
    closeNow,
    toggleSidebar() {
      if (mode() === "compact") {
        setDrawerOpen(!drawerOpen());
        return;
      }
      if (mode() === "desktop") {
        const scope = activeScope();
        const layout = scope ? getDockLayout(scope.workspaceId, scope.serverId) : undefined;
        const rightOpen = layout?.right ? (layout.right.open ?? true) : false;
        if (
          scope &&
          layout?.right &&
          shouldYieldExplorerToNavigation({
            isCompact: false,
            explorerOpen: rightOpen,
            requestedSidebarWidth: sidebarWidth(),
            viewportWidth: windowSize().width,
          })
        ) {
          batch(() => {
            setDockLayout(
              scope.workspaceId,
              { ...layout, right: { ...layout.right!, open: false } },
              scope.serverId,
            );
            setSidebarVisible(true);
          });
          return;
        }
      }
      setSidebarVisible(!sidebarVisible());
    },
    toggleFocusMode() {
      store.updateSettings({ focusMode: !store.settings().focusMode });
    },
    toggleExplorer() {
      if (mode() !== "desktop") {
        setExplorerOpen(leaveFocusMode() || !explorerOpen());
        return;
      }
      toggleDock("right", () => {
        for (const kind of EXPLORER_KINDS) {
          store.openWorkspaceTarget({ kind }, resolvePanelZone(registry.get(kind), "right"));
        }
      });
    },
    toggleBottom() {
      if (mode() !== "desktop") return;
      toggleDock("bottom", () =>
        store.openWorkspaceTarget(
          { kind: "terminal", terminalId: "main" },
          resolvePanelZone(registry.get("terminal"), "bottom"),
        ),
      );
    },
  };
}

/** Closes transient compact surfaces after navigating somewhere else. */
export function dismissCompactSurfaces() {
  batch(() => {
    setDrawerOpen(false);
    setSwitcherOpen(false);
    setExplorerOpen(false);
  });
}

export const ShellContext = context<ShellActions | null>(null);

export function useShell(): ShellActions {
  const shell = ShellContext();
  if (!shell) throw new Error("Shell parts must be rendered inside AppShell");
  return shell;
}
