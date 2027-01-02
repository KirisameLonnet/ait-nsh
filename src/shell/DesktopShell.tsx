// Desktop: resizable sidebar, a WM-style `DockArea` where every panel kind can live, tab, and split
// freely in center / right / bottom (strictly isolated per (serverId, workspaceId)), and status bar.

import type { JSX, ViewRef } from "nsh";
import { batch, cleanup, computed, effect, signal, Text, untracked, View, windowSize } from "nsh";
import {
  TitleBar,
  type DockAreaLayout,
  type DockAreaRef,
  type DockNode,
} from "nsh/base";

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
import { NewTabMenu, TabBarOverflowMenu, TabMenuItems } from "./TabMenu";
import { Breadcrumb, pagePath } from "./Breadcrumb";
import {
  createPaneZoomMotion,
  DesktopSidebarSplit,
  DesktopTopNav,
  DockMotionFrame,
  PaneZoomBackdrop,
  RightEmptyDockMotion,
  TabBarPrefixSpacer,
  useWindowChromeMotion,
} from "./shell-motion";
import { TitleBarChrome } from "./TitleBarChrome";

interface WorkspaceScope {
  readonly key: string;
  readonly serverId: string;
  readonly workspaceId: string;
}

export function DesktopShell() {
  const shell = useShell();
  const { store } = shell;
  let rootRef: ViewRef | undefined;
  const windowChrome = useWindowChromeMotion(() => rootRef);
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

  const breadcrumb = () => (
    <Breadcrumb
      path={pagePath(shell)}
      maxWidth={sidebarShown() || settingsOpen() ? undefined : STRIP_PATH_WIDTH}
    />
  );

  // With tabs on screen the strip is the window's top row; other pages keep a titled header.
  const tabbed = () => !newWorkspaceOpen() && !appPanel(store) && workspaceScopes().length > 0;

  const paneGap = () => windowChrome.metrics().outerPaneGap;
  const closedNavWidth = signal(0);
  const closedNavMaxWidth = computed(
    () =>
      Math.max(0, windowChrome.metrics().trafficLightsLeft - paneGap()) +
      8 +
      28 +
      4 +
      STRIP_PATH_WIDTH +
      16,
  );
  const closedPrefixWidth = computed(() => {
    const measured = closedNavWidth();
    return measured > 0 ? measured : Math.min(resolvedSidebarIdeal(), closedNavMaxWidth());
  });

  return (
    // Single continuous window backdrop mounted once at the desktop window root. Sidebar, tab bars,
    // status bar, and gaps between/around floating panels remain transparent over this surface.
    <FloatingChrome
      ref={(node) => {
        rootRef = node;
      }}
      chromeRole="window-backdrop"
      class="relative min-h-0 flex-1"
    >
      <DesktopSidebarSplit
        open={settingsOpen() || sidebarShown()}
        width={resolvedSidebarIdeal()}
        minWidth={MIN_SIDEBAR_WIDTH}
        maxWidth={resolvedSidebarMax()}
        onWidthChange={(width) => {
          const ideal = untracked(resolvedSidebarIdeal);
          const forced = ideal !== untracked(sidebarWidth) && width === ideal;
          if (!forced && width >= MIN_SIDEBAR_WIDTH && width <= MAX_SIDEBAR_WIDTH) {
            setSidebarWidth(width);
          }
        }}
        sidebar={
          <View class="min-h-0 flex-1" style={{ backgroundColor: "transparent" }}>
            <View
              class="min-h-0 flex-1"
              style={{ display: settingsOpen() ? "none" : "flex", flexDirection: "column" }}
            >
              <LeftSidebar
                titleBar={() => (
                  <TitleBarChrome
                    class="border-b-0 bg-transparent"
                    style={{
                      backgroundColor: "transparent",
                      height: windowChrome.metrics().topBarHeight,
                    }}
                  />
                )}
              />
            </View>
            <If when={settingsOpen()}>
              <SettingsNav
                titleBar={() => (
                  <TitleBarChrome
                    class="border-b-0 bg-transparent"
                    style={{
                      backgroundColor: "transparent",
                      height: windowChrome.metrics().topBarHeight,
                    }}
                  />
                )}
              />
            </If>
          </View>
        }
        detail={
          <View class="min-h-0 flex-1" style={{ backgroundColor: "transparent" }}>
            <If
              when={settingsOpen()}
              else={
                <If when={!tabbed()}>
                  <TitleBarChrome
                    class="border-b-0 bg-transparent"
                    style={{
                      backgroundColor: "transparent",
                      height: windowChrome.metrics().topBarHeight,
                    }}
                  />
                </If>
              }
            >
              <TitleBarChrome
                class="border-b-0 bg-transparent"
                style={{
                  backgroundColor: "transparent",
                  height: windowChrome.metrics().topBarHeight,
                }}
              />
            </If>

            <If when={settingsOpen()}>
              <View
                class="min-h-0 flex-1"
                style={{
                  paddingRight: paneGap(),
                  paddingBottom: paneGap(),
                  paddingLeft: sidebarShown() ? 0 : paneGap(),
                }}
              >
                <SettingsPage paneCornerStyle={windowChrome.paneCornerStyle()} />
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
                  paddingRight: paneGap(),
                  paddingLeft: sidebarShown() ? 0 : paneGap(),
                  paddingBottom: focus() ? paneGap() : 0,
                  backgroundColor: "transparent",
                }}
              >
                <If
                  when={newWorkspaceOpen()}
                  else={
                    <If
                      when={appPanel(store)}
                      else={
                        <If
                          when={workspaceScopes().length > 0}
                          else={<NoWorkspace paneCornerStyle={windowChrome.paneCornerStyle()} />}
                        >
                          <Each of={workspaceScopes()} key={(scope) => scope.key}>
                            {(scope) => (
                              <DockWorkspace
                                serverId={scope().serverId}
                                workspaceId={scope().workspaceId}
                                sidebarCollapsed={!sidebarShown()}
                                closedPrefixWidth={closedPrefixWidth()}
                                explorerOpen={explorerOpenDesktop() && canExplorerDockFit(detailWidth())}
                                detailWidth={detailWidth()}
                                paneGap={paneGap()}
                                paneRadius={windowChrome.metrics().paneRadius}
                                captionRight={windowChrome.metrics().captionRight}
                                paneCornerStyle={windowChrome.paneCornerStyle()}
                              />
                            )}
                          </Each>
                        </If>
                      }
                    >
                      <View
                        class="min-h-0 flex-1 overflow-hidden bg-background"
                        style={windowChrome.paneCornerStyle()}
                      >
                        <AppPanel />
                      </View>
                    </If>
                  }
                >
                  <View
                    class="min-h-0 flex-1 overflow-hidden bg-background"
                    style={windowChrome.paneCornerStyle()}
                  >
                    <NewWorkspacePage />
                  </View>
                </If>
              </View>
              <If when={!focus()}>
                <StatusBar sidebarOpen={sidebarShown()} />
              </If>
            </View>
          </View>
        }
      />

      {/* Unified top-left sidebar toggle + breadcrumb: single mounted element across open/closed. */}
      <DesktopTopNav
        sidebarShown={sidebarShown()}
        sidebarWidth={resolvedSidebarIdeal()}
        tabbed={tabbed()}
        settingsOpen={settingsOpen()}
        topBarHeight={windowChrome.metrics().topBarHeight}
        paneGap={paneGap()}
        trafficLightsLeft={windowChrome.metrics().trafficLightsLeft}
        closedMaxWidth={closedNavMaxWidth()}
        onClosedWidthMeasure={(w) => {
          if (untracked(closedNavWidth) !== w) closedNavWidth.set(w);
        }}
        leading={
          <>
            <If when={!settingsOpen()}>{sidebarToggle()}</If>
            {breadcrumb()}
          </>
        }
      />
    </FloatingChrome>
  );
}

export function NoWorkspace(props?: { readonly paneCornerStyle?: import("nsh").ViewStyle }) {
  return (
    <View
      class="min-h-0 flex-1 overflow-hidden bg-background"
      style={
        props?.paneCornerStyle ?? {
          borderRadius: DESKTOP_TOKENS.windowPaneRadius,
          ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
        }
      }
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
/** Default end-tools width before layout measurement. */
const TOOLS_WIDTH = 76;
/** The most a hidden sidebar's tab bar gives to the path before its tabs. */
const STRIP_PATH_WIDTH = 208;

/** What the active tab shrinks to before the strip scrolls. */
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
 *   (`ACTIVE_TAB_FLOOR` / `TAB_MIN_WIDTH`, never growing a short tab past its natural width).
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
    Math.min(wanted[i]!, t.active ? ACTIVE_TAB_FLOOR : TAB_MIN_WIDTH),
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
  paneGap: number;
  paneCornerStyle: import("nsh").ViewStyle;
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
        marginLeft: props.paneGap,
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
        style={props.paneCornerStyle}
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
  /** True while the sidebar is hidden: the leftmost tab bar reserves space for `DesktopTopNav`. */
  sidebarCollapsed: boolean;
  closedPrefixWidth: number;
  explorerOpen: boolean;
  detailWidth: number;
  paneGap: number;
  paneRadius: number;
  captionRight: number;
  paneCornerStyle: import("nsh").ViewStyle;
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
  const zoom = createPaneZoomMotion();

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
  const dockHeight = signal(0);
  const zoomedGroup = zoom.zoomedGroup;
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
  const togglePaneMaximized = (group: number, activePanelId?: string) => {
    zoom.toggle(group, activePanelId);
  };
  cleanup(
    registerPaneZoomRestore(
      workspaceId,
      () => {
        zoom.restoreImmediate();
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
  const naturalTextWidths = signal<ReadonlyMap<string, number>>(new Map());
  const groupMeasureKey = (panelId: string) => groupOf(panelId)?.panels[0] ?? panelId;
  const availableStripWidth = (panelId: string) => {
    const group = groupOf(panelId);
    const shown = group?.panels[group.activeIndex ?? 0];
    const width = shown ? widths().get(shown) : undefined;
    if (!group || !width) return null;
    const gKey = group.panels[0] ?? panelId;
    const reserve =
      STRIP_RESERVE +
      (tools().get(gKey) ?? TOOLS_WIDTH) +
      (addButtons().get(gKey) ?? NEW_TAB_WIDTH) +
      (rightmost(panelId) ? props.captionRight : 0) +
      (leftmost(panelId) && props.sidebarCollapsed ? props.closedPrefixWidth : 0);
    // Neighbours share the room of their feet.
    const shared = (group.panels.length - 1) * FOOT;
    return { group, room: Math.max(TAB_MIN_WIDTH, width - reserve + shared) };
  };
  const naturalTabWidthFor = (id: string, first: boolean, active: boolean) => {
    const entry = byId(id);
    const closable = entry ? shell.registry.get(entry.target.kind)?.closable !== false : true;
    const measured = naturalTextWidths().get(id);
    const textWidth = measured ?? estimateTabTitleWidth(entry ? panelTitle(shell, entry) : "");
    return Math.min(TAB_MAX_WIDTH, chromeTabChromeWidth(first, active, closable) + textWidth);
  };
  const tabWidth = (panelId: string, active: boolean) => {
    const info = availableStripWidth(panelId);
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
  const gitWorkspace = () => isWorkspaceGit(store, workspaceId, serverId);

  return (
    <View
      class="relative min-h-0 flex-1 flex-row"
      onLayout={(event) => {
        const w = Math.round(event.bounds.size.width);
        const h = Math.round(event.bounds.size.height);
        if (w > 0) dockWidth.set(w);
        if (h > 0) dockHeight.set(h);
        zoom.setAreaSize({ width: w, height: h });
      }}
    >
      <DockMotionFrame
        layout={layout()}
        containerWidth={dockWidth()}
        containerHeight={dockHeight()}
        onContainerMeasure={(size) => zoom.setAreaSize(size)}
      >
        {(dockMotion) => {
          const slideStyleFor = (panelId: string) => {
            const region = regionOf(panelId);
            if (region === "right") {
              return { transform: [{ translateX: dockMotion.rightEnterSlideX }] };
            }
            if (region === "bottom") {
              return { transform: [{ translateY: dockMotion.bottomEnterSlideY }] };
            }
            return undefined;
          };
          return (
            <View class="relative min-h-0 min-w-0 flex-1">
              <PaneZoomBackdrop
                items={zoom.backdropItems()}
                opacity={zoom.otherOpacity}
                paneRadius={props.paneRadius}
              />
              <DockArea
                ref={(node) => {
                  area = node;
                  zoom.setAreaRef(node);
                }}
                class="min-h-0 min-w-0 flex-1 bg-transparent"
                style={{ backgroundColor: "transparent" }}
                compact={false}
                layout={dockMotion.effectiveLayout()}
                onLayoutChange={(event) => onLayoutChange(event.layout)}
                onZoomChange={(event) => {
                  if (event.panel == null) zoom.syncExternalUnzoom();
                }}
                panels={panels().map((p) => ({
                  id: p.panelId,
                  closable: shell.registry.get(p.target.kind)?.closable !== false,
                }))}
                // Transparent chrome over the unified window backdrop; active tab fuses into its solid panel.
                tabBarClass="h-10 items-end gap-0 border-b-0 bg-transparent"
                tabBarStyle={{ backgroundColor: "transparent", borderBottomWidth: 0 }}
                tabClass="shrink-0 -ml-1.5 first:ml-0"
                groupClass="bg-transparent"
                groupStyle={zoom.groupStyle()}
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
                  const isRightRegion = () => regionOf(panel.id) === "right";
                  return (
                    <View
                      ref={(node) => zoom.registerPanelRef(panel.id, node)}
                      class="min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
                      style={[
                        props.paneCornerStyle,
                        {
                          marginLeft: edgeGap(panel.id),
                          marginBottom: isRightRegion() ? dockMotion.rightPanelBottomGuard() : 0,
                          borderTopLeftRadius: isFirstTab() ? 0 : props.paneRadius,
                        },
                        slideStyleFor(panel.id) ?? null,
                      ]}
                      onTouchStartCapture={() => focusPanel(panel.id)}
                      onLayout={(event) => {
                        zoom.notePanelLayout(panel.id, null, event.bounds, edgeGap(panel.id));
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
                      <View style={slideStyleFor(tab.panel)}>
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
                              onNaturalTextWidth={(w) => {
                                if (untracked(naturalTextWidths).get(tab.panel) !== w) {
                                  naturalTextWidths.set(
                                    new Map(untracked(naturalTextWidths)).set(tab.panel, w),
                                  );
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
                      </View>
                    )}
                  </If>
                )}
                renderTabBarPrefix={(tab) => (
                  <TabBarPrefixSpacer
                    active={leftmost(tab.panel) && props.sidebarCollapsed}
                    width={props.closedPrefixWidth}
                    edgeGap={edgeGap(tab.panel)}
                  />
                )}
                renderToolbar={(tab) => {
                  zoom.notePanelGroup(tab.panel, tab.group);
                  const filePathOf = (panel: OpenWorkspacePanel | undefined) =>
                    panel?.target.kind === "file" ? panel.target.path : undefined;
                  const buttons = () => (
                    <>
                      <View
                        class="h-[32px] shrink-0 self-end items-center justify-center"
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
                              <If when={visiblePaneCount() > 1 || zoomedGroup() === tab.group}>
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
                                  onPress={() => togglePaneMaximized(tab.group, tab.panel)}
                                />
                              </If>
                              <TabBarOverflowMenu
                                agentId={
                                  byId(tab.panel)?.target.kind === "agent"
                                    ? (byId(tab.panel)!.target as { kind: "agent"; agentId: string }).agentId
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
                        <If when={rightmostCenter(tab.panel)}>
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
                    <If
                      when={inTopRow(tab.panel)}
                      else={
                        <View
                          class="relative h-10 flex-row items-center gap-0.5 pr-1 pl-0.5"
                          style={slideStyleFor(tab.panel)}
                        >
                          {buttons()}
                        </View>
                      }
                    >
                      <TitleBar
                        class="relative h-10 items-center gap-0.5 pr-1 pl-0.5"
                        style={slideStyleFor(tab.panel)}
                      >
                        {buttons()}
                      </TitleBar>
                    </If>
                  );
                }}
                renderEmpty={() => (
                  <View class="min-h-0 flex-1 flex-col bg-transparent">
                    <TitleBar class="relative h-10 items-center gap-1 pr-1 pl-2">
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
                      style={props.paneCornerStyle}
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
                          onPress={() =>
                            shell.open({ kind: "terminal", terminalId: `${Date.now()}` }, "center")
                          }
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
            </View>
          );
        }}
      </DockMotionFrame>
      <RightEmptyDockMotion open={rightEmptyShown()} width={rightEmptyWidth()} paneGap={props.paneGap}>
        <RightEmptyDock
          serverId={serverId}
          workspaceId={workspaceId}
          width={rightEmptyWidth()}
          paneGap={props.paneGap}
          paneCornerStyle={props.paneCornerStyle}
        />
      </RightEmptyDockMotion>
    </View>
  );
}
