// The adaptive frame: desktop (dock), tablet (split) or phone (drawer), plus the dialogs, toasts and
// shortcuts every frame shares.

import { cleanup, computed, effect, horizontalSizeClass, platform, untracked, View } from "nsh";
import { isAvailable as desktopAvailable, Window } from "nsh/desktop";

import {
  AitStoreContext,
  APP_SCOPE,
  CommandRegistryContext,
  DaemonClientContext,
  InteractionContext,
  PanelRegistryContext,
} from "@/contracts";
import { DesktopOpenerContext, FileDownloadPortContext } from "@/desktop";
import { DownloadToast } from "@/desktop/DownloadToast";
import { setupApplicationMenu } from "@/desktop/menu";
import { NoHost } from "@/hosts";
import { BotPortContext } from "@/panels/bots";
import { QuickOpenModal } from "@/panels/files";
import { newWorkspaceOpen, setNewWorkspaceOpen, setOpenNewWindowHandler, SidebarDialogs } from "@/sidebar";
import { Toaster, toast } from "@/ui";
import { UsageTrayPublisher } from "@/usage";
import { VoiceControlsContext } from "@/voice";

import { useWorkspaceTabs } from "./agent-tabs";
import { createShellActions, ShellContext, type ShellMode } from "./actions";
import { appPanel } from "./AppPanel";
import { useShellCommands } from "./commands";
import { CompactShell } from "./CompactShell";
import { DesktopShell } from "./DesktopShell";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { restoreShellState } from "./state";
import { TabDialogs } from "./TabMenu";
import { TabletShell } from "./TabletShell";

export function shellMode(): ShellMode {
  if (horizontalSizeClass() === "compact") return "compact";
  return platform.desktop ? "desktop" : "tablet";
}

export function AppShell() {
  restoreShellState();
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  const commands = CommandRegistryContext();
  const panels = PanelRegistryContext();
  const voice = VoiceControlsContext();
  const bots = BotPortContext();
  const interaction = InteractionContext();
  const downloads = FileDownloadPortContext();
  const opener = DesktopOpenerContext();
  const mode = computed(shellMode);
  const shell = createShellActions(store, daemon, panels, () => mode());
  useShellCommands(commands, shell);
  useWorkspaceTabs(store, daemon);
  // An action nobody awaits says why it failed.
  effect(() => {
    const message = store.actionError?.();
    if (message) toast.error(message);
  });

  // Picking another workspace leaves the settings page and the new-workspace page.
  let shownWorkspace: string | undefined;
  effect(() => {
    const next = `${store.activeServerId()}/${store.activeWorkspaceId()}`;
    if (shownWorkspace !== undefined && next !== shownWorkspace) {
      untracked(() => {
        store.closeSettings();
        setNewWorkspaceOpen(false);
      });
    }
    shownWorkspace = next;
  });

  // Opening New Workspace clears Settings and any covering app-scope panel so it shows in front.
  effect(() => {
    if (!newWorkspaceOpen()) return;
    untracked(() => {
      if (store.settingsRoute() != null) store.closeSettings();
      const open = appPanel(store);
      if (open) store.closeWorkspacePanel(APP_SCOPE, open.panelId);
    });
  });

  // Opening Settings or an app-scope panel (Task Board, History, Schedules) leaves New Workspace.
  effect(() => {
    const route = store.settingsRoute();
    const open = appPanel(store);
    if (route != null || open != null) {
      untracked(() => {
        if (newWorkspaceOpen()) setNewWorkspaceOpen(false);
      });
    }
  });

  // A window resized across the phone width keeps its settings: a page when wide, a tab when narrow.
  effect(() => {
    const compact = mode() === "compact";
    untracked(() => {
      const route = store.settingsRoute();
      const panel = appPanel(store) ?? shell.currentPanel();
      if (compact && route) {
        store.closeSettings();
        store.openSettings(route.section, route.serverId);
      } else if (!compact && panel?.target.kind === "settings") {
        const { section, serverId } = panel.target;
        store.closeWorkspacePanel(panel.workspaceId, panel.panelId, panel.serverId);
        store.openSettings(section, serverId);
      }
    });
  });

  if (desktopAvailable) {
    const openWorkspaceWindow = (ws: { id: string; serverId: string; title: string }) => {
      try {
        store.selectWorkspace(ws.serverId, ws.id);
        Window.open(
          () => (
            <AitStoreContext.Provider value={store}>
              <DaemonClientContext.Provider value={daemon}>
                <CommandRegistryContext.Provider value={commands}>
                  <PanelRegistryContext.Provider value={panels}>
                    <VoiceControlsContext.Provider value={voice}>
                      <BotPortContext.Provider value={bots}>
                        <FileDownloadPortContext.Provider value={downloads}>
                          <DesktopOpenerContext.Provider value={opener}>
                            <InteractionContext.Provider value={interaction}>
                              <View class="flex-1 bg-background">
                                <AppShell />
                              </View>
                            </InteractionContext.Provider>
                          </DesktopOpenerContext.Provider>
                        </FileDownloadPortContext.Provider>
                      </BotPortContext.Provider>
                    </VoiceControlsContext.Provider>
                  </PanelRegistryContext.Provider>
                </CommandRegistryContext.Provider>
              </DaemonClientContext.Provider>
            </AitStoreContext.Provider>
          ),
          {
            id: `workspace-${ws.id}-${Date.now()}`,
            title: ws.title,
            defaultSize: { width: 1200, height: 800 },
          },
        );
      } catch (error) {
        toast.error("Could not open new window", {
          description: error instanceof Error ? error.message : String(error),
        });
      }
    };
    setOpenNewWindowHandler(openWorkspaceWindow);
    cleanup(() => setOpenNewWindowHandler(null));
    setupApplicationMenu("Ait", {
      canOpenWindow: () => store.activeWorkspace() != null,
      onNewWindow: () => {
        const current = store.activeWorkspace();
        if (current) openWorkspaceWindow(current);
      },
    });
  }

  return (
    <ShellContext.Provider value={shell}>
      <View class={mode() === "desktop" ? "flex-1 bg-transparent" : "flex-1 bg-background"}>
        <If
          when={store.hosts().length > 0 || store.hostsReady?.() === false}
          else={<NoHost />}
        >
          <If
            when={mode() === "compact"}
            else={
              <If when={mode() === "desktop"} else={<TabletShell />}>
                <DesktopShell />
              </If>
            }
          >
            <CompactShell />
          </If>
        </If>
        <TabDialogs />
        <SidebarDialogs />
        <QuickOpenModal />
        <ShortcutsDialog />
        <If when={desktopAvailable}>
          <UsageTrayPublisher />
        </If>
        <DownloadToast />
        <Toaster />
      </View>
    </ShellContext.Provider>
  );
}
