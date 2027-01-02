// Desktop: resizable sidebar, a WM-style `DockArea` where every panel kind can live, tab, and split
// freely in center / right / bottom (strictly isolated per (serverId, workspaceId)), and status bar.

import type { JSX, Signal, ViewRef, ViewStyle } from "nsh";
import { batch, cleanup, computed, effect, signal, Text, untracked, View, windowSize } from "nsh";
import {
  TitleBar,
  type DockAreaLayout,
  type DockAreaRef,
  type DockNode,
} from "nsh/base";
import { titleBar } from "nsh/desktop";

import { hostScopedKey, type OpenWorkspacePanel, type PanelHostZone } from "@/contracts";
import { OpenInEditorButton } from "@/desktop/OpenInEditorButton";
import { SettingsNav, SettingsPage } from "@/settings";
import { DESKTOP_TOKENS, designTokens, IS_APPLE_PLATFORM } from "@/theme";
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
  isInDefaultTabGroup,
  keepDockOpenState,
  keepRequestedDockSize,
  pickedPanel,
  reconcileLayout,
  regionOfPanel,
  tabGroups,
} from "./dock-layout";
import { RightEmptyDockMotion, useDockMotion } from "./dock-motion";
import { PanelHost, panelTitle } from "./PanelHost";
import { createPaneZoomMotion, PaneZoomBackdrop } from "./pane-zoom-motion";
import {
  DesktopSidebarSplit,
  DesktopTopNav,
  TabBarPrefixSpacer,
  useTitleBarInsetMotion,
} from "./sidebar-motion";
import { createSplitMotion, SplitExitGhosts } from "./split-motion";
import { createTabMotion } from "./tab-motion";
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
  setSidebarWidth,
  sidebarVisible,
  sidebarWidth,
} from "./state";
import { StatusBar } from "./StatusBar";
import {
  allocateHeaderPrefixBudget,
  computePaneTopCorners,
  computePrefixTitleBarPaddingLeft,
  computeTabStripMask,
  isPaneNarrowForEditorButton,
  isPaneNarrowForInlineMaximize,
  MIN_ACTIVE_TAB_VISIBLE_WIDTH,
  STRIP_PATH_MAX_WIDTH,
  type PaneTopCorners,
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

interface CollapsedPrefixBudget {
  readonly path: readonly string[];
  readonly pathMaxWidth: number;
  readonly reservedPrefixWidth: number;
}

interface WorkspaceStripMetrics {
  readonly widths: Signal<ReadonlyMap<string, number>>;
  readonly tools: Signal<ReadonlyMap<string, number>>;
  readonly addButtons: Signal<ReadonlyMap<string, number>>;
  readonly naturalTextWidths: Signal<ReadonlyMap<string, number>>;
}

export interface StripGeometrySnapshot {
  readonly groups: readonly {
    readonly key: string;
    readonly hasMoreLeft: boolean;
    readonly hasMoreRight: boolean;
    readonly fadedLeftIds: readonly string[];
    readonly fadedRightIds: readonly string[];
    readonly activeId?: string;
    readonly corners?: PaneTopCorners;
  }[];
}

const stripGeometrySnapshots = signal<ReadonlyMap<string, StripGeometrySnapshot>>(new Map());

/** Read-only snapshot of the latest measured strip fades & pane corners for a workspace (used by tests). */
export function getStripGeometrySnapshot(
  workspaceId: string,
  serverId?: string,
): StripGeometrySnapshot | undefined {
  return stripGeometrySnapshots().get(serverId ? hostScopedKey(serverId, workspaceId) : workspaceId);
}

export function DesktopShell(props?: { readonly backdropStyle?: ViewStyle }) {
  const shell = useShell();
  const { store } = shell;
  let rootRef: ViewRef | undefined;
  useTitleBarInsetMotion(() => rootRef);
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

  // With tabs on screen the strip is the window's top row; other pages keep a titled header.
  const tabbed = () => !newWorkspaceOpen() && !appPanel(store) && workspaceScopes().length > 0;
  const paneGap = DESKTOP_TOKENS.windowPaneGap;
  const closedNavWidth = signal(0);
  const stripMetrics: WorkspaceStripMetrics = {
    widths: signal<ReadonlyMap<string, number>>(new Map()),
    tools: signal<ReadonlyMap<string, number>>(new Map()),
    addButtons: signal<ReadonlyMap<string, number>>(new Map()),
    naturalTextWidths: signal<ReadonlyMap<string, number>>(new Map()),
  };
  const collapsedBudget = computed<CollapsedPrefixBudget | null>(() => {
    if (sidebarShown() || settingsOpen() || !tabbed()) return null;
    const scope = workspaceScopes()[0];
    if (!scope) return null;
    const wsPanels = store.openPanels(scope.workspaceId, scope.serverId);
    const saved =
      getDockLayout(scope.workspaceId, scope.serverId) ??
      reconcileLayout(undefined, wsPanels, {
        activeId: store.activePanelId(scope.workspaceId, scope.serverId),
        anchorId: untracked(() => anchorPanelIdFor(scope.workspaceId, scope.serverId)),
        reveal: false,
      });
    const base = focus() ? closeDocks(saved) : saved;
    const current = applyViewportConstraintsToDockLayout(base, detailWidth());
    const rightOpenNow =
      current.right != null &&
      (current.right.open ?? true) &&
      tabGroups({ center: current.right.layout }).length > 0;
    const top = rightOpenNow
      ? [...topGroups(current.center), ...topGroups(current.right!.layout)]
      : topGroups(current.center);
    const leftmostGroup = top[0];
    if (!leftmostGroup || leftmostGroup.panels.length === 0) return null;
    const gKey = leftmostGroup.panels[0]!;
    const shownId = leftmostGroup.panels[leftmostGroup.activeIndex ?? 0] ?? gKey;
    const shownEntry = wsPanels.find((p) => p.panelId === shownId);
    const closable = shownEntry ? shell.registry.get(shownEntry.target.kind)?.closable !== false : true;
    const measuredText = stripMetrics.naturalTextWidths().get(shownId);
    const textWidth = measuredText ?? estimateTabTitleWidth(shownEntry ? panelTitle(shell, shownEntry) : "");
    const activeNatural = Math.min(TAB_MAX_WIDTH, chromeTabChromeWidth(false, true, closable) + textWidth);
    const rightMetaNow = getRightDockMeta(scope.workspaceId, scope.serverId);
    const rightEmptyNow =
      !focus() && !rightOpenNow && rightMetaNow.emptyOpen && canExplorerDockFit(detailWidth());
    const paneCount =
      tabGroups({ center: current.center }).length +
      (rightOpenNow ? tabGroups({ center: current.right!.layout }).length : 0) +
      (current.bottom && (current.bottom.open ?? true)
        ? tabGroups({ center: current.bottom.layout }).length
        : 0);
    const measuredPane = stripMetrics.widths().get(shownId);
    const paneWidth =
      measuredPane != null && measuredPane > 0
        ? measuredPane
        : paneCount <= 1 && detailWidth() > 0
          ? Math.max(0, detailWidth() - paneGap * 2)
          : 0;
    const toolbarFixed =
      STRIP_RESERVE +
      (stripMetrics.tools().get(gKey) ?? TOOLS_WIDTH) +
      (stripMetrics.addButtons().get(gKey) ?? NEW_TAB_WIDTH);
    const chrome = titleBar();
    const isRightmost = !rightEmptyNow && top.at(-1) === leftmostGroup;
    const b = allocateHeaderPrefixBudget({
      paneWidth,
      fullPath: pagePath(shell),
      showPrefix: true,
      trafficLightsLeft: chrome.left,
      trafficLightsRight: isRightmost ? chrome.right : 0,
      sidebarToggleWidth: SIDEBAR_TOGGLE_PREFIX_WIDTH,
      toolbarWidth: toolbarFixed,
      activeTabNaturalWidth: activeNatural,
    });
    return {
      path: b.path,
      pathMaxWidth: b.pathMaxWidth,
      reservedPrefixWidth: b.reservedPrefixWidth,
    };
  });
  const activeNavPath = computed(() => {
    if (sidebarShown() || settingsOpen() || !tabbed()) return pagePath(shell);
    return collapsedBudget()?.path ?? pagePath(shell);
  });
  const activeNavPathMaxWidth = computed(() => {
    if (sidebarShown() || settingsOpen() || !tabbed()) return undefined;
    return collapsedBudget()?.pathMaxWidth ?? STRIP_PATH_WIDTH;
  });
  const closedPrefixWidth = computed(() => {
    const measured = closedNavWidth();
    const raw =
      measured > 0
        ? measured
        : Math.min(
            resolvedSidebarIdeal(),
            collapsedBudget()?.reservedPrefixWidth ??
              titleBar().left + SIDEBAR_TOGGLE_PREFIX_WIDTH + STRIP_PATH_WIDTH,
          );
    return Math.max(0, raw - paneGap);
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
      style={props?.backdropStyle}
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
                    style={{ backgroundColor: "transparent" }}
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
                    style={{ backgroundColor: "transparent" }}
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
                                sidebarCollapsed={!sidebarShown()}
                                closedPrefixWidth={closedPrefixWidth()}
                                stripMetrics={stripMetrics}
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
                <StatusBar sidebarOpen={sidebarShown()} />
              </If>
            </View>
          </View>
        }
      />

      {/* Single mounted top-left toggle + breadcrumb at exact resting (x, y) across open/closed. */}
      <DesktopTopNav
        sidebarShown={sidebarShown()}
        sidebarWidth={resolvedSidebarIdeal()}
        settingsOpen={settingsOpen()}
        paddingRight={
          sidebarShown() || settingsOpen() || !tabbed()
            ? 12
            : activeNavPath().length > 0
              ? 8
              : 4
        }
        maxWidth={
          !sidebarShown() && !settingsOpen() && tabbed()
            ? collapsedBudget()?.reservedPrefixWidth
            : undefined
        }
        onClosedWidthMeasure={(w) => {
          if (untracked(closedNavWidth) !== w) closedNavWidth.set(w);
        }}
        leading={
          <>
            <If when={!settingsOpen()}>{sidebarToggle()}</If>
            <If when={activeNavPath().length > 0}>
              <Breadcrumb path={activeNavPath()} maxWidth={activeNavPathMaxWidth()} />
            </If>
          </>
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
const STRIP_RESERVE = 16;
/** Default `+` button width before layout measurement. */
const NEW_TAB_WIDTH = 24;
/** Width of the overflow "All tabs" picker trigger + gap when shown to the left of `+`. */
const ALL_TABS_PICKER_WIDTH = 26;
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
      <TitleBar class="relative h-11 items-end gap-1 pr-1 pl-1">
        <View
          class="self-end items-center justify-center"
          style={{ height: designTokens("desktop").listRowMinHeight }}
        >
          <NewTabMenu zone="right" />
        </View>
        <View class="h-full min-w-4 flex-1" />
        <View
          class="shrink-0 self-end flex-row items-center"
          style={{ height: designTokens("desktop").listRowMinHeight }}
        >
          <IconButton
            size="sm"
            class="h-6 w-6 min-w-0 p-0"
            icon={IconPanelRight}
            variant="secondary"
            accessibilityLabel="Toggle explorer"
            tooltip={tooltipBubble("Explorer")}
            onPress={shell.toggleExplorer}
          />
        </View>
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
  sidebarCollapsed: boolean;
  closedPrefixWidth: number;
  stripMetrics: WorkspaceStripMetrics;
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
  const zoomedGroup = zoom.zoomedGroup;
  const effectiveDetailWidth = () => (dockWidth() > 0 ? dockWidth() : props.detailWidth);
  let clipRef: ViewRef | undefined;
  let innerRef: ViewRef | undefined;

  const layout = computed(() => {
    const saved = getDockLayout(workspaceId, serverId) ?? reconciled(undefined, false);
    const base = store.settings().focusMode ? closeDocks(saved) : saved;
    return applyViewportConstraintsToDockLayout(base, effectiveDetailWidth());
  });
  const dockMotion = useDockMotion(layout);
  const splitMotion = createSplitMotion({
    layout,
    getInnerRef: () => innerRef,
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
    zoom.toggle(group);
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
    zoomedGroup() == null && insetPanels().has(panelId) ? DESKTOP_TOKENS.windowPaneGap : 0;
  const holds = (group: { panels: string[] } | undefined, panelId: string) =>
    group?.panels.includes(panelId) ?? false;
  const inTopRow = (panelId: string) => topRow().some((group) => holds(group, panelId));
  const leftmost = (panelId: string) => holds(topRow()[0], panelId);
  const rightmostCenter = (panelId: string) => holds(topGroups(layout().center).at(-1), panelId);
  const rightmost = (panelId: string) => !rightEmptyShown() && holds(topRow().at(-1), panelId);
  const isTopRowPane = (panelId: string, groupId?: number) =>
    (groupId != null && zoomedGroup() === groupId) || inTopRow(panelId);
  const isLeftmostPane = (panelId: string, groupId?: number) =>
    (groupId != null && zoomedGroup() === groupId) || leftmost(panelId);
  const hasPrefixFor = (panelId: string, groupId?: number) =>
    props.sidebarCollapsed && isLeftmostPane(panelId, groupId);
  const isFlushLeftTab = (panelId: string, groupId?: number) =>
    groupOf(panelId)?.panels[0] === panelId && !hasPrefixFor(panelId, groupId);

  // Every group shares the exact same natural-width-first tab sizing: natural content width while
  // everything fits, shrinking together only when the strip runs out of space.
  const { widths, tools, addButtons, naturalTextWidths } = props.stripMetrics;
  const prefixWidths = signal<ReadonlyMap<string, number>>(new Map());
  const tabEdgeFades = signal<ReadonlyMap<string, TabEdgeFade>>(new Map());
  const paneCorners = signal<ReadonlyMap<string, PaneTopCorners>>(new Map());
  const tabRefs = new Map<string, ViewRef>();
  const paneRefs = new Map<string, ViewRef>();
  const prefixRefs = new Map<string, ViewRef>();
  const toolbarRefs = new Map<string, ViewRef>();
  let fadeMeasureScheduled = false;
  let momentumRaf = 0;
  let disposed = false;
  let lastTabPositionsKey = "";
  let idleFrames = 0;
  cleanup(() => {
    disposed = true;
  });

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
  const naturalTabWidthFor = (id: string, flushLeft: boolean, active: boolean) => {
    const entry = byId(id);
    const closable = entry ? shell.registry.get(entry.target.kind)?.closable !== false : true;
    const measured = naturalTextWidths().get(id);
    const textWidth = measured ?? estimateTabTitleWidth(entry ? panelTitle(shell, entry) : "");
    return Math.min(TAB_MAX_WIDTH, chromeTabChromeWidth(flushLeft, active, closable) + textWidth);
  };
  const headerPrefixBudgetFor = (panelId: string, groupId?: number) => {
    const group = groupOf(panelId);
    const showPrefix = hasPrefixFor(panelId, groupId);
    const chrome = titleBar();
    const gKey = group?.panels[0] ?? panelId;
    const paneWidth = paneWidthOf(panelId) ?? 0;
    const shownId = group?.panels[group.activeIndex ?? 0] ?? panelId;
    const activeNatural = naturalTabWidthFor(
      shownId,
      isFlushLeftTab(shownId, groupId),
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
  const groupStripInfo = (panelId: string, groupId?: number) => {
    const group = groupOf(panelId);
    const width = paneWidthOf(panelId);
    if (!group || !width) return null;
    const chrome = titleBar();
    const gKey = group.panels[0] ?? panelId;
    const showPrefix = hasPrefixFor(panelId, groupId);
    const budget = headerPrefixBudgetFor(panelId, groupId);
    const measuredPrefix = prefixWidths().get(gKey);
    // Reserve the actual measured prefix width once laid out so the tab strip never spills under `+`.
    const prefixReserve = showPrefix
      ? measuredPrefix != null && measuredPrefix > 0
        ? measuredPrefix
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
      naturalWidth: naturalTabWidthFor(id, i === 0 && !showPrefix, i === (group.activeIndex ?? 0)),
      active: i === (group.activeIndex ?? 0),
    }));
    // The strip truly overflows (and scrolls) only once tabs hit their minimum widths.
    const totalFloor = specs.reduce((acc, s) => {
      const wanted = Math.min(TAB_MAX_WIDTH, Math.max(1, Math.ceil(s.naturalWidth)));
      return acc + Math.min(wanted, s.active ? MIN_ACTIVE_TAB_VISIBLE_WIDTH : TAB_MIN_WIDTH);
    }, 0);
    const overflowing = totalFloor > roomWithoutPicker;
    const room = overflowing
      ? Math.max(MIN_ACTIVE_TAB_VISIBLE_WIDTH, roomWithoutPicker - ALL_TABS_PICKER_WIDTH)
      : roomWithoutPicker;
    return { group, specs, room, overflowing, showPrefix };
  };
  const isGroupOverflowing = (panelId: string, groupId?: number) =>
    groupStripInfo(panelId, groupId)?.overflowing ?? false;
  const baseTabWidth = (panelId: string, active: boolean, groupId?: number) => {
    const info = groupStripInfo(panelId, groupId);
    if (!info) {
      return naturalTabWidthFor(panelId, isFlushLeftTab(panelId, groupId), active);
    }
    const { group, room, showPrefix } = info;
    const specs: NaturalTabSizingSpec[] = group.panels.map((id, i) => ({
      id,
      naturalWidth: naturalTabWidthFor(
        id,
        i === 0 && !showPrefix,
        id === panelId ? active : i === (group.activeIndex ?? 0),
      ),
      active: id === panelId ? active : i === (group.activeIndex ?? 0),
    }));
    const idx = group.panels.indexOf(panelId);
    if (idx < 0) return naturalTabWidthFor(panelId, false, active);
    return computeNaturalTabWidths(specs, room)[idx] ?? TAB_MIN_WIDTH;
  };
  const tabMotion = createTabMotion({
    layout: dockMotion.effectiveLayout,
    panels,
    showPrefixForGroup: (firstPanelId) => hasPrefixFor(firstPanelId, zoomedGroup() ?? undefined),
    baseWidthFor: (id, active) => baseTabWidth(id, active),
  });
  const targetTabWidth = (panelId: string, active: boolean, groupId?: number) => {
    const gKey = groupMeasureKey(panelId);
    const locked = tabMotion.lockedWidthFor(gKey, panelId);
    const target = locked ?? baseTabWidth(panelId, active, groupId);
    tabMotion.recordTabWidth(panelId, target);
    return target;
  };
  const tabWidth = (panelId: string, active: boolean, groupId?: number) =>
    tabMotion.renderedTabWidth(panelId, targetTabWidth(panelId, active, groupId));
  const measureStripGeometry = async (): Promise<string> => {
    if (disposed) return "";
    if (clipRef) {
      const clipRect = await clipRef.measure();
      if (clipRect) {
        splitMotion.recordClipBounds({
          x: clipRect.pagePosition.x,
          y: clipRect.pagePosition.y,
          width: clipRect.bounds.size.width,
          height: clipRect.bounds.size.height,
        });
      }
    }
    const groups = tabGroups(untracked(layout));
    const positionParts: string[] = [];
    const results = await Promise.all(
      groups.map(async (group) => {
        const gKey = group.panels[0];
        if (!gKey) return null;
        const pRef = prefixRefs.get(gKey);
        const tRef = toolbarRefs.get(gKey);
        if (!pRef || !tRef) return null;
        const activeId = group.panels[group.activeIndex ?? 0];
        const paneRef = activeId ? paneRefs.get(activeId) : undefined;
        const [pRect, tRect, paneRect, tabRects] = await Promise.all([
          pRef.measure(),
          tRef.measure(),
          paneRef ? paneRef.measure() : Promise.resolve(null),
          Promise.all(
            group.panels.map(async (id) => {
              const ref = tabRefs.get(id);
              const rect = ref ? await ref.measure() : null;
              return { id, rect };
            }),
          ),
        ]);
        if (!pRect || !tRect) return null;
        const stripLeft = pRect.pagePosition.x + pRect.bounds.size.width;
        const stripRight = tRect.pagePosition.x;
        const barTop = Math.min(pRect.pagePosition.y, tRect.pagePosition.y);
        const barBottom = Math.max(
          pRect.pagePosition.y + pRect.bounds.size.height,
          tRect.pagePosition.y + tRect.bounds.size.height,
        );
        tabMotion.recordGroupStripBounds(gKey, {
          left: pRect.pagePosition.x,
          right: tRect.pagePosition.x + tRect.bounds.size.width,
          top: barTop,
          bottom: barBottom,
        });
        if (activeId && paneRect && paneRect.bounds.size.width > 0 && paneRect.bounds.size.height > 0) {
          splitMotion.recordPaneBounds(activeId, {
            x: paneRect.pagePosition.x,
            y: paneRect.pagePosition.y,
            width: paneRect.bounds.size.width,
            height: paneRect.bounds.size.height,
          });
        }
        const measuredTabs = tabRects.filter((item): item is { id: string; rect: NonNullable<typeof item.rect> } => item.rect != null);
        if (measuredTabs.length === 0) return null;

        let minLeft = Number.POSITIVE_INFINITY;
        let maxRight = Number.NEGATIVE_INFINITY;
        for (const { id, rect } of measuredTabs) {
          const left = rect.pagePosition.x;
          const right = left + rect.bounds.size.width;
          if (left < minLeft) minLeft = left;
          if (right > maxRight) maxRight = right;
          positionParts.push(`${id}:${Math.round(left * 2)},${Math.round(right * 2)}`);
        }
        const hasMoreLeft = minLeft < stripLeft - 1;
        const hasMoreRight = maxRight > stripRight + 1;

        const fades: (readonly [string, TabEdgeFade])[] = measuredTabs.map(({ id, rect }) => [
          id,
          computeTabStripMask({
            tabLeft: rect.pagePosition.x,
            tabWidth: rect.bounds.size.width,
            stripLeft,
            stripRight,
            hasMoreLeft,
            hasMoreRight,
            active: id === activeId,
          }),
        ]);

        let cornersEntry: readonly [string, PaneTopCorners] | null = null;
        if (activeId && paneRect && paneRect.bounds.size.width > 0) {
          const activeEntry = measuredTabs.find((m) => m.id === activeId);
          if (activeEntry) {
            const paneLeft = paneRect.pagePosition.x;
            const paneRight = paneLeft + paneRect.bounds.size.width;
            cornersEntry = [
              activeId,
              computePaneTopCorners({
                paneLeft,
                paneRight,
                activeTabLeft: activeEntry.rect.pagePosition.x,
                activeTabRight: activeEntry.rect.pagePosition.x + activeEntry.rect.bounds.size.width,
                stripLeft,
                stripRight,
                cornerRadius: DESKTOP_TOKENS.windowPaneRadius,
              }),
            ];
          }
        }
        return {
          gKey,
          fades,
          cornersEntry,
          snapshot: {
            key: gKey,
            hasMoreLeft,
            hasMoreRight,
            fadedLeftIds: fades.filter(([, f]) => f.fadeLeft).map(([id]) => id),
            fadedRightIds: fades.filter(([, f]) => f.fadeRight).map(([id]) => id),
            activeId,
            corners: cornersEntry?.[1],
          },
        };
      }),
    );

    if (disposed) return "";
    const nextFades = new Map<string, TabEdgeFade>();
    const nextCorners = new Map<string, PaneTopCorners>();
    const nextGroups: StripGeometrySnapshot["groups"][number][] = [];
    for (const res of results) {
      if (!res) continue;
      nextGroups.push(res.snapshot);
      for (const [id, fade] of res.fades) {
        if (fade.maskImage) nextFades.set(id, fade);
      }
      if (res.cornersEntry) {
        nextCorners.set(res.cornersEntry[0], res.cornersEntry[1]);
      }
    }
    const snapKey = hostScopedKey(serverId, workspaceId);
    const prevSnap = untracked(stripGeometrySnapshots).get(snapKey);
    const nextSnap: StripGeometrySnapshot = { groups: nextGroups };
    if (JSON.stringify(prevSnap) !== JSON.stringify(nextSnap)) {
      stripGeometrySnapshots.set(new Map(untracked(stripGeometrySnapshots)).set(snapKey, nextSnap));
    }

    const prevFades = untracked(tabEdgeFades);
    let fadesSame = prevFades.size === nextFades.size;
    if (fadesSame) {
      for (const [id, f] of nextFades) {
        const p = prevFades.get(id);
        if (!p || p.maskImage !== f.maskImage || p.fadeLeft !== f.fadeLeft || p.fadeRight !== f.fadeRight) {
          fadesSame = false;
          break;
        }
      }
    }
    if (!fadesSame) tabEdgeFades.set(nextFades);

    const prevCorners = untracked(paneCorners);
    let cornersSame = prevCorners.size === nextCorners.size;
    if (cornersSame) {
      for (const [id, c] of nextCorners) {
        const p = prevCorners.get(id);
        if (!p || p.squareLeft !== c.squareLeft || p.squareRight !== c.squareRight) {
          cornersSame = false;
          break;
        }
      }
    }
    if (!cornersSame) paneCorners.set(nextCorners);

    return positionParts.join("|");
  };
  const scheduleStripGeometryRefresh = (trackMomentum = false) => {
    if (disposed) return;
    if (trackMomentum && typeof requestAnimationFrame === "function") {
      idleFrames = 0;
      const runFrame = () => {
        momentumRaf = 0;
        if (disposed) return;
        void measureStripGeometry().then((posKey) => {
          if (disposed) return;
          if (posKey && posKey !== lastTabPositionsKey) {
            lastTabPositionsKey = posKey;
            idleFrames = 0;
          } else {
            idleFrames += 1;
          }
          if (idleFrames < 8 && momentumRaf === 0) {
            momentumRaf = requestAnimationFrame(runFrame);
          }
        });
      };
      if (momentumRaf === 0) momentumRaf = requestAnimationFrame(runFrame);
    }
    if (fadeMeasureScheduled) return;
    fadeMeasureScheduled = true;
    queueMicrotask(() => {
      fadeMeasureScheduled = false;
      void measureStripGeometry().then((posKey) => {
        if (posKey) lastTabPositionsKey = posKey;
      });
    });
  };
  const revealTab = (panelId: string) => {
    tabRefs.get(panelId)?.reveal({ horizontal: "nearest", animated: false });
    scheduleStripGeometryRefresh(true);
  };
  effect(() => {
    layout();
    widths();
    prefixWidths();
    naturalTextWidths();
    zoomedGroup();
    props.sidebarCollapsed;
    store.activePanelId(workspaceId, serverId);
    untracked(() => scheduleStripGeometryRefresh(true));
  });
  const gitWorkspace = () => isWorkspaceGit(store, workspaceId, serverId);
  const dockSlideFor = (panelId: string) => {
    const region = regionOf(panelId);
    return dockMotion.slideStyleFor(region === "right" || region === "bottom" ? region : "center");
  };

  return (
    <View
      class="relative min-h-0 flex-1 flex-row"
      onWheel={() => scheduleStripGeometryRefresh(true)}
      onMouseMove={(event) => tabMotion.onWorkspaceMouseMove(event.pagePosition)}
      onMouseLeave={() => tabMotion.onWorkspaceMouseLeave()}
      onLayout={(event) => {
        const w = Math.round(event.bounds.size.width);
        if (w > 0) dockWidth.set(w);
      }}
    >
      <View
        ref={(node) => {
          clipRef = node;
        }}
        testID="desktop-dock-motion-clip"
        class="relative min-h-0 min-w-0 flex-1 overflow-hidden"
        onLayout={(event) => {
          const width = Math.round(event.bounds.size.width);
          const height = Math.round(event.bounds.size.height);
          dockMotion.onClipLayout({ width, height });
          if (width > 0 && height > 0) {
            splitMotion.recordClipBounds({ x: 0, y: 0, width, height });
          }
        }}
      >
        <View
          ref={(node) => {
            innerRef = node;
            dockMotion.setInnerRef(node);
          }}
          testID="desktop-dock-motion-inner"
          class="relative min-h-0 min-w-0 flex-row"
          style={dockMotion.innerStyle()}
        >
          <PaneZoomBackdrop visible={zoom.backdropVisible()} opacity={zoom.backdropOpacity} />
      <DockArea
        ref={(node) => {
          area = node;
          zoom.setAreaRef(node);
        }}
        class="min-h-0 min-w-0 flex-1 bg-transparent"
        style={{ backgroundColor: "transparent" }}
        compact={false}
        layout={tabMotion.effectiveLayout()}
        onLayoutChange={(event) => onLayoutChange(event.layout)}
        onZoomChange={(event) => {
          if (event.panel == null) zoom.syncExternalUnzoom();
          scheduleStripGeometryRefresh(true);
        }}
        panels={tabMotion.effectivePanelOptions(
          panels().map((p) => ({
            id: p.panelId,
            closable: shell.registry.get(p.target.kind)?.closable !== false,
          })),
        )}
        // Transparent chrome over the unified window backdrop; active tab fuses into its solid panel.
        tabBarClass="items-end gap-0 border-b-0 bg-transparent"
        tabBarStyle={{ backgroundColor: "transparent", borderBottomWidth: 0 }}
        tabClass="shrink-0 -ml-1.5 first:ml-0 z-[2] selected:z-[1]"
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
          const corners = () => {
            const measured = paneCorners().get(panel.id);
            if (measured) return measured;
            return {
              squareLeft: isFlushLeftTab(panel.id, zoomedGroup() ?? undefined),
              squareRight: false,
            };
          };
          return (
            <View
              testID={`dock-pane-${panel.id}`}
              ref={(node) => {
                paneRefs.set(panel.id, node);
              }}
              class="min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
              style={[
                {
                  marginLeft: edgeGap(panel.id),
                  marginBottom: regionOf(panel.id) === "right" ? dockMotion.rightBottomGuard() : 0,
                  borderRadius: DESKTOP_TOKENS.windowPaneRadius,
                  borderTopLeftRadius: corners().squareLeft ? 0 : DESKTOP_TOKENS.windowPaneRadius,
                  borderTopRightRadius: corners().squareRight ? 0 : DESKTOP_TOKENS.windowPaneRadius,
                  ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
                },
                dockSlideFor(panel.id) ?? null,
                splitMotion.paneStyleFor(panel.id) ?? null,
              ]}
              onTouchStartCapture={() => focusPanel(panel.id)}
              onLayout={(event) => {
                const width = Math.round(event.bounds.size.width);
                const prevW = untracked(widths).get(panel.id);
                if (width > 0 && prevW !== width) {
                  widths.set(new Map(untracked(widths)).set(panel.id, width));
                  if (prevW != null) tabMotion.unlockGroup(groupMeasureKey(panel.id));
                }
                scheduleStripGeometryRefresh(false);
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
          <If when={byId(tab.panel) ?? tabMotion.resolvePanel(tab.panel)}>
            {(entry) => (
              <View style={[dockSlideFor(tab.panel) ?? null, splitMotion.paneStyleFor(tab.panel) ?? null]}>
                <ContextMenu>
                  <ContextMenuTrigger
                    focusable={false}
                    onTouchStartCapture={() => {
                      if (tab.active && !tabMotion.isExiting(tab.panel)) focusPanel(tab.panel);
                    }}
                  >
                    <ChromeTab
                      panel={entry()}
                      active={tab.active && !tabMotion.isExiting(tab.panel)}
                      width={tabWidth(tab.panel, tab.active, tab.group)}
                      contentWidth={tabMotion.contentWidthFor(
                        tab.panel,
                        targetTabWidth(tab.panel, tab.active, tab.group),
                      )}
                      slotStyle={tabMotion.tabSlotStyle(tab.panel)}
                      exiting={tabMotion.isExiting(tab.panel)}
                      activePlateStyle={tabMotion.activePlateStyle(
                        groupMeasureKey(tab.panel),
                        tab.panel,
                        tab.active && !tabMotion.isExiting(tab.panel),
                      )}
                      footOpacity={tabMotion.footOpacityFor(
                        groupMeasureKey(tab.panel),
                        tab.active && !tabMotion.isExiting(tab.panel),
                      )}
                      first={isFlushLeftTab(tab.panel, tab.group)}
                      edgeFade={tabEdgeFades().get(tab.panel)}
                      tabRef={(node) => {
                        tabRefs.set(tab.panel, node);
                        tabMotion.registerTabRef(tab.panel, node);
                      }}
                      onActiveReveal={() => scheduleStripGeometryRefresh(true)}
                      onNaturalTextWidth={(w) => {
                        if (untracked(naturalTextWidths).get(tab.panel) !== w) {
                          naturalTextWidths.set(new Map(untracked(naturalTextWidths)).set(tab.panel, w));
                        }
                      }}
                      onClose={
                        // `tab.closable` is false for a lone tab, but closing goes through the store.
                        !tabMotion.isExiting(tab.panel) &&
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
            active={hasPrefixFor(tab.panel, tab.group)}
            width={props.closedPrefixWidth}
            edgeGap={edgeGap(tab.panel)}
            isTop={isTopRowPane(tab.panel, tab.group)}
            prefixRef={(node) => prefixRefs.set(groupMeasureKey(tab.panel), node)}
            onLayoutWidth={(width) => {
              const gKey = groupMeasureKey(tab.panel);
              if (untracked(prefixWidths).get(gKey) !== width) {
                prefixWidths.set(new Map(untracked(prefixWidths)).set(gKey, width));
              }
              scheduleStripGeometryRefresh(false);
            }}
          />
        )}
        renderToolbar={(tab) => {
          const filePathOf = (panel: OpenWorkspacePanel | undefined) =>
            panel?.target.kind === "file" ? panel.target.path : undefined;
          const isTop = () => isTopRowPane(tab.panel, tab.group);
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
                class="shrink-0 self-end flex-row items-center gap-0.5"
                style={{ height: designTokens("desktop").listRowMinHeight }}
              >
                <If when={isGroupOverflowing(tab.panel, tab.group)}>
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
                class="shrink-0 self-end flex-row items-center gap-0.5"
                style={{ height: designTokens("desktop").listRowMinHeight }}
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
                        onClosePane={
                          !isInDefaultTabGroup(layout(), tab.panel)
                            ? () => shell.closePane(tab.panel)
                            : undefined
                        }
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
            <If
              when={isTop()}
              else={
                <View
                  class="relative h-10 flex-row items-end gap-0.5 pr-1 pl-0.5"
                  style={[dockSlideFor(tab.panel) ?? null, splitMotion.paneStyleFor(tab.panel) ?? null]}
                >
                  {buttons()}
                </View>
              }
            >
              <TitleBar
                class="relative h-11 items-end gap-0.5 pr-1 pl-0.5"
                style={[dockSlideFor(tab.panel) ?? null, splitMotion.paneStyleFor(tab.panel) ?? null]}
              >
                {buttons()}
              </TitleBar>
            </If>
          );
        }}
        renderEmpty={() => (
          <View class="min-h-0 flex-1 flex-col bg-transparent">
            <TitleBar
              class="relative h-11 items-center pr-1"
              style={{
                height: 44,
                paddingLeft: props.sidebarCollapsed
                  ? computePrefixTitleBarPaddingLeft(titleBar().left, DESKTOP_TOKENS.windowPaneGap)
                  : 8,
              }}
            >
              <View class="flex-1" />
              <View
                class="shrink-0 self-end flex-row items-center gap-0.5"
                style={{ height: designTokens("desktop").listRowMinHeight }}
              >
                <OpenInEditorButton />
                <If when={!rightOpen() && !rightEmptyShown()}>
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
        </View>
        <SplitExitGhosts ghosts={splitMotion.exitingGhosts()} />
      </View>
      <RightEmptyDockMotion open={rightEmptyShown()} width={rightEmptyWidth()}>
        <RightEmptyDock
          serverId={serverId}
          workspaceId={workspaceId}
          width={rightEmptyWidth()}
        />
      </RightEmptyDockMotion>
    </View>
  );
}
