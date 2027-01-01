// The adaptive frame: desktop (dock), tablet (split) or phone (drawer), plus the dialogs, toasts and
// shortcuts every frame shares.

import { cleanup, computed, horizontalSizeClass, platform, View } from "nsh";
import { isAvailable as desktopAvailable, Window } from "nsh/desktop";

import {
  AitStoreContext,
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
import { setOpenNewWindowHandler, SidebarDialogs } from "@/sidebar";
import { Toaster, toast } from "@/ui";
import { UsageTrayPublisher } from "@/usage";
import { VoiceControlsContext } from "@/voice";

import { createShellActions, ShellContext, type ShellMode } from "./actions";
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
      <View class="flex-1 bg-background">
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
