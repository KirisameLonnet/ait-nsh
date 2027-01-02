// Navigation and tab lifecycle shared by every frame, the menus and the shortcuts.

import { batch, context, windowSize } from "nsh";

import {
  type AitStorePort,
  type DaemonClientPort,
  type InteractionPort,
  isAppTarget,
  type OpenWorkspacePanel,
  type PanelHostZone,
  type PanelRegistryPort,
  resolvePanelZone,
  resolvePreferredZone,
  workspaceTabTargetKey,
  type WorkspaceTabTarget,
} from "@/contracts";
import { clearDraftText, hasDraftAttachments, hasDraftText } from "@/composer";
import { notify } from "@/notifications";
import { isGitWorkspace } from "@/panels/diff";
import { isReadOnly } from "@/panels/files";
import { shownTerminal } from "@/panels/terminal";
import { toast } from "@/ui";

import { shouldYieldExplorerToNavigation } from "./desktop-layout";
import {
  closeDocks,
  closeTabsInLayout,
  DEFAULT_RIGHT_DOCK_SIZE,
  defaultSessionKey,
  displayedPanels,
  groupOf,
  isInDefaultTabGroup,
  movePanelToGroup,
  movePanelToZone as moveLayoutPanelToZone,
  reconcileLayout,
  regionOfPanel,
  splitOff,
  tabGroups,
} from "./dock-layout";
import {
  drawerOpen,
  explorerOpen,
  type ExplorerKind,
  getDockLayout,
  getRightDockMeta,
  rememberActivePanel,
  restoreZoomedPane,
  setAnchorPanelId,
  setCloseConfirm,
  setDockLayout,
  setDrawerOpen,
  setExplorerKind,
  setExplorerOpen,
  setRightDockMeta,
  setSidebarVisible,
  setSwitcherOpen,
  sidebarVisible,
  sidebarWidth,
} from "./state";
import { applyTabOrder, savedTabOrder } from "./tab-order";

export type ShellMode = "desktop" | "tablet" | "compact";

export const EXPLORER_KINDS: readonly ExplorerKind[] = ["changes_tree", "files", "pull_request"];

export interface OpenTargetOptions {
  /** Open into the exact tab group holding this panel (must belong to the active workspace). */
  readonly anchorPanelId?: string;
}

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
  open(target: WorkspaceTabTarget, zone?: PanelHostZone, options?: OpenTargetOptions): void;
  newDraft(anchorPanelId?: string, zone?: PanelHostZone): void;
  /** Splits a new draft off the anchor (or focused) pane, restoring any maximized pane first. */
  splitPane(direction: "right" | "down", anchorPanelId?: string): void;
  /** Moves an existing workspace panel to another dock zone within its own workspace. */
  movePanelToZone(panel: OpenWorkspacePanel, targetZone: PanelHostZone): void;
  /** Splits an existing tab off to the right or down (or opens a new split when alone in its group). */
  splitTab(panel: OpenWorkspacePanel, direction: "right" | "down"): void;
  selectPanel(panel: OpenWorkspacePanel): void;
  /** The next or previous tab of the focused pane. */
  cyclePanel(step: 1 | -1): void;
  /** The tab at `index` of the focused pane. */
  selectPaneTab(index: number): void;
  /** Closes tabs; non-default pane sessions relocate to the top-left default tab bar instead of closing. */
  requestClose(panels: readonly OpenWorkspacePanel[]): void;
  closeNow(
    panels: readonly OpenWorkspacePanel[],
    options?: { readonly closingPane?: boolean },
  ): void;
  /** Closes an entire pane (relocating non-empty sessions when it is not the default pane). */
  closePane(anchorPanelId?: string): void;
  toggleSidebar(): void;
  toggleFocusMode(): void;
  toggleExplorer(): void;
  toggleBottom(): void;
}

/** Whether `(workspaceId, serverId)` (or the active workspace) is backed by a Git checkout. */
export function isWorkspaceGit(
  store: AitStorePort,
  workspaceId?: string | null,
  serverId?: string | null,
): boolean {
  const wId = workspaceId ?? store.activeWorkspaceId();
  const sId = serverId ?? store.activeServerId();
  if (!wId) return false;
  const ws = store.workspaceById(wId, sId ?? undefined);
  if (!ws) return false;
  const project = store
    .projects()
    .find((p) => p.id === ws.projectId && p.serverId === ws.serverId);
  return isGitWorkspace(ws, project);
}

/** Default right-pane tabs when opening the side pane for the first time (non-Git only gets Files). */
export function defaultRightKindsForWorkspace(
  store: AitStorePort,
  workspaceId?: string | null,
  serverId?: string | null,
): readonly ExplorerKind[] {
  return isWorkspaceGit(store, workspaceId, serverId)
    ? ["changes_tree", "files", "pull_request"]
    : ["files"];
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

/** Canonical session key for agent and draft session tabs; `null` for non-session tabs. */
export function sessionKeyForPanel(panel: OpenWorkspacePanel): string | null {
  if (panel.target.kind === "agent") return `agent:${panel.target.agentId}`;
  if (panel.target.kind === "draft") return `draft:${panel.target.draftId}`;
  return null;
}

/** True when a draft tab has neither unsent text nor composer attachments (live or persisted). */
export function isEmptyDraftPanel(
  store: AitStorePort,
  panel: OpenWorkspacePanel,
  interaction?: InteractionPort | null,
): boolean {
  if (panel.target.kind !== "draft") return false;
  const draftId = panel.target.draftId;
  if (interaction?.hasDraftContent?.(panel.serverId, draftId)) return false;
  if (
    hasDraftText(draftId, panel.serverId) ||
    hasDraftAttachments(draftId, panel.serverId) ||
    hasDraftText(draftId) ||
    hasDraftAttachments(draftId)
  ) {
    return false;
  }
  return store.composerAttachments(draftId, panel.serverId).length === 0;
}

/**
 * True when closing `panel` will actually archive a working root agent (i.e. not on desktop, or
 * sitting in the top-left default tab bar). A session closed in a non-default desktop pane relocates
 * back to the default tab bar and is never archived.
 */
export function isArchivingWorkingRootAgent(
  store: AitStorePort,
  panel: OpenWorkspacePanel,
  shellMode: ShellMode = "desktop",
): boolean {
  if (!isWorkingRootAgent(store, panel)) return false;
  if (shellMode !== "desktop") return true;
  const saved = getDockLayout(panel.workspaceId, panel.serverId);
  if (!saved) return true;
  return isInDefaultTabGroup(saved, panel.panelId);
}

/** The terminal that ends with this tab (none for a read-only viewer). */
export function endingTerminal(store: AitStorePort, panel: OpenWorkspacePanel): string | undefined {
  if (panel.target.kind !== "terminal") return undefined;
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
  interaction?: InteractionPort | null,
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
    const center = panels().filter((p) => p.zone === "center" || sessionKeyForPanel(p) != null);
    return scope ? applyTabOrder(center, savedTabOrder(scope.workspaceId, scope.serverId)) : center;
  };
  const currentPanel = () => {
    const scope = activeScope();
    if (!scope) return undefined;
    const all = panels();
    const center = centerPanels();
    const activeId = store.activePanelId(scope.workspaceId, scope.serverId);
    const active = center.find((p) => p.panelId === activeId);
    if (active) return active;
    const layout = getDockLayout(scope.workspaceId, scope.serverId);
    const shown = layout ? displayedPanels(layout) : [];
    const shownCenter = shown.flatMap((id) => center.find((p) => p.panelId === id) ?? [])[0];
    if (shownCenter) return shownCenter;
    if (center.length > 0) return center[center.length - 1];
    return all.find((p) => p.panelId === activeId) ?? all[all.length - 1];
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

  /** The tabs of the focused pane (in any region on desktop; every center tab otherwise). */
  const paneTabs = () => {
    const all = panels();
    const current = focusedPanel() ?? currentPanel();
    const layout =
      mode() === "desktop" && current
        ? getDockLayout(current.workspaceId, current.serverId)
        : undefined;
    const group = layout && current && tabGroups(layout).find((g) => g.panels.includes(current.panelId));
    return group ? group.panels.flatMap((id) => all.find((p) => p.panelId === id) ?? []) : centerPanels();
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

  const open = (target: WorkspaceTabTarget, zone?: PanelHostZone, options?: OpenTargetOptions) => {
    const serverId = store.activeServerId();
    const workspaceId = store.activeWorkspaceId();
    if (!serverId || !workspaceId) {
      if (isAppTarget(target)) store.openWorkspaceTarget(target, "center");
      return;
    }
    const registration = registry.get(target.kind);
    const preferredZone = resolvePreferredZone(store.settings(), target);
    const existingPanels = store.openPanels(workspaceId, serverId);
    const existingLayout = getDockLayout(workspaceId, serverId);

    // Strictly validate anchorPanelId against the active (serverId, workspaceId) so nothing crosses workspaces.
    const validAnchor =
      mode() === "desktop" && options?.anchorPanelId
        ? existingPanels.find((p) => p.panelId === options.anchorPanelId)
        : undefined;
    const anchorRegion =
      validAnchor && existingLayout
        ? regionOfPanel(existingLayout, validAnchor.panelId)
        : validAnchor?.zone ?? null;
    const anchorZone: PanelHostZone | undefined =
      anchorRegion && anchorRegion !== "left" ? anchorRegion : undefined;

    const resolvedZone = resolvePanelZone(
      registration,
      zone ?? anchorZone,
      anchorZone ? undefined : preferredZone,
    );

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

    const panelId = `panel-${workspaceTabTargetKey(target)}`;
    const alreadyOpen = existingPanels.some((p) => p.panelId === panelId);
    const isSessionTarget = target.kind === "agent" || target.kind === "draft";

    batch(() => {
      // Opening a session that is already open selects it where it is instead of moving/duplicating it.
      if (alreadyOpen && isSessionTarget) {
        setAnchorPanelId(null);
        store.selectWorkspacePanel(workspaceId, panelId, serverId);
        rememberActivePanel(workspaceId, panelId, serverId);
        if (mode() === "desktop") {
          const current = getDockLayout(workspaceId, serverId);
          if (current) {
            const nextPanels = store.openPanels(workspaceId, serverId);
            const sessionKey = sessionKeyResolverFor(nextPanels);
            const updated = reconcileLayout(current, nextPanels, {
              activeId: panelId,
              reveal: true,
              sessionKey,
            });
            if (updated !== current) {
              setDockLayout(workspaceId, updated, serverId, { userEdit: true });
            }
          }
        }
        return;
      }

      if (validAnchor) {
        setAnchorPanelId(validAnchor.panelId, workspaceId, serverId);
      } else {
        setAnchorPanelId(null);
      }
      store.openWorkspaceTarget(target, resolvedZone);
      const nextActive = store.activePanelId(workspaceId, serverId);
      if (nextActive) rememberActivePanel(workspaceId, nextActive, serverId);
      if (resolvedZone === "right") {
        setRightDockMeta(workspaceId, { initialized: true, emptyOpen: false }, serverId);
      }
      if (mode() === "desktop") {
        const nextPanels = store.openPanels(workspaceId, serverId);
        const current = getDockLayout(workspaceId, serverId);
        if (current) {
          const byId = new Map(nextPanels.map((p) => [p.panelId, p]));
          const sessionKey = (id: string) => {
            const p = byId.get(id);
            return p ? sessionKeyForPanel(p) : defaultSessionKey(id);
          };
          let updated: ReturnType<typeof reconcileLayout>;
          if (alreadyOpen && validAnchor) {
            updated = movePanelToGroup(current, panelId, validAnchor.panelId, sessionKey);
          } else if (alreadyOpen && zone) {
            updated = moveLayoutPanelToZone(
              current,
              panelId,
              resolvedZone,
              getRightDockMeta(workspaceId, serverId).size,
              sessionKey,
            );
          } else {
            updated = reconcileLayout(current, nextPanels, {
              activeId: nextActive,
              anchorId: validAnchor?.panelId ?? null,
              reveal: true,
              sessionKey,
            });
          }
          if (updated !== current) {
            setDockLayout(workspaceId, updated, serverId, { userEdit: true });
          }
        }
      }
    });
  };

  const sessionKeyResolverFor = (panels: readonly OpenWorkspacePanel[]) => {
    const byId = new Map(panels.map((p) => [p.panelId, p]));
    return (panelId: string): string | null => {
      const found = byId.get(panelId);
      return found ? sessionKeyForPanel(found) : defaultSessionKey(panelId);
    };
  };

  const isEmptyDraftResolverFor = (panels: readonly OpenWorkspacePanel[]) => {
    const byId = new Map(panels.map((p) => [p.panelId, p]));
    return (panelId: string): boolean => {
      const found = byId.get(panelId);
      return found ? isEmptyDraftPanel(store, found, interaction) : false;
    };
  };

  const finalizeClosedPanel = (panel: OpenWorkspacePanel) => {
    if (panel.target.kind === "draft") {
      clearDraftText(panel.target.draftId, panel.serverId);
      interaction?.forgetDraft?.(panel.serverId, panel.target.draftId);
    }
    const archive = isRootAgent(store, panel);
    const terminalId = endingTerminal(store, panel);
    if (terminalId !== undefined) {
      daemon
        .forServer(panel.serverId)
        .terminals(panel.workspaceId)
        .kill(terminalId)
        .catch((error: unknown) => {
          notify({
            id: `terminal-kill:${panel.serverId}:${panel.workspaceId}:${terminalId}`,
            source: "terminal",
            level: "error",
            title: "Could not close terminal",
            body: error instanceof Error ? error.message : String(error),
            scope: { serverId: panel.serverId, workspaceId: panel.workspaceId, terminalId },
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
  };

  const closeNow = (
    list: readonly OpenWorkspacePanel[],
    options?: { readonly closingPane?: boolean },
  ) => {
    if (list.length === 0) return;

    if (mode() === "desktop") {
      const byScope = new Map<
        string,
        { workspaceId: string; serverId: string; panels: OpenWorkspacePanel[] }
      >();
      for (const panel of list) {
        const key = `${panel.serverId}::${panel.workspaceId}`;
        const entry = byScope.get(key) ?? {
          workspaceId: panel.workspaceId,
          serverId: panel.serverId,
          panels: [],
        };
        entry.panels.push(panel);
        byScope.set(key, entry);
      }

      for (const { workspaceId, serverId, panels: scopeClosing } of byScope.values()) {
        if (options?.closingPane === true) restoreZoomedPane(workspaceId, serverId);
        const wsPanels = store.openPanels(workspaceId, serverId);
        const sessionKey = sessionKeyResolverFor(wsPanels);
        const isEmptyDraft = isEmptyDraftResolverFor(wsPanels);
        const currentActive = store.activePanelId(workspaceId, serverId);
        const base = reconcileLayout(getDockLayout(workspaceId, serverId), wsPanels, {
          activeId: currentActive,
          sessionKey,
        });

        const closingIds = scopeClosing.map((p) => p.panelId);
        const closingIdSet = new Set(closingIds);
        const result = closeTabsInLayout(base, closingIds, { sessionKey, isEmptyDraft });
        const closedSet = new Set(result.closedPanelIds);
        const dedupedSet = new Set(result.dedupedPanelIds);
        const reallyClosed = scopeClosing.filter((p) => closedSet.has(p.panelId));
        const droppedDuplicates = scopeClosing.filter((p) => dedupedSet.has(p.panelId));

        // If closing non-session tabs emptied an open right dock, keep the empty quick-open launcher.
        // If a session tab relocated back to default and collapsed the right dock, let it collapse cleanly.
        const rightWasOpen = base.right != null && base.right.open !== false;
        const rightEmptied = rightWasOpen && !result.layout.right;
        const relocatedAny = result.relocatedPanelIds.length > 0 || result.dedupedPanelIds.length > 0;

        let nextActive: string | null = currentActive;
        if (result.focusDefaultPane && result.defaultActivePanelId) {
          nextActive = result.defaultActivePanelId;
        } else if (currentActive && closingIdSet.has(currentActive)) {
          nextActive = result.sourceActivePanelId ?? result.defaultActivePanelId;
        }

        batch(() => {
          if (rightEmptied) {
            setRightDockMeta(
              workspaceId,
              {
                initialized: true,
                emptyOpen: !relocatedAny && options?.closingPane !== true,
                size: base.right?.size ?? DEFAULT_RIGHT_DOCK_SIZE,
              },
              serverId,
            );
          }
          setDockLayout(workspaceId, result.layout, serverId, { userEdit: true });
          for (const panel of reallyClosed) {
            store.closeWorkspacePanel(panel.workspaceId, panel.panelId, panel.serverId);
          }
          for (const panel of droppedDuplicates) {
            store.closeWorkspacePanel(panel.workspaceId, panel.panelId, panel.serverId);
          }
          if (nextActive) {
            store.selectWorkspacePanel(workspaceId, nextActive, serverId);
            rememberActivePanel(workspaceId, nextActive, serverId);
          } else {
            rememberActivePanel(
              workspaceId,
              store.activePanelId(workspaceId, serverId),
              serverId,
            );
          }
        });

        for (const panel of reallyClosed) {
          finalizeClosedPanel(panel);
        }
      }
      return;
    }

    for (const panel of list) {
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
      finalizeClosedPanel(panel);
    }
  };

  const toggleDock = (zone: "right" | "bottom", openPanels: () => void) => {
    const reveal = leaveFocusMode();
    const scope = activeScope();
    if (!scope) return;
    const layout = getDockLayout(scope.workspaceId, scope.serverId);
    const region = layout?.[zone];
    if (layout && region) {
      const nextOpen = reveal || !(region.open ?? true);
      batch(() => {
        setDockLayout(
          scope.workspaceId,
          {
            ...layout,
            [zone]: { ...region, open: nextOpen },
          },
          scope.serverId,
          { userEdit: true },
        );
        if (zone === "right") {
          setRightDockMeta(scope.workspaceId, { initialized: true, emptyOpen: false }, scope.serverId);
        }
      });
      return;
    }
    if (zone === "right") {
      const meta = getRightDockMeta(scope.workspaceId, scope.serverId);
      if (meta.emptyOpen && !reveal) {
        setRightDockMeta(scope.workspaceId, { emptyOpen: false }, scope.serverId);
        return;
      }
      if (meta.initialized) {
        setRightDockMeta(scope.workspaceId, { emptyOpen: true }, scope.serverId);
        return;
      }
    }
    const previous = currentPanel();
    batch(() => {
      setAnchorPanelId(null);
      openPanels();
      if (zone === "right") {
        setRightDockMeta(scope.workspaceId, { initialized: true, emptyOpen: false }, scope.serverId);
      }
      // Opening the dock must not take the selection away from the conversation.
      if (previous) {
        store.selectWorkspacePanel(scope.workspaceId, previous.panelId, scope.serverId);
        rememberActivePanel(scope.workspaceId, previous.panelId, scope.serverId);
      }
    });
  };

  const splitPane = (direction: "right" | "down", anchorPanelId?: string) => {
    if (mode() !== "desktop") return;
    const scope = activeScope();
    const anchorId = anchorPanelId ?? focusedPanel()?.panelId;
    if (!scope || !anchorId) return;
    const { workspaceId, serverId } = scope;
    const existingPanels = store.openPanels(workspaceId, serverId);
    // Strict workspace isolation: anchor must belong to this workspace.
    if (!existingPanels.some((p) => p.panelId === anchorId)) return;
    // A maximized pane would cover the new one.
    restoreZoomedPane(workspaceId, serverId);
    const saved = getDockLayout(workspaceId, serverId);
    const anchorRegion = saved ? regionOfPanel(saved, anchorId) : null;
    const anchorZone: PanelHostZone =
      anchorRegion && anchorRegion !== "left" ? anchorRegion : "center";
    batch(() => {
      const before = new Set(existingPanels.map((p) => p.panelId));
      setAnchorPanelId(anchorId, workspaceId, serverId);
      store.openWorkspaceTarget({ kind: "draft", draftId: `${Date.now()}` }, anchorZone);
      const nextPanels = store.openPanels(workspaceId, serverId);
      const added = nextPanels.find((p) => !before.has(p.panelId));
      if (!added) return;
      const next = reconcileLayout(getDockLayout(workspaceId, serverId), nextPanels, {
        activeId: anchorId,
        anchorId,
      });
      setDockLayout(workspaceId, splitOff(next, added.panelId, direction), serverId, {
        userEdit: true,
      });
      rememberActivePanel(workspaceId, added.panelId, serverId);
    });
  };

  const movePanelToZone = (panel: OpenWorkspacePanel, targetZone: PanelHostZone) => {
    if (mode() !== "desktop") return;
    const { workspaceId, serverId, panelId } = panel;
    const wsPanels = store.openPanels(workspaceId, serverId);
    if (!wsPanels.some((p) => p.panelId === panelId)) return;
    restoreZoomedPane(workspaceId, serverId);
    batch(() => {
      const sessionKey = sessionKeyResolverFor(wsPanels);
      const base = reconcileLayout(getDockLayout(workspaceId, serverId), wsPanels, {
        activeId: store.activePanelId(workspaceId, serverId),
        sessionKey,
      });
      const meta = getRightDockMeta(workspaceId, serverId);
      const next = moveLayoutPanelToZone(base, panelId, targetZone, meta.size, sessionKey);
      setDockLayout(workspaceId, next, serverId, { userEdit: true });
      if (targetZone === "right") {
        setRightDockMeta(
          workspaceId,
          { initialized: true, emptyOpen: false, size: next.right?.size ?? meta.size },
          serverId,
        );
      } else if (!next.right) {
        setRightDockMeta(workspaceId, { emptyOpen: false }, serverId);
      }
      store.selectWorkspacePanel(workspaceId, panelId, serverId);
      rememberActivePanel(workspaceId, panelId, serverId);
    });
  };

  const splitTab = (panel: OpenWorkspacePanel, direction: "right" | "down") => {
    if (mode() !== "desktop") return;
    const { workspaceId, serverId, panelId } = panel;
    const wsPanels = store.openPanels(workspaceId, serverId);
    if (!wsPanels.some((p) => p.panelId === panelId)) return;
    restoreZoomedPane(workspaceId, serverId);
    const base = reconcileLayout(getDockLayout(workspaceId, serverId), wsPanels, {
      activeId: store.activePanelId(workspaceId, serverId),
    });
    const group = groupOf(base, panelId);
    if (group && group.panels.length >= 2) {
      batch(() => {
        setDockLayout(workspaceId, splitOff(base, panelId, direction), serverId, {
          userEdit: true,
        });
        store.selectWorkspacePanel(workspaceId, panelId, serverId);
        rememberActivePanel(workspaceId, panelId, serverId);
      });
      return;
    }
    if (
      store.activeWorkspaceId() === workspaceId &&
      store.activeServerId() === serverId
    ) {
      splitPane(direction, panelId);
    }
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
    newDraft(anchorPanelId, zone) {
      open(
        { kind: "draft", draftId: `${Date.now()}` },
        zone ?? (anchorPanelId ? undefined : "center"),
        anchorPanelId ? { anchorPanelId } : undefined,
      );
    },
    splitPane,
    movePanelToZone,
    splitTab,
    selectPanel: select,
    cyclePanel(step) {
      const list = paneTabs();
      const current = focusedPanel() ?? currentPanel();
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
        isArchivingWorkingRootAgent(store, p, mode()) || endingTerminal(store, p) !== undefined;
      if (closable.some(asks)) setCloseConfirm(closable);
      else closeNow(closable);
    },
    closeNow,
    closePane(anchorPanelId) {
      const scope = activeScope();
      if (!scope) return;
      const targetId = anchorPanelId ?? focusedPanel()?.panelId;
      if (!targetId) return;
      const wsPanels = store.openPanels(scope.workspaceId, scope.serverId);
      const saved = getDockLayout(scope.workspaceId, scope.serverId);
      if (saved && isInDefaultTabGroup(saved, targetId)) return;
      const group = saved ? groupOf(saved, targetId) : undefined;
      const groupPanels = group
        ? group.panels.flatMap((id) => wsPanels.find((p) => p.panelId === id) ?? [])
        : wsPanels.filter((p) => p.panelId === targetId);
      if (groupPanels.length === 0) return;
      const closable = groupPanels.filter((p) => registry.get(p.target.kind)?.closable !== false);
      const asks = (p: OpenWorkspacePanel) =>
        isArchivingWorkingRootAgent(store, p, mode()) || endingTerminal(store, p) !== undefined;
      if (closable.some(asks)) setCloseConfirm(closable, { closingPane: true });
      else closeNow(closable, { closingPane: true });
    },
    toggleSidebar() {
      if (mode() === "compact") {
        setDrawerOpen(!drawerOpen());
        return;
      }
      if (mode() === "desktop") {
        const scope = activeScope();
        const layout = scope ? getDockLayout(scope.workspaceId, scope.serverId) : undefined;
        const rightOpen = layout?.right
          ? (layout.right.open ?? true)
          : scope
            ? getRightDockMeta(scope.workspaceId, scope.serverId).emptyOpen
            : false;
        if (
          scope &&
          rightOpen &&
          shouldYieldExplorerToNavigation({
            isCompact: false,
            explorerOpen: true,
            requestedSidebarWidth: sidebarWidth(),
            viewportWidth: windowSize().width,
          })
        ) {
          batch(() => {
            if (layout?.right) {
              setDockLayout(
                scope.workspaceId,
                { ...layout, right: { ...layout.right, open: false } },
                scope.serverId,
                { userEdit: true },
              );
            } else {
              setRightDockMeta(scope.workspaceId, { emptyOpen: false }, scope.serverId);
            }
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
      const scope = activeScope();
      const kinds = scope
        ? defaultRightKindsForWorkspace(store, scope.workspaceId, scope.serverId)
        : EXPLORER_KINDS;
      toggleDock("right", () => {
        for (const kind of kinds) {
          store.openWorkspaceTarget({ kind }, "right");
        }
      });
    },
    toggleBottom() {
      if (mode() !== "desktop") return;
      toggleDock("bottom", () =>
        store.openWorkspaceTarget(
          { kind: "terminal", terminalId: `${Date.now()}` },
          "bottom",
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
