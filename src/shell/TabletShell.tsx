// Tablet (regular width, no desktop): workspace list, one tabbed pane, a collapsible explorer.

import { effect, Scroll, Text, View } from "nsh";
import { createNavStack } from "nsh/base";

import { IconFocus, IconPanelRight, IconSettings, IconX, LeftSidebar, newWorkspaceOpen, NewWorkspacePage } from "@/sidebar";
import { unreadNotificationCount } from "@/notifications";
import { SettingsNav, SettingsPage, settingsSection } from "@/settings";
import { SURFACE_TIER } from "@/theme";
import {
  BellIcon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  IconButton,
  Listbox,
  ListboxItem,
  NavStack,
  OverflowText,
  SplitView,
  SplitViewDetail,
  SplitViewSidebar,
} from "@/ui";

import { useShell } from "./actions";
import { AppPanel, appPanel } from "./AppPanel";
import { NoWorkspace } from "./DesktopShell";
import { Explorer } from "./Explorer";
import { panelTitle } from "./PanelHost";
import { TabDeck } from "./TabDeck";
import { NewTabMenu, TabMenuItems } from "./TabMenu";
import { reorderCenterTabs, restoreTabOrder } from "./tab-order";
import {
  explorerOpen,
  setSidebarVisible,
  setSidebarWidth,
  sidebarVisible,
  sidebarWidth,
} from "./state";

export function TabletShell() {
  const shell = useShell();
  const { store } = shell;
  const sidebarStack = createNavStack(["sidebar"]);
  const detailStack = createNavStack(["workspace"]);
  const focus = () => store.settings().focusMode;
  // As on a desktop: the settings directory takes the sidebar's place, the workspace waits behind.
  const settingsOpen = () => store.settingsRoute() != null;

  effect(() => {
    const workspaceId = store.activeWorkspaceId();
    if (workspaceId) restoreTabOrder(workspaceId, store.activeServerId() ?? undefined);
  });

  return (
    <SplitView
      sidebarWidth={{ min: 240, ideal: Math.min(400, Math.max(240, sidebarWidth())), max: 400 }}
      columnVisibility={settingsOpen() || (!focus() && sidebarVisible()) ? "all" : "detailOnly"}
      onColumnVisibilityChange={(visibility) => {
        if (!focus() && !settingsOpen()) setSidebarVisible(visibility !== "detailOnly");
      }}
      sidebar={
        <NavStack state={sidebarStack}>
          {() => (
            <SplitViewSidebar
              title={settingsOpen() ? "" : "Ait"}
              class={SURFACE_TIER === "flat-crisp" ? "bg-ait-sidebar" : undefined}
            >
              <View
                class={SURFACE_TIER === "flat-crisp" ? "min-h-0 flex-1 bg-ait-sidebar" : "min-h-0 flex-1"}
                onLayout={(event) => {
                  const width = Math.round(event.bounds.size.width);
                  if (width >= 240 && width <= 400) setSidebarWidth(width);
                }}
              >
                <View class="min-h-0 flex-1" style={{ display: settingsOpen() ? "none" : "flex", flexDirection: "column" }}>
                  <LeftSidebar />
                </View>
                <If when={settingsOpen()}>
                  <SettingsNav />
                </If>
              </View>
            </SplitViewSidebar>
          )}
        </NavStack>
      }
      detail={
        <NavStack state={detailStack}>
          {() => (
            <SplitViewDetail
              title={
                settingsOpen()
                  ? settingsSection(store).label
                  : newWorkspaceOpen()
                    ? "New workspace"
                    : (store.activeWorkspace()?.title ?? "Ait")
              }
              trailing={
                <View class="flex-row items-center gap-1" style={{ display: settingsOpen() ? "none" : "flex", flexDirection: "row" }}>
                  <If when={focus()}>
                    <IconButton
                      icon={IconFocus}
                      variant="secondary"
                      accessibilityLabel="Exit focus mode"
                      onPress={shell.toggleFocusMode}
                    />
                  </If>
                  <IconButton
                    icon={IconPanelRight}
                    variant={explorerOpen() && !focus() ? "secondary" : "ghost"}
                    accessibilityLabel="Toggle explorer"
                    onPress={shell.toggleExplorer}
                  />
                  <View class="relative">
                    <IconButton
                      icon={BellIcon}
                      accessibilityLabel={
                        unreadNotificationCount() > 0
                          ? `Notifications (${unreadNotificationCount()} unread)`
                          : "Notifications"
                      }
                      onPress={() => shell.open({ kind: "notifications" }, "center")}
                    />
                    <If when={unreadNotificationCount() > 0}>
                      <View class="pointer-events-none absolute top-1.5 right-1.5 size-1.5 rounded-full bg-primary" />
                    </If>
                  </View>
                  <IconButton
                    icon={IconSettings}
                    accessibilityLabel="Settings"
                    onPress={() => store.openSettings()}
                  />
                </View>
              }
            >
              <If when={settingsOpen()}>
                <SettingsPage />
              </If>
              <View class="min-h-0 flex-1" style={{ display: settingsOpen() ? "none" : "flex", flexDirection: "column" }}>
              <If when={newWorkspaceOpen()} else={
                <If when={appPanel(store)} else={
                  <If when={store.activeWorkspaceId()} else={<NoWorkspace />}>
                    <View class="min-h-0 flex-1 flex-row">
                      <View class="min-w-0 flex-1">
                        <TabStrip />
                        <TabDeck />
                      </View>
                      <If when={explorerOpen() && !focus()}>
                        <View class="w-[320px] bg-ait-sidebar">
                          <Explorer />
                        </View>
                      </If>
                    </View>
                  </If>
                }>
                  <AppPanel />
                </If>
              }>
                <NewWorkspacePage />
              </If>
              </View>
            </SplitViewDetail>
          )}
        </NavStack>
      }
    />
  );
}

function TabStrip() {
  const shell = useShell();
  const currentId = () => shell.currentPanel()?.panelId;

  return (
    <View class="flex-row items-center gap-1 px-2 py-1">
      <View class="min-w-0 flex-1">
        <Scroll horizontal fadingEdgeLength={{ start: 12, end: 20 }}>
          {/* Direct drag-to-reorder on the tabs themselves (no grip icon), plus long-press menu. */}
          <Listbox
            orientation="horizontal"
            class="flex-row items-center gap-1 border-0 bg-transparent p-0"
            value={currentId() ?? null}
            onValueChange={(value) => {
              const id = typeof value === "string" ? value : null;
              const panel = id ? shell.centerPanels().find((p) => p.panelId === id) : undefined;
              if (panel) shell.selectPanel(panel);
            }}
            onReorder={(event) => reorderCenterTabs(shell.centerPanels(), event.from, event.to)}
          >
            <Each of={shell.centerPanels()} key={(p) => p.panelId}>
              {(panel) => (
                <ListboxItem
                  value={panel().panelId}
                  class="flex-row items-center gap-1 rounded-md px-0 py-0 pr-1 hover:bg-foreground/6"
                  classList={{ "bg-ait-selected": panel().panelId === currentId() }}
                >
                  <ContextMenu>
                    <ContextMenuTrigger class="max-w-[180px] px-3 py-2" onPress={() => shell.selectPanel(panel())}>
                      <OverflowText
                        text={panelTitle(shell, panel())}
                        align="start"
                        shrink
                        trigger="hover"
                        class="text-sm text-foreground"
                        fadeWidth={16}
                        surfaceToken={panel().panelId === currentId() ? "ait-selected" : "background"}
                      />
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <TabMenuItems panel={panel()} siblings={shell.centerPanels()} />
                    </ContextMenuContent>
                  </ContextMenu>
                  <If when={panel().panelId === currentId()}>
                    <IconButton
                      size="sm"
                      icon={IconX}
                      accessibilityLabel="Close tab"
                      onPress={() => shell.requestClose([panel()])}
                    />
                  </If>
                </ListboxItem>
              )}
            </Each>
          </Listbox>
        </Scroll>
      </View>
      <NewTabMenu />
    </View>
  );
}
