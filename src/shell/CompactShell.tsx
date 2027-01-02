// Phone: workspace drawer, header, one tab at a time, explorer sheet and stacked sheets.
//
// Uses `NavDrawer`, the frame `AdaptiveNav compact="drawer"` shows, directly: `AdaptiveNav` keeps
// the drawer's open state to itself, and picking a workspace has to close it.

import { effect, safeArea, untracked, View, windowSize } from "nsh";
import { BackHandler } from "nsh/mobile";

import { IconClock, IconSettings, LeftSidebar, newWorkspaceOpen, NewWorkspacePage } from "@/sidebar";
import { SURFACE_TIER } from "@/theme";
import { Button, ListTodoIcon, NavDrawer, Sheet, SheetContent } from "@/ui";

import { dismissCompactSurfaces, useShell } from "./actions";
import { AppPanel, appPanel } from "./AppPanel";
import { CompactHeader } from "./CompactHeader";
import { NoWorkspace } from "./DesktopShell";
import { Explorer } from "./Explorer";
import { SheetStack } from "./SheetStack";
import { drawerOpen, explorerOpen, setDrawerOpen, setExplorerOpen } from "./state";
import { restoreTabOrder } from "./tab-order";
import { TabDeck } from "./TabDeck";

const DRAWER_FOOTER_HEIGHT = 72;

export function CompactShell() {
  const shell = useShell();
  const { store } = shell;

  // Modals (drawer, sheets, dialogs) take Back first; this covers the explorer and the stack.
  BackHandler.on("press", () => {
    if (explorerOpen()) {
      setExplorerOpen(false);
      return true;
    }
    if (store.sheetStack().length > 0) {
      store.popCompactSheet();
      return true;
    }
    return false;
  });

  // Settings, a new workspace and the like open a tab: get the drawer and sheets out of the way.
  effect(() => {
    const workspaceId = store.activeWorkspaceId();
    if (workspaceId) {
      store.activePanelId(workspaceId);
      restoreTabOrder(workspaceId, store.activeServerId() ?? undefined);
    }
    untracked(dismissCompactSurfaces);
  });

  const listHeight = () =>
    windowSize().height - safeArea().top - safeArea().bottom - DRAWER_FOOTER_HEIGHT;

  return (
    <NavDrawer
      destinations={[]}
      open={drawerOpen()}
      onOpenChange={(open) => setDrawerOpen(open)}
      title="Workspaces"
      header={
        <View
          class={SURFACE_TIER === "flat-crisp" ? "bg-ait-sidebar" : undefined}
          style={{ height: listHeight() }}
        >
          <LeftSidebar onNavigate={() => setDrawerOpen(false)} />
        </View>
      }
      footer={
        <View
          class={`flex-row items-center gap-2 px-4 py-3 ${
            SURFACE_TIER === "flat-crisp" ? "bg-ait-sidebar" : ""
          }`.trim()}
        >
          <Button
            variant="ghost"
            class="flex-1"
            icon={ListTodoIcon}
            onPress={() => {
              setDrawerOpen(false);
              shell.open({ kind: "taskboard" }, "center");
            }}
          >
            Tasks
          </Button>
          <Button
            variant="ghost"
            class="flex-1"
            icon={IconClock}
            onPress={() => {
              setDrawerOpen(false);
              shell.open({ kind: "schedule" });
            }}
          >
            Schedules
          </Button>
          <Button
            variant="ghost"
            class="flex-1"
            icon={IconSettings}
            onPress={() => {
              setDrawerOpen(false);
              store.openSettings();
            }}
          >
            Settings
          </Button>
        </View>
      }
    >
      <View class="relative flex-1 bg-background">
        <If when={newWorkspaceOpen()} else={
          <If when={appPanel(store)} else={
            <If when={store.activeWorkspaceId()} else={<NoWorkspace />}>
              <TabDeck />
            </If>
          }>
            <AppPanel />
          </If>
        }>
          <NewWorkspacePage />
        </If>
        <CompactHeader />
        <Sheet open={explorerOpen()} onOpenChange={(open) => setExplorerOpen(open)}>
          <SheetContent side="right" scroll={false}>
            <Explorer />
          </SheetContent>
        </Sheet>
        <SheetStack />
      </View>
    </NavDrawer>
  );
}
