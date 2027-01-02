// Desktop: resizable sidebar, a WM-style `DockArea` where every panel kind can live, tab, and split
// freely in center / right / bottom (strictly isolated per (serverId, workspaceId)), and status bar.

import type { JSX, ViewRef } from "nsh";
import { batch, cleanup, computed, effect, signal, Text, untracked, View, windowSize } from "nsh";
import {
  createNavStack,
  NavPage,
  // The plain stack: the styled one fills its ground with the page color, over the window's base.
  NavStack,
  TitleBar,
  type DockAreaLayout,
  type DockAreaRef,
  type DockNode,
} from "nsh/base";
import { titleBar } from "nsh/desktop";

import { hostScopedKey, type OpenWorkspacePanel, type PanelHostZone } from "@/contracts";
import { OpenInEditorButton } from "@/desktop/OpenInEditorButton";
import { SettingsNav, SettingsPage } from "@/settings";
import { DESKTOP_TOKENS, IS_APPLE_PLATFORM } from "@/theme";
import {
  IconPanelLeft,
  IconPanelRight,
  LeftSidebar,
  newWorkspaceOpen,
  NewWorkspacePage,
} from "@/sidebar";
import {
  Button,
  CloseIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  DockArea,
  DockDragPreview,
  FileDiffIcon,
  FilesIcon,
  FloatingChrome,
  GitPullRequestIcon,
  IconButton,
  MaximizeIcon,
  MinimizeIcon,
  SplitView,
  SquarePenIcon,
  SquareTerminalIcon,
  tooltipBubble,
} from "@/ui";

import { defaultRightKindsForWorkspace, isWorkspaceGit, sessionKeyForPanel, useShell } from "./actions";
import { AppPanel, appPanel } from "./AppPanel";
import { HomeScreen } from "./HomeScreen";
import {
  ACTIVE_TAB_MIN_WIDTH,
  ChromeTab,
  chromeTabChromeWidth,
  estimateTabTitleWidth,
  FOOT,
  TAB_MAX_WIDTH,
  TAB_MIN_WIDTH,
} from "./ChromeTab";
import {
  applyViewportConstraintsToDockLayout,
  canDesktopAppSidebarShare,
  canExplorerDockFit,
  MAX_SIDEBAR_WIDTH,
  MIN_DESKTOP_CENTER_WIDTH,
  MIN_SIDEBAR_WIDTH,
  resolveDesktopAppContentMinimum,
  resolveDesktopSidebarWidth,
  resolveExplorerSidebarWidth,
} from "./desktop-layout";
import {
  closeDocks,
  dedupeLayoutGroups,
  defaultSessionKey,
  enforceAllowedZones,
  filterLayoutToPanels,
  keepDockOpenState,
  keepRequestedDockSize,
  pickedPanel,
  reconcileLayout,
  regionOfPanel,
  tabGroups,
} from "./dock-layout";
import { PanelHost, panelTitle } from "./PanelHost";
import {
  anchorPanelIdFor,
  getDockLayout,
  getRememberedActivePanel,
  getRightDockMeta,
  registerPaneZoomRestore,
  rememberActivePanel,
  restoreDockLayout,
  setDockLayout,
  setRightDockMeta,
  setSidebarVisible,
  setSidebarWidth,
  sidebarVisible,
  sidebarWidth,
} from "./state";
import { StatusBar } from "./StatusBar";
import {
  allocateHeaderPrefixBudget,
  computeTabEdgeFade,
  isPaneNarrowForEditorButton,
  isPaneNarrowForInlineMaximize,
  MIN_ACTIVE_TAB_VISIBLE_WIDTH,
  STRIP_PATH_MAX_WIDTH,
  type TabEdgeFade,
} from "./tab-bar-layout";
import { NewTabMenu, TabBarOverflowMenu, TabMenuItems } from "./TabMenu";
import { TabOverflowPicker } from "./TabOverflowPicker";
import { Breadcrumb, pagePath } from "./Breadcrumb";
import { TitleBarChrome } from "./TitleBarChrome";

interface WorkspaceScope {
  readonly key: string;
  readonly serverId: string;
  readonly workspaceId: string;
}

export function DesktopShell() {
  const shell = useShell();
  const { store } = shell;
  const sidebarStack = createNavStack(["sidebar"]);
  const detailStack = createNavStack(["workspace"]);
  const focus = () => store.settings().focusMode;
  // Settings is a page: its directory takes the sidebar's place and the workspace waits behind it,
  // hidden but mounted, so coming back finds the same tab at the same scroll position.
  const settingsOpen = () => store.settingsRoute() != null;
  const explorerOpenDesktop = computed(() => {
    if (focus()) return false;
    const workspaceId = store.activeWorkspaceId();
    const serverId = store.activeServerId() ?? undefined;
    if (!workspaceId) return false;
    const saved = getDockLayout(workspaceId, serverId);
    if (saved?.right) return saved.right.open ?? true;
    if (getRightDockMeta(workspaceId, serverId).emptyOpen) return true;
    return store.openPanels(workspaceId, serverId).some((p) => p.zone === "right");
  });
  const viewportWidth = () => windowSize().width;
  const canShareSidebar = computed(() =>
    canDesktopAppSidebarShare({
      contentMinimumWidth: resolveDesktopAppContentMinimum({
        isSettingsRoute: settingsOpen(),
        explorerOpen: explorerOpenDesktop(),
      }),
      requestedSidebarWidth: sidebarWidth(),
      viewportWidth: viewportWidth(),
    }),
  );
  const resolvedSidebarIdeal = computed(() =>
    resolveDesktopSidebarWidth({
      requestedWidth: sidebarWidth(),
      viewportWidth: viewportWidth(),
    }),
  );
  const resolvedSidebarMax = computed(() =>
    viewportWidth() > 0
      ? Math.max(
          MIN_SIDEBAR_WIDTH,
          Math.min(MAX_SIDEBAR_WIDTH, viewportWidth() - MIN_DESKTOP_CENTER_WIDTH),
        )
      : MAX_SIDEBAR_WIDTH,
  );
  const sidebarShown = () => !focus() && sidebarVisible() && canShareSidebar();
  const detailWidth = computed(() => {
    const total = viewportWidth();
    if (total <= 0) return 0;
    return settingsOpen() || sidebarShown() ? Math.max(0, total - resolvedSidebarIdeal()) : total;
  });
  const workspaceScopes = computed<readonly WorkspaceScope[]>(() => {
    const workspaceId = store.activeWorkspaceId();
    const serverId = store.activeServerId();
    if (!workspaceId || !serverId) return [];
    return [{ key: hostScopedKey(serverId, workspaceId), serverId, workspaceId }];
  });

  const sidebarToggle = () => (
    <IconButton
      size="md"
      icon={IconPanelLeft}
      accessibilityLabel="Toggle sidebar"
      tooltip={tooltipBubble(sidebarShown() ? "Hide sidebar" : "Show sidebar")}
      onPress={shell.toggleSidebar}
    />
  );

  const breadcrumb = () => <Breadcrumb path={pagePath(shell)} />;

  // With tabs on screen the strip is the window's top row; other pages keep a titled header.
  const tabbed = () => !newWorkspaceOpen() && !appPanel(store) && workspaceScopes().length > 0;

  const paneGap = DESKTOP_TOKENS.windowPaneGap;

  return (
    // Single continuous window backdrop mounted once at the desktop window root. Sidebar, tab bars,
    // status bar, and gaps between/around floating panels remain transparent over this surface.
    <FloatingChrome chromeRole="window-backdrop" class="min-h-0 flex-1">
      <SplitView
        style={{ backgroundColor: "transparent" }}
        sidebarWidth={{ min: MIN_SIDEBAR_WIDTH, ideal: resolvedSidebarIdeal(), max: resolvedSidebarMax() }}
        columnVisibility={settingsOpen() || sidebarShown() ? "all" : "detailOnly"}
        onColumnVisibilityChange={(visibility) => {
          if (!focus() && !settingsOpen() && canShareSidebar()) setSidebarVisible(visibility !== "detailOnly");
        }}
        sidebar={
          <NavStack state={sidebarStack}>
            {() => (
              <NavPage
                contentBackground={false}
                class="flex-1"
                style={{ backgroundColor: "transparent" }}
              >
                <View
                  class="min-h-0 flex-1"
                  style={{ backgroundColor: "transparent" }}
                  onLayout={(event) => {
                    const width = Math.round(event.bounds.size.width);
                    // A width the window forced is not one the user chose.
                    const ideal = untracked(resolvedSidebarIdeal);
                    const forced = ideal !== untracked(sidebarWidth) && width === ideal;
                    if (!forced && width >= MIN_SIDEBAR_WIDTH && width <= MAX_SIDEBAR_WIDTH) {
                      setSidebarWidth(width);
                    }
                  }}
                >
                  <View
                    class="min-h-0 flex-1"
                    style={{ display: settingsOpen() ? "none" : "flex", flexDirection: "column" }}
                  >
                    <LeftSidebar
                      titleBar={() => (
                        <TitleBarChrome
                          class="border-b-0 bg-transparent"
                          style={{ backgroundColor: "transparent" }}
                          leading={
                            <>
                              {sidebarToggle()}
                              {breadcrumb()}
                            </>
                          }
                        />
                      )}
                    />
                  </View>
                  <If when={settingsOpen()}>
                    <SettingsNav
                      titleBar={() => (
                        <TitleBarChrome
                          class="border-b-0 bg-transparent"
                          style={{ backgroundColor: "transparent" }}
                          leading={breadcrumb()}
                        />
                      )}
                    />
                  </If>
                </View>
              </NavPage>
            )}
          </NavStack>
        }
        detail={
          <NavStack state={detailStack}>
            {() => (
              <NavPage
                contentBackground={false}
                class="flex-1"
                style={{ backgroundColor: "transparent" }}
              >
                <View class="min-h-0 flex-1" style={{ backgroundColor: "transparent" }}>
                  <If
                    when={settingsOpen()}
                    else={
                      <If when={!tabbed()}>
                        <TitleBarChrome
                          class="border-b-0 bg-transparent"
                          style={{ backgroundColor: "transparent" }}
                          leading={
                            <If when={!sidebarShown()}>
                              {sidebarToggle()}
                              {breadcrumb()}
                            </If>
                          }
                        />
                      </If>
                    }
                  >
                    <TitleBarChrome
                      class="border-b-0 bg-transparent"
                      style={{ backgroundColor: "transparent" }}
                    />
                  </If>

                  <If when={settingsOpen()}>
                    <View
                      class="min-h-0 flex-1"
                      style={{
                        paddingRight: paneGap,
                        paddingBottom: paneGap,
                        paddingLeft: sidebarShown() ? 0 : paneGap,
                      }}
                    >
                      <SettingsPage />
                    </View>
                  </If>

                  <View
                    class="min-h-0 flex-1"
                    style={{
                      display: settingsOpen() ? "none" : "flex",
                      flexDirection: "column",
                      backgroundColor: "transparent",
                    }}
                  >
                    <View
                      class="min-h-0 flex-1"
                      style={{
                        paddingRight: paneGap,
                        paddingLeft: sidebarShown() ? 0 : paneGap,
                        paddingBottom: focus() ? paneGap : 0,
                        backgroundColor: "transparent",
                      }}
                    >
                      <If
                        when={newWorkspaceOpen()}
                        else={
                          <If
                            when={appPanel(store)}
                            else={
                              <If when={workspaceScopes().length > 0} else={<NoWorkspace />}>
                                <Each of={workspaceScopes()} key={(scope) => scope.key}>
                                  {(scope) => (
                                    <DockWorkspace
                                      serverId={scope().serverId}
                                      workspaceId={scope().workspaceId}
                                      sidebarToggle={sidebarShown() ? undefined : sidebarToggle}
                                      explorerOpen={explorerOpenDesktop() && canExplorerDockFit(detailWidth())}
                                      detailWidth={detailWidth()}
                                    />
                                  )}
                                </Each>
                              </If>
                            }
                          >
                            <View
                              class="min-h-0 flex-1 overflow-hidden bg-background"
                              style={{
                                borderRadius: DESKTOP_TOKENS.windowPaneRadius,
                                ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
                              }}
                            >
                              <AppPanel />
                            </View>
                          </If>
                        }
                      >
                        <View
                          class="min-h-0 flex-1 overflow-hidden bg-background"
                          style={{
                            borderRadius: DESKTOP_TOKENS.windowPaneRadius,
                            ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
                          }}
                        >
                          <NewWorkspacePage />
                        </View>
                      </If>
                    </View>
                    <If when={!focus()}>
                      <StatusBar />
                    </If>
                  </View>
                </View>
              </NavPage>
            )}
          </NavStack>
        }
      />
    </FloatingChrome>
  );
}

export function NoWorkspace() {
  return (
    <View
      class="min-h-0 flex-1 overflow-hidden bg-background"
      style={{
        borderRadius: DESKTOP_TOKENS.windowPaneRadius,
        ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
      }}
    >
      <HomeScreen />
    </View>
  );
}

/** The groups whose tab bar is the window's top row, left to right. */
function topGroups(node: DockNode): Extract<DockNode, { type: "tabs" }>[] {
  if (node.type === "tabs") return [node];
  const children = node.axis === "horizontal" ? node.children : node.children.slice(0, 1);
  return children.flatMap(topGroups);
}

/** Minimal padding/spacer reserve in a tab bar besides its measured `+` button and end tools. */
const STRIP_RESERVE = 10;
/** Default `+` button width before layout measurement. */
const NEW_TAB_WIDTH = 24;
/** Width of the overflow "All tabs" picker trigger when shown to the left of `+`. */
const ALL_TABS_PICKER_WIDTH = 24;
/** Width of the sidebar-toggle button + prefix padding when the sidebar is collapsed. */
const SIDEBAR_TOGGLE_PREFIX_WIDTH = 44;
/** Default end-tools width before layout measurement. */
const TOOLS_WIDTH = 76;
/** The most a hidden sidebar's tab bar gives to the path before its tabs. */
const STRIP_PATH_WIDTH = STRIP_PATH_MAX_WIDTH;

/** What the active tab shrinks to in the legacy `computeTabWidth` helper. */
const ACTIVE_TAB_FLOOR = 96;

export interface NaturalTabSizingSpec {
  readonly id: string;
  readonly naturalWidth: number;
  readonly active: boolean;
}

/**
 * Natural-width-first sizing for every tab in a desktop tab bar:
 * - While all tabs fit (`sum(wanted) <= availableWidth`), every tab gets its exact natural content
 *   width (capped at `TAB_MAX_WIDTH`) with zero truncation.
 * - Only when they cannot all fit do tabs shrink together proportionally toward their floors
 *   (`MIN_ACTIVE_TAB_VISIBLE_WIDTH` = 120pt for active, `TAB_MIN_WIDTH` = 72pt for inactive,
 *   never growing a short tab past its natural width).
 */
export function computeNaturalTabWidths(
  tabs: readonly NaturalTabSizingSpec[],
  availableWidth: number,
): readonly number[] {
  if (tabs.length === 0) return [];
  const room = Math.max(0, Math.floor(availableWidth));
  const wanted = tabs.map((t) => Math.min(TAB_MAX_WIDTH, Math.max(1, Math.ceil(t.naturalWidth))));
  const totalWanted = wanted.reduce((a, b) => a + b, 0);
  if (totalWanted <= room) return wanted;

  const floors = tabs.map((t, i) =>
    Math.min(wanted[i]!, t.active ? MIN_ACTIVE_TAB_VISIBLE_WIDTH : TAB_MIN_WIDTH),
  );
  const totalFloor = floors.reduce((a, b) => a + b, 0);
  if (room <= totalFloor) return floors;

  const excess = room - totalFloor;
  const needs = wanted.map((w, i) => Math.max(0, w - floors[i]!));
  const totalNeed = needs.reduce((a, b) => a + b, 0);
  if (totalNeed <= 0) return floors;

  const result = floors.map((f, i) => f + Math.floor((excess * needs[i]!) / totalNeed));
  let rem = room - result.reduce((a, b) => a + b, 0);
  const order = needs
    .map((need, i) => ({ i, frac: ((excess * need) % totalNeed) / totalNeed }))
    .sort((a, b) => b.frac - a.frac);
  for (const { i } of order) {
    if (rem <= 0) break;
    if (result[i]! < wanted[i]!) {
      result[i]! += 1;
      rem -= 1;
    }
  }
  return result;
}

/**
 * Width of one tab in a desktop tab bar: the active tab wants `ACTIVE_TAB_MIN_WIDTH`
 * (140pt) and gives way to 96pt, inactive tabs to `TAB_MIN_WIDTH` (72pt); past that the strip scrolls.
 */
export function computeTabWidth(
  panelCount: number,
  availableWidth: number,
  active: boolean,
): number {
  const room = Math.max(0, availableWidth);
  if (panelCount <= 1) {
    // Alone it gives way instead of scrolling: cut off, it would lose its corner and close button.
    return Math.max(TAB_MIN_WIDTH, Math.min(TAB_MAX_WIDTH, room));
  }
  const equal = Math.floor(room / panelCount);
  if (equal >= ACTIVE_TAB_MIN_WIDTH) {
    return Math.min(TAB_MAX_WIDTH, equal);
  }
  const chosen = Math.max(ACTIVE_TAB_FLOOR, Math.min(ACTIVE_TAB_MIN_WIDTH, room - (panelCount - 1) * TAB_MIN_WIDTH));
  if (active) return chosen;
  const remaining = Math.floor((room - chosen) / (panelCount - 1));
  return Math.max(TAB_MIN_WIDTH, Math.min(TAB_MAX_WIDTH, remaining));
}

/** Empty right-dock launcher shown when the right dock is open with no remaining tabs. */
function RightEmptyDock(props: {
  serverId: string;
  workspaceId: string;
  width: number;
}) {
  const shell = useShell();
  const kinds = () => defaultRightKindsForWorkspace(shell.store, props.workspaceId, props.serverId);
  const entryMeta = (kind: "changes_tree" | "files" | "pull_request") => {
    switch (kind) {
      case "changes_tree":
        return { label: "Changes", icon: FileDiffIcon };
      case "files":
        return { label: "Files", icon: FilesIcon };
      case "pull_request":
        return { label: "Pull request", icon: GitPullRequestIcon };
    }
  };
  return (
    <View
      testID="right-dock-empty"
      class="min-h-0 shrink-0 flex-col bg-transparent"
      style={{
        width: props.width,
        marginLeft: DESKTOP_TOKENS.windowPaneGap,
      }}
    >
      <TitleBar class="relative h-10 items-center gap-1 pr-1 pl-1">
        <View class="h-[32px] self-end items-center justify-center">
          <NewTabMenu zone="right" />
        </View>
        <View class="h-full min-w-4 flex-1" />
        <IconButton
          size="md"
          icon={IconPanelRight}
          variant="secondary"
          accessibilityLabel="Toggle explorer"
          tooltip={tooltipBubble("Explorer")}
          onPress={shell.toggleExplorer}
        />
      </TitleBar>
      <View
        class="min-h-0 flex-1 items-center justify-center gap-3 overflow-hidden bg-background px-5"
        style={{
          borderRadius: DESKTOP_TOKENS.windowPaneRadius,
          ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
        }}
      >
        <Text class="text-xs text-muted-foreground">No side tabs open</Text>
        <View class="w-full max-w-[200px] gap-1.5">
          <Each of={kinds()} key={(kind) => kind}>
            {(kind) => {
              const meta = entryMeta(kind());
              return (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={meta.icon}
                  onPress={() => shell.open({ kind: kind() }, "right")}
                >
                  {meta.label}
                </Button>
              );
            }}
          </Each>
        </View>
      </View>
    </View>
  );
}

/** One `DockArea` per (serverId, workspaceId); its arrangement is persisted in Storage. */
function DockWorkspace(props: {
  serverId: string;
  workspaceId: string;
  /** Set while the sidebar is hidden: the leftmost tab bar then starts with this. */
  sidebarToggle?: () => JSX.Element;
  explorerOpen: boolean;
  detailWidth: number;
}) {
  const shell = useShell();
  const { store } = shell;
  const serverId = untracked(() => props.serverId);
  const workspaceId = untracked(() => props.workspaceId);
  const panels = () => store.openPanels(workspaceId, serverId);
  const byId = (panelId: string) => panels().find((p) => p.panelId === panelId);
  const allowedZonesFor = (panelId: string) => {
    const panel = byId(panelId);
    return panel ? shell.registry.get(panel.target.kind)?.allowedZones : undefined;
  };
  const sessionKeyFor = (panelId: string) => {
    const panel = byId(panelId);
    return panel ? sessionKeyForPanel(panel) : defaultSessionKey(panelId);
  };
  let area: DockAreaRef | undefined;
  let lastActive: string | null = null;

  void restoreDockLayout(workspaceId, serverId);
  // Re-apply an out-of-tree remembered panel when switching back from compact mode.
  const remembered = untracked(() => getRememberedActivePanel(workspaceId, serverId));
  if (
    remembered &&
    untracked(() => store.activePanelId(workspaceId, serverId)) !== remembered &&
    untracked(panels).some((p) => p.panelId === remembered)
  ) {
    store.selectWorkspacePanel(workspaceId, remembered, serverId);
  }

  const reconciled = (previous: DockAreaLayout | undefined, reveal: boolean) =>
    reconcileLayout(previous, panels(), {
      activeId: store.activePanelId(workspaceId, serverId),
      anchorId: untracked(() => anchorPanelIdFor(workspaceId, serverId)),
      reveal,
      allowedZones: allowedZonesFor,
      sessionKey: sessionKeyFor,
    });

  // Opening, closing and selecting come from the store; arranging comes from the user. Both land in
  // one saved layout. `reconcileLayout` is idempotent and returns its input when nothing changes.
  effect(() => {
    const activeId = store.activePanelId(workspaceId, serverId);
    const saved = getDockLayout(workspaceId, serverId);
    const next = reconciled(saved, activeId !== lastActive);
    lastActive = activeId;
    if (activeId) untracked(() => rememberActivePanel(workspaceId, activeId, serverId));
    if (next !== saved) untracked(() => setDockLayout(workspaceId, next, serverId));
  });

  const dockWidth = signal(0);
  const zoomedGroup = signal<number | null>(null);
  const effectiveDetailWidth = () => (dockWidth() > 0 ? dockWidth() : props.detailWidth);

  const layout = computed(() => {
    const saved = getDockLayout(workspaceId, serverId) ?? reconciled(undefined, false);
    const base = store.settings().focusMode ? closeDocks(saved) : saved;
    return applyViewportConstraintsToDockLayout(base, effectiveDetailWidth());
  });
  const rightMeta = () => getRightDockMeta(workspaceId, serverId);
  const hasRightPanels = computed(() => {
    const right = layout().right;
    return right != null && tabGroups({ center: right.layout }).length > 0;
  });
  const rightOpen = () => {
    const right = layout().right;
    return right != null && (right.open ?? true) && hasRightPanels();
  };
  const rightEmptyShown = computed(
    () =>
      !store.settings().focusMode &&
      !hasRightPanels() &&
      rightMeta().emptyOpen &&
      canExplorerDockFit(effectiveDetailWidth()),
  );
  const rightEmptyWidth = computed(() =>
    resolveExplorerSidebarWidth({
      requestedWidth: rightMeta().size,
      containerWidth: effectiveDetailWidth(),
    }),
  );
  const visiblePaneCount = computed(() => {
    const current = layout();
    const center = tabGroups({ center: current.center }).length;
    const right = rightOpen() ? tabGroups({ center: current.right!.layout }).length : 0;
    const bottom =
      current.bottom && (current.bottom.open ?? true)
        ? tabGroups({ center: current.bottom.layout }).length
        : 0;
    return center + right + bottom;
  });
  const togglePaneMaximized = (group: number) => {
    area?.toggleZoom(group);
    zoomedGroup.update((current) => (current === group ? null : group));
    void area?.zoomedGroup().then((next) => zoomedGroup.set(next));
  };
  cleanup(
    registerPaneZoomRestore(
      workspaceId,
      () => {
        const zoomed = untracked(() => zoomedGroup());
        if (zoomed != null) togglePaneMaximized(zoomed);
      },
      serverId,
    ),
  );

  const onLayoutChange = (reported: DockAreaLayout) => {
    // Hard workspace boundary: reject any foreign panel ids not belonging to (serverId, workspaceId).
    const allowedIds = new Set(panels().map((p) => p.panelId));
    const scoped = dedupeLayoutGroups(filterLayoutToPanels(reported, allowedIds), sessionKeyFor);
    const shown = layout();
    const chosen = pickedPanel(shown, scoped);
    const normalized = dedupeLayoutGroups(
      enforceAllowedZones(
        keepRequestedDockSize(scoped, shown, getDockLayout(workspaceId, serverId)),
        allowedZonesFor,
        (id) => byId(id)?.zone ?? "center",
      ),
      sessionKeyFor,
    );
    const forceClosed = store.settings().focusMode || !canExplorerDockFit(effectiveDetailWidth());
    batch(() => {
      setDockLayout(
        workspaceId,
        forceClosed
          ? keepDockOpenState(normalized, getDockLayout(workspaceId, serverId))
          : normalized,
        serverId,
        { userEdit: true },
      );
      if (normalized.right && tabGroups({ center: normalized.right.layout }).length > 0) {
        setRightDockMeta(workspaceId, { initialized: true, emptyOpen: false }, serverId);
      }
      if (chosen) {
        store.selectWorkspacePanel(workspaceId, chosen, serverId);
        rememberActivePanel(workspaceId, chosen, serverId);
      }
    });
  };

  // A press inside a pane, or on the tab it already shows, changes no layout: select it here.
  const focusPanel = (panelId: string) => {
    if (store.activePanelId(workspaceId, serverId) !== panelId) {
      store.selectWorkspacePanel(workspaceId, panelId, serverId);
      rememberActivePanel(workspaceId, panelId, serverId);
    }
  };

  const groupOf = (panelId: string) => {
    const find = (node: DockNode): Extract<DockNode, { type: "tabs" }> | null => {
      if (node.type === "tabs") return node.panels.includes(panelId) ? node : null;
      for (const child of node.children) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const current = layout();
    return (
      find(current.center) ??
      (current.right && find(current.right.layout)) ??
      (current.bottom && find(current.bottom.layout)) ??
      null
    );
  };
  const regionOf = (panelId: string): PanelHostZone => {
    const found = regionOfPanel(layout(), panelId);
    if (found && found !== "left") return found;
    return byId(panelId)?.zone ?? "center";
  };
  const siblings = (panelId: string): readonly OpenWorkspacePanel[] =>
    (groupOf(panelId)?.panels ?? []).flatMap((id) => byId(id) ?? []);

  const topRow = () => {
    const current = layout();
    const center = topGroups(current.center);
    return rightOpen() ? [...center, ...topGroups(current.right!.layout)] : center;
  };
  // The handles lie over the panes and take no room, so a pane with a neighbor on its left leaves
  // the gap itself. Above a pane its own tab bar already shows the base.
  const insetPanels = computed(() => {
    const found = new Set<string>();
    const visit = (node: DockNode, inset: boolean) => {
      if (node.type === "tabs") {
        if (inset) for (const id of node.panels) found.add(id);
        return;
      }
      node.children.forEach((child, index) =>
        visit(child, inset || (node.axis === "horizontal" && index > 0)),
      );
    };
    const current = layout();
    visit(current.center, false);
    if (current.right) visit(current.right.layout, true);
    if (current.bottom) visit(current.bottom.layout, false);
    return found;
  });
  const edgeGap = (panelId: string) =>
    insetPanels().has(panelId) ? DESKTOP_TOKENS.windowPaneGap : 0;
  const holds = (group: { panels: string[] } | undefined, panelId: string) =>
    group?.panels.includes(panelId) ?? false;
  const inTopRow = (panelId: string) => topRow().some((group) => holds(group, panelId));
  const leftmost = (panelId: string) => holds(topRow()[0], panelId);
  const rightmostCenter = (panelId: string) => holds(topGroups(layout().center).at(-1), panelId);
  const rightmost = (panelId: string) => !rightEmptyShown() && holds(topRow().at(-1), panelId);

  // Every group shares the exact same natural-width-first tab sizing: natural content width while
  // everything fits, shrinking together only when the strip runs out of space.
  const widths = signal<ReadonlyMap<string, number>>(new Map());
  const tools = signal<ReadonlyMap<string, number>>(new Map());
  const addButtons = signal<ReadonlyMap<string, number>>(new Map());
  const prefixWidths = signal<ReadonlyMap<string, number>>(new Map());
  const naturalTextWidths = signal<ReadonlyMap<string, number>>(new Map());
  const tabEdgeFades = signal<ReadonlyMap<string, TabEdgeFade>>(new Map());
  const tabRefs = new Map<string, ViewRef>();
  const prefixRefs = new Map<string, ViewRef>();
  const toolbarRefs = new Map<string, ViewRef>();
  let fadeMeasureScheduled = false;

  const groupMeasureKey = (panelId: string) => groupOf(panelId)?.panels[0] ?? panelId;
  const paneWidthOf = (panelId: string): number | undefined => {
    const group = groupOf(panelId);
    const shown = group?.panels[group.activeIndex ?? 0];
    const measured = shown ? widths().get(shown) : undefined;
    if (measured != null && measured > 0) return measured;
    const total = effectiveDetailWidth();
    if (total <= 0) return undefined;
    return visiblePaneCount() <= 1 ? Math.max(0, total - DESKTOP_TOKENS.windowPaneGap * 2) : undefined;
  };
  const naturalTabWidthFor = (id: string, first: boolean, active: boolean) => {
    const entry = byId(id);
    const closable = entry ? shell.registry.get(entry.target.kind)?.closable !== false : true;
    const measured = naturalTextWidths().get(id);
    const textWidth = measured ?? estimateTabTitleWidth(entry ? panelTitle(shell, entry) : "");
    return Math.min(TAB_MAX_WIDTH, chromeTabChromeWidth(first, active, closable) + textWidth);
  };
  const headerPrefixBudgetFor = (panelId: string) => {
    const group = groupOf(panelId);
    const showPrefix = leftmost(panelId) && props.sidebarToggle != null;
    const chrome = titleBar();
    const gKey = group?.panels[0] ?? panelId;
    const paneWidth = paneWidthOf(panelId) ?? 0;
    const shownId = group?.panels[group.activeIndex ?? 0] ?? panelId;
    const activeNatural = naturalTabWidthFor(
      shownId,
      group?.panels[0] === shownId,
      true,
    );
    const toolbarFixed =
      STRIP_RESERVE +
      (tools().get(gKey) ?? TOOLS_WIDTH) +
      (addButtons().get(gKey) ?? NEW_TAB_WIDTH);
    return allocateHeaderPrefixBudget({
      paneWidth,
      fullPath: pagePath(shell),
      showPrefix,
      trafficLightsLeft: showPrefix ? chrome.left : 0,
      trafficLightsRight: rightmost(panelId) ? chrome.right : 0,
      sidebarToggleWidth: SIDEBAR_TOGGLE_PREFIX_WIDTH,
      toolbarWidth: toolbarFixed,
      activeTabNaturalWidth: activeNatural,
    });
  };
  const groupStripInfo = (panelId: string) => {
    const group = groupOf(panelId);
    const width = paneWidthOf(panelId);
    if (!group || !width) return null;
    const chrome = titleBar();
    const gKey = group.panels[0] ?? panelId;
    const budget = headerPrefixBudgetFor(panelId);
    const measuredPrefix = prefixWidths().get(gKey);
    // Use actual measured prefix width when it fits within the allocated budget, else the budget cap.
    const prefixReserve =
      leftmost(panelId) && props.sidebarToggle
        ? measuredPrefix != null
          ? Math.min(measuredPrefix, budget.reservedPrefixWidth)
          : budget.reservedPrefixWidth
        : 0;
    const baseToolbarReserve =
      STRIP_RESERVE +
      (tools().get(gKey) ?? TOOLS_WIDTH) +
      (addButtons().get(gKey) ?? NEW_TAB_WIDTH) +
      (rightmost(panelId) ? chrome.right : 0);
    // Neighbours share the room of their feet.
    const shared = (group.panels.length - 1) * FOOT;
    const roomWithoutPicker = Math.max(
      MIN_ACTIVE_TAB_VISIBLE_WIDTH,
      width - baseToolbarReserve - prefixReserve + shared,
    );
    const specs: NaturalTabSizingSpec[] = group.panels.map((id, i) => ({
      id,
      naturalWidth: naturalTabWidthFor(id, i === 0, i === (group.activeIndex ?? 0)),
      active: i === (group.activeIndex ?? 0),
    }));
    const totalNatural = specs.reduce((acc, s) => acc + Math.min(TAB_MAX_WIDTH, Math.ceil(s.naturalWidth)), 0);
    const overflowing = totalNatural > roomWithoutPicker;
    const room = overflowing
      ? Math.max(MIN_ACTIVE_TAB_VISIBLE_WIDTH, roomWithoutPicker - ALL_TABS_PICKER_WIDTH)
      : roomWithoutPicker;
    return { group, specs, room, overflowing };
  };
  const isGroupOverflowing = (panelId: string) => groupStripInfo(panelId)?.overflowing ?? false;
  const tabWidth = (panelId: string, active: boolean) => {
    const info = groupStripInfo(panelId);
    if (!info) {
      const group = groupOf(panelId);
      return naturalTabWidthFor(panelId, group?.panels[0] === panelId, active);
    }
    const { group, room } = info;
    const specs: NaturalTabSizingSpec[] = group.panels.map((id, i) => ({
      id,
      naturalWidth: naturalTabWidthFor(id, i === 0, id === panelId ? active : i === (group.activeIndex ?? 0)),
      active: id === panelId ? active : i === (group.activeIndex ?? 0),
    }));
    const idx = group.panels.indexOf(panelId);
    if (idx < 0) return naturalTabWidthFor(panelId, false, active);
    return computeNaturalTabWidths(specs, room)[idx] ?? TAB_MIN_WIDTH;
  };
  const revealTab = (panelId: string) => {
    tabRefs.get(panelId)?.reveal({ horizontal: "nearest", animated: false });
    scheduleEdgeFadeRefresh();
  };
  const scheduleEdgeFadeRefresh = () => {
    if (fadeMeasureScheduled) return;
    fadeMeasureScheduled = true;
    queueMicrotask(() => {
      fadeMeasureScheduled = false;
      const groups = tabGroups(untracked(layout));
      void Promise.all(
        groups.map(async (group) => {
          const gKey = group.panels[0];
          if (!gKey) return [];
          const pRef = prefixRefs.get(gKey);
          const tRef = toolbarRefs.get(gKey);
          if (!pRef || !tRef) return [];
          const [pRect, tRect] = await Promise.all([pRef.measure(), tRef.measure()]);
          if (!pRect || !tRect) return [];
          const stripLeft = pRect.pagePosition.x + pRect.bounds.size.width;
          const stripRight = tRect.pagePosition.x;
          const entries = await Promise.all(
            group.panels.map(async (id) => {
              const ref = tabRefs.get(id);
              const rect = ref ? await ref.measure() : null;
              if (!rect) return [id, null] as const;
              return [
                id,
                computeTabEdgeFade(
                  rect.pagePosition.x,
                  rect.bounds.size.width,
                  stripLeft,
                  stripRight,
                ),
              ] as const;
            }),
          );
          return entries;
        }),
      ).then((all) => {
        const next = new Map<string, TabEdgeFade>();
        for (const groupEntries of all) {
          for (const [id, fade] of groupEntries) {
            if (fade && (fade.fadeLeft || fade.fadeRight)) next.set(id, fade);
          }
        }
        const prev = untracked(tabEdgeFades);
        let same = prev.size === next.size;
        if (same) {
          for (const [id, f] of next) {
            const p = prev.get(id);
            if (!p || p.maskImage !== f.maskImage || p.fadeLeft !== f.fadeLeft || p.fadeRight !== f.fadeRight) {
              same = false;
              break;
            }
          }
        }
        if (!same) tabEdgeFades.set(next);
      });
    });
  };
  effect(() => {
    layout();
    widths();
    naturalTextWidths();
    store.activePanelId(workspaceId, serverId);
    untracked(scheduleEdgeFadeRefresh);
  });
  const gitWorkspace = () => isWorkspaceGit(store, workspaceId, serverId);

  return (
    <View
      class="min-h-0 flex-1 flex-row"
      onLayout={(event) => {
        const w = Math.round(event.bounds.size.width);
        if (w > 0) dockWidth.set(w);
      }}
    >
      <DockArea
        ref={(node) => (area = node)}
        class="min-h-0 min-w-0 flex-1 bg-transparent"
        style={{ backgroundColor: "transparent" }}
        compact={false}
        layout={layout()}
        onLayoutChange={(event) => onLayoutChange(event.layout)}
        panels={panels().map((p) => ({
          id: p.panelId,
          closable: shell.registry.get(p.target.kind)?.closable !== false,
        }))}
        // Transparent chrome over the unified window backdrop; active tab fuses into its solid panel.
        tabBarClass="h-10 items-end gap-0 border-b-0 bg-transparent"
        tabBarStyle={{ backgroundColor: "transparent", borderBottomWidth: 0 }}
        tabClass="shrink-0 -ml-1.5 first:ml-0"
        groupClass="bg-transparent"
        groupStyle={{ backgroundColor: "transparent" }}
        dockClass="bg-transparent"
        dockStyle={{ backgroundColor: "transparent" }}
        contentClass="bg-transparent"
        contentStyle={{ backgroundColor: "transparent" }}
        // Dividers are pure gaps showing the window backdrop; hover shows the native resize cursor.
        handleClass="bg-transparent"
        handleStyle={{ backgroundColor: "transparent" }}
        handleThumbClass="bg-transparent"
        handleThumbStyle={{ opacity: 0 }}
        renderPanel={(panel) => {
          const isFirstTab = () => groupOf(panel.id)?.panels[0] === panel.id;
          return (
            <View
              class="min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
              style={{
                marginLeft: edgeGap(panel.id),
                borderRadius: DESKTOP_TOKENS.windowPaneRadius,
                borderTopLeftRadius: isFirstTab() ? 0 : DESKTOP_TOKENS.windowPaneRadius,
                ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
              }}
              onTouchStartCapture={() => focusPanel(panel.id)}
              onLayout={(event) => {
                const width = Math.round(event.bounds.size.width);
                if (width > 0 && untracked(widths).get(panel.id) !== width) {
                  widths.set(new Map(untracked(widths)).set(panel.id, width));
                }
              }}
            >
              <PanelHost panel={byId(panel.id)} />
            </View>
          );
        }}
        renderDragPreview={(tab) => {
          const entry = byId(tab.panel);
          return <DockDragPreview title={entry ? panelTitle(shell, entry) : ""} />;
        }}
        renderTab={(tab) => (
          <If when={byId(tab.panel)}>
            {(entry) => (
              <ContextMenu>
                <ContextMenuTrigger
                  focusable={false}
                  onTouchStartCapture={() => {
                    if (tab.active) focusPanel(tab.panel);
                  }}
                >
                  <ChromeTab
                    panel={entry()}
                    active={tab.active}
                    width={tabWidth(tab.panel, tab.active)}
                    first={groupOf(tab.panel)?.panels[0] === tab.panel}
                    edgeFade={tabEdgeFades().get(tab.panel)}
                    tabRef={(node) => {
                      tabRefs.set(tab.panel, node);
                    }}
                    onScrollActivity={scheduleEdgeFadeRefresh}
                    onNaturalTextWidth={(w) => {
                      if (untracked(naturalTextWidths).get(tab.panel) !== w) {
                        naturalTextWidths.set(new Map(untracked(naturalTextWidths)).set(tab.panel, w));
                      }
                    }}
                    onClose={
                      // `tab.closable` is false for a lone tab, but closing goes through the store.
                      shell.registry.get(entry().target.kind)?.closable !== false
                        ? () => shell.requestClose([entry()])
                        : undefined
                    }
                  />
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <TabMenuItems
                    panel={entry()}
                    siblings={siblings(tab.panel)}
                    region={regionOf(tab.panel)}
                  />
                </ContextMenuContent>
              </ContextMenu>
            )}
          </If>
        )}
        renderTabBarPrefix={(tab) => {
          const budget = () => headerPrefixBudgetFor(tab.panel);
          return (
            <View
              ref={(node) => {
                prefixRefs.set(groupMeasureKey(tab.panel), node);
              }}
              class="relative h-10 shrink-0 flex-row items-center"
              style={{ paddingLeft: edgeGap(tab.panel) }}
              onLayout={(event) => {
                const width = Math.ceil(event.bounds.size.width);
                const gKey = groupMeasureKey(tab.panel);
                if (untracked(prefixWidths).get(gKey) !== width) {
                  prefixWidths.set(new Map(untracked(prefixWidths)).set(gKey, width));
                }
              }}
            >
              <If when={leftmost(tab.panel) && props.sidebarToggle}>
                <TitleBar
                  class={`h-10 shrink-0 items-center ${budget().path.length > 0 ? "pr-2 pl-1.5" : "pr-1 pl-1.5"}`}
                >
                  {props.sidebarToggle?.()}
                  <If when={budget().path.length > 0}>
                    <Breadcrumb path={budget().path} maxWidth={budget().pathMaxWidth} />
                  </If>
                </TitleBar>
              </If>
            </View>
          );
        }}
        renderToolbar={(tab) => {
          const filePathOf = (panel: OpenWorkspacePanel | undefined) =>
            panel?.target.kind === "file" ? panel.target.path : undefined;
          const canMaximize = () => visiblePaneCount() > 1 || zoomedGroup() === tab.group;
          const foldMaximizeIntoMenu = () =>
            canMaximize() && isPaneNarrowForInlineMaximize(paneWidthOf(tab.panel));
          const showEditorButton = () =>
            rightmostCenter(tab.panel) && !isPaneNarrowForEditorButton(paneWidthOf(tab.panel));
          const buttons = () => (
            <>
              <View
                ref={(node) => {
                  toolbarRefs.set(groupMeasureKey(tab.panel), node);
                }}
                class="h-[32px] shrink-0 self-end flex-row items-center gap-0.5"
              >
                <If when={isGroupOverflowing(tab.panel)}>
                  <TabOverflowPicker
                    panels={siblings(tab.panel)}
                    activePanelId={tab.panel}
                    onSelectPanel={(panel) => {
                      shell.selectPanel(panel);
                      revealTab(panel.panelId);
                    }}
                  />
                </If>
                <View
                  class="shrink-0"
                  onLayout={(event) => {
                    const width = Math.ceil(event.bounds.size.width);
                    const gKey = groupMeasureKey(tab.panel);
                    if (width > 0 && untracked(addButtons).get(gKey) !== width) {
                      addButtons.set(new Map(untracked(addButtons)).set(gKey, width));
                    }
                  }}
                >
                  <NewTabMenu anchorPanelId={tab.panel} />
                </View>
              </View>
              <View class="h-full min-w-1 flex-1" />
              <View
                class="shrink-0 flex-row items-center gap-0.5"
                onLayout={(event) => {
                  const width = Math.ceil(event.bounds.size.width);
                  const gKey = groupMeasureKey(tab.panel);
                  if (untracked(tools).get(gKey) === width) return;
                  tools.set(new Map(untracked(tools)).set(gKey, width));
                }}
              >
                <If
                  when={store.settings().focusMode}
                  else={
                    <>
                      <If when={canMaximize() && !foldMaximizeIntoMenu()}>
                        <IconButton
                          size="sm"
                          class="h-6 w-6 min-w-0 p-0"
                          icon={zoomedGroup() === tab.group ? MinimizeIcon : MaximizeIcon}
                          variant={zoomedGroup() === tab.group ? "secondary" : "ghost"}
                          accessibilityLabel={
                            zoomedGroup() === tab.group ? "Restore pane" : "Maximize pane"
                          }
                          tooltip={tooltipBubble(
                            zoomedGroup() === tab.group ? "Restore pane" : "Maximize pane",
                          )}
                          onPress={() => togglePaneMaximized(tab.group)}
                        />
                      </If>
                      <TabBarOverflowMenu
                        agentId={
                          byId(tab.panel)?.target.kind === "agent"
                            ? (byId(tab.panel)!.target as { kind: "agent"; agentId: string }).agentId
                            : undefined
                        }
                        maximizeAction={
                          foldMaximizeIntoMenu()
                            ? {
                                zoomed: zoomedGroup() === tab.group,
                                onToggle: () => togglePaneMaximized(tab.group),
                              }
                            : undefined
                        }
                        onSplitRight={() => shell.splitPane("right", tab.panel)}
                        onSplitDown={() => shell.splitPane("down", tab.panel)}
                      />
                    </>
                  }
                >
                  <IconButton
                    size="sm"
                    class="h-6 w-6 min-w-0 p-0"
                    icon={CloseIcon}
                    accessibilityLabel="Exit focus mode"
                    tooltip={tooltipBubble("Exit focus mode")}
                    onPress={shell.toggleFocusMode}
                  />
                </If>
                <If when={showEditorButton()}>
                  <OpenInEditorButton filePath={filePathOf(byId(tab.panel))} />
                </If>
                <If when={rightmost(tab.panel)}>
                  <IconButton
                    size="sm"
                    class="h-6 w-6 min-w-0 p-0"
                    icon={IconPanelRight}
                    variant={props.explorerOpen ? "secondary" : "ghost"}
                    accessibilityLabel="Toggle explorer"
                    tooltip={tooltipBubble("Explorer")}
                    onPress={shell.toggleExplorer}
                  />
                </If>
              </View>
            </>
          );
          // A bar in the window's top row drags the window and keeps clear of its buttons.
          return (
              <If when={inTopRow(tab.panel)} else={<View class="relative h-10 flex-row items-center gap-0.5 pr-1 pl-0.5">{buttons()}</View>}>
                <TitleBar class="relative h-10 items-center gap-0.5 pr-1 pl-0.5">
                  {buttons()}
                </TitleBar>
              </If>
          );
        }}
        renderEmpty={() => (
          <View class="min-h-0 flex-1 flex-col bg-transparent">
            <TitleBar class="relative h-10 items-center gap-1 pr-1 pl-2">
              <If when={props.sidebarToggle}>
                {props.sidebarToggle?.()}
                <Breadcrumb path={pagePath(shell)} maxWidth={STRIP_PATH_WIDTH} />
              </If>
              <View class="flex-1" />
              <OpenInEditorButton />
              <If when={!rightOpen() && !rightEmptyShown()}>
                <IconButton
                  size="md"
                  icon={IconPanelRight}
                  variant={props.explorerOpen ? "secondary" : "ghost"}
                  accessibilityLabel="Toggle explorer"
                  tooltip={tooltipBubble("Explorer")}
                  onPress={shell.toggleExplorer}
                />
              </If>
            </TitleBar>
            <View
              testID="center-dock-empty"
              class="min-h-0 flex-1 items-center justify-center gap-3 overflow-hidden bg-background px-6"
              style={{
                borderRadius: DESKTOP_TOKENS.windowPaneRadius,
                ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
              }}
            >
              <Text class="text-sm text-muted-foreground">No open tabs.</Text>
              <View class="flex-row flex-wrap items-center justify-center gap-2">
                <Button
                  size="md"
                  variant="secondary"
                  icon={SquarePenIcon}
                  onPress={() => shell.newDraft(undefined, "center")}
                >
                  New agent
                </Button>
                <Button
                  size="md"
                  variant="ghost"
                  icon={SquareTerminalIcon}
                  onPress={() => shell.open({ kind: "terminal", terminalId: `${Date.now()}` }, "center")}
                >
                  Terminal
                </Button>
                <Button
                  size="md"
                  variant="ghost"
                  icon={FilesIcon}
                  onPress={() => shell.open({ kind: "files" }, "center")}
                >
                  Files
                </Button>
                <If when={gitWorkspace()}>
                  <Button
                    size="md"
                    variant="ghost"
                    icon={FileDiffIcon}
                    onPress={() => shell.open({ kind: "changes_tree" }, "center")}
                  >
                    Changes
                  </Button>
                </If>
              </View>
            </View>
          </View>
        )}
      />
      <If when={rightEmptyShown()}>
        <RightEmptyDock
          serverId={serverId}
          workspaceId={workspaceId}
          width={rightEmptyWidth()}
        />
      </If>
    </View>
  );
}
