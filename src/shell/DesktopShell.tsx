// Desktop: resizable sidebar, a `DockArea` with center / right / bottom panes, and the status bar.

import type { JSX } from "nsh";
import { batch, cleanup, computed, effect, signal, Text, token, untracked, View, windowSize } from "nsh";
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

import { hostScopedKey, type OpenWorkspacePanel } from "@/contracts";
import { OpenInEditorButton } from "@/desktop/OpenInEditorButton";
import { SettingsNav, SettingsPage, settingsSection } from "@/settings";
import { DESKTOP_TOKENS, IS_APPLE_PLATFORM } from "@/theme";
import {
  IconPanelLeft,
  IconPanelRight,
  IconSettings,
  LeftSidebar,
  newWorkspaceOpen,
  NewWorkspacePage,
} from "@/sidebar";
import {
  ActionCluster,
  Button,
  CloseIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  DockArea,
  DockDragPreview,
  FloatingChrome,
  Icon,
  IconButton,
  MaximizeIcon,
  MinimizeIcon,
  SplitView,
  tooltipBubble,
} from "@/ui";

import { useShell } from "./actions";
import { AppPanel, appPanel } from "./AppPanel";
import { HomeScreen } from "./HomeScreen";
import { ACTIVE_TAB_MIN_WIDTH, ChromeTab, FOOT, TAB_MAX_WIDTH, TAB_MIN_WIDTH } from "./ChromeTab";
import {
  applyViewportConstraintsToDockLayout,
  canDesktopAppSidebarShare,
  canExplorerDockFit,
  MAX_SIDEBAR_WIDTH,
  MIN_DESKTOP_CENTER_WIDTH,
  MIN_SIDEBAR_WIDTH,
  resolveDesktopAppContentMinimum,
  resolveDesktopSidebarWidth,
} from "./desktop-layout";
import {
  closeDocks,
  enforceAllowedZones,
  keepDockOpenState,
  keepRequestedDockSize,
  pickedPanel,
  reconcileLayout,
  tabGroups,
} from "./dock-layout";
import { PanelHost, panelTitle } from "./PanelHost";
import {
  anchorPanelId,
  getDockLayout,
  getRememberedActivePanel,
  registerPaneZoomRestore,
  rememberActivePanel,
  restoreDockLayout,
  setDockLayout,
  setSidebarVisible,
  setSidebarWidth,
  sidebarVisible,
  sidebarWidth,
} from "./state";
import { StatusBar } from "./StatusBar";
import { NewTabMenu, TabBarOverflowMenu, TabMenuItems } from "./TabMenu";
import { Breadcrumb, pagePath } from "./Breadcrumb";
import { titleBarArea } from "./title-bar-area";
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

/** What a tab bar holds besides its tabs and its buttons at the end: padding, gaps and room to drag. */
const STRIP_RESERVE = 44;
/** The button that adds a tab. */
const NEW_TAB_WIDTH = 36;
/** What the buttons at the end take until they are laid out. */
const TOOLS_WIDTH = 106;
/** The most a hidden sidebar's tab bar gives to the path before its tabs. */
const STRIP_PATH_WIDTH = 208;

/** What the active tab shrinks to before the strip scrolls. */
const ACTIVE_TAB_FLOOR = 96;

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
  let area: DockAreaRef | undefined;
  let lastActive: string | null = null;

  restoreDockLayout(workspaceId, serverId);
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
      anchorId: untracked(anchorPanelId),
      reveal,
      allowedZones: allowedZonesFor,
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
  const centerPaneCount = computed(() => tabGroups({ center: layout().center }).length);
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
    const shown = layout();
    const chosen = pickedPanel(shown, reported);
    const normalized = enforceAllowedZones(
      keepRequestedDockSize(reported, shown, getDockLayout(workspaceId, serverId)),
      allowedZonesFor,
      (id) => byId(id)?.zone ?? "center",
    );
    const forceClosed = store.settings().focusMode || !canExplorerDockFit(effectiveDetailWidth());
    batch(() => {
      setDockLayout(
        workspaceId,
        forceClosed
          ? keepDockOpenState(normalized, getDockLayout(workspaceId, serverId))
          : normalized,
        serverId,
      );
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
  const siblings = (panelId: string): readonly OpenWorkspacePanel[] =>
    (groupOf(panelId)?.panels ?? []).flatMap((id) => byId(id) ?? []);

  const rightOpen = () => {
    const right = layout().right;
    return right != null && (right.open ?? true);
  };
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
  const rightmost = (panelId: string) => holds(topRow().at(-1), panelId);

  // Active tab keeps >=140pt and inactive tabs >=72pt; past the available width, the strip scrolls.
  const widths = signal<ReadonlyMap<string, number>>(new Map());
  const tools = signal<ReadonlyMap<number, number>>(new Map());
  const availableStripWidth = (panelId: string) => {
    const group = groupOf(panelId);
    const shown = group?.panels[group.activeIndex ?? 0];
    const width = shown ? widths().get(shown) : undefined;
    if (!group || !width) return null;
    const chrome = titleBarArea();
    const reserve =
      STRIP_RESERVE +
      (tools().get(group.id ?? -1) ?? TOOLS_WIDTH) +
      (byId(panelId)?.zone === "center" ? NEW_TAB_WIDTH : 0) +
      (rightmost(panelId) ? chrome.right : 0) +
      (leftmost(panelId) && props.sidebarToggle ? chrome.left + 36 + STRIP_PATH_WIDTH : 0);
    // Neighbours share the room of their feet.
    const shared = (group.panels.length - 1) * FOOT;
    return { group, room: Math.max(TAB_MIN_WIDTH, width - reserve + shared) };
  };
  const tabWidth = (panelId: string, active: boolean) => {
    const info = availableStripWidth(panelId);
    if (!info) return active ? TAB_MAX_WIDTH : Math.min(TAB_MAX_WIDTH, ACTIVE_TAB_MIN_WIDTH);
    return computeTabWidth(info.group.panels.length, info.room, active);
  };
  const stripOverflows = (panelId: string) => {
    const info = availableStripWidth(panelId);
    if (!info || info.group.panels.length <= 1) return false;
    const minTotal = ACTIVE_TAB_FLOOR + (info.group.panels.length - 1) * TAB_MIN_WIDTH;
    return minTotal > info.room;
  };
  return (
    <View
      class="min-h-0 flex-1"
      onLayout={(event) => {
        const w = Math.round(event.bounds.size.width);
        if (w > 0) dockWidth.set(w);
      }}
    >
    <DockArea
      ref={(node) => (area = node)}
      class="min-h-0 flex-1 bg-transparent"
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
      handleClass="bg-transparent hover:bg-foreground/10 active:bg-foreground/16"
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
                />
              </ContextMenuContent>
            </ContextMenu>
          )}
        </If>
      )}
      renderTabBarPrefix={(tab) => (
        <View class="relative h-10 flex-row items-center" style={{ paddingLeft: edgeGap(tab.panel) }}>
          <If when={leftmost(tab.panel) && props.sidebarToggle}>
            <TitleBar class="h-10 items-center pr-4 pl-2">
              {props.sidebarToggle?.()}
              <Breadcrumb path={pagePath(shell)} maxWidth={STRIP_PATH_WIDTH} />
            </TitleBar>
          </If>
        </View>
      )}
      renderToolbar={(tab) => {
        const filePathOf = (panel: OpenWorkspacePanel | undefined) =>
          panel?.target.kind === "file" ? panel.target.path : undefined;
        const center = () => byId(tab.panel)?.zone === "center";
        const buttons = () => (
          <>
            <If when={center()}>
              <View class="h-[32px] self-end items-center justify-center">
                <NewTabMenu anchorPanelId={tab.panel} />
              </View>
            </If>
            <View class="h-full min-w-6 flex-1" />
            <View
              class="shrink-0 flex-row items-center gap-1"
              onLayout={(event) => {
                const width = Math.ceil(event.bounds.size.width);
                if (untracked(tools).get(tab.group) === width) return;
                tools.set(new Map(untracked(tools)).set(tab.group, width));
              }}
            >
            <If when={center()}>
              <If
                when={store.settings().focusMode}
                else={
                  <>
                    <If when={centerPaneCount() > 1 || zoomedGroup() === tab.group}>
                      <IconButton
                        size="md"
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
                      onSplitRight={() => shell.splitPane("right", tab.panel)}
                      onSplitDown={() => shell.splitPane("down", tab.panel)}
                    />
                  </>
                }
              >
                <IconButton
                  size="md"
                  icon={CloseIcon}
                  accessibilityLabel="Exit focus mode"
                  tooltip={tooltipBubble("Exit focus mode")}
                  onPress={shell.toggleFocusMode}
                />
              </If>
            </If>
            <If when={rightmost(tab.panel)}>
              <OpenInEditorButton filePath={filePathOf(byId(tab.panel))} />
              <IconButton
                size="md"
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
            else={<View class="relative h-10 flex-row items-center gap-1 pr-1 pl-1">{buttons()}</View>}
          >
            <TitleBar class="relative h-10 items-center gap-1 pr-1 pl-1">{buttons()}</TitleBar>
          </If>
        );
      }}
      renderEmpty={() => (
        <View
          class="flex-1 items-center justify-center gap-3 overflow-hidden bg-background"
          style={{
            borderRadius: DESKTOP_TOKENS.windowPaneRadius,
            ...(IS_APPLE_PLATFORM ? { borderCurve: "continuous" } : {}),
          }}
        >
          <TitleBar class="absolute top-0 right-0 left-0 h-10 items-center gap-1 px-2">
            {props.sidebarToggle?.()}
          </TitleBar>
          <Text class="text-sm text-muted-foreground">No open tabs.</Text>
          <Button size="md" variant="secondary" onPress={() => shell.newDraft()}>
            New agent
          </Button>
        </View>
      )}
    />
    </View>
  );
}
