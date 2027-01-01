// The adaptive frame: desktop (dock), tablet (split) or phone (drawer), plus the dialogs, toasts and
// shortcuts every frame shares.

import { cleanup, computed, effect, horizontalSizeClass, platform, View } from "nsh";
import { isAvailable as desktopAvailable, Window } from "nsh/desktop";

import {
  AitStoreContext,
  CommandRegistryContext,
  DaemonClientContext,
  InteractionContext,
  PanelRegistryContext,
} from "@/contracts";
import { NoHost } from "@/hosts";
import { BotPortContext } from "@/panels/bots";
import { QuickOpenModal } from "@/panels/files";
import { setOpenNewWindowHandler, SidebarDialogs } from "@/sidebar";
import { Toaster, toast } from "@/ui";
import { VoiceControlsContext } from "@/voice";

import { useWorkspaceTabs } from "./agent-tabs";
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
  const mode = computed(shellMode);
  const shell = createShellActions(store, daemon, panels, () => mode());
  useShellCommands(commands, shell);
  useWorkspaceTabs(store, daemon);
  // An action nobody awaits says why it failed.
  effect(() => {
    const message = store.actionError?.();
    if (message) toast.error(message);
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
                        <InteractionContext.Provider value={interaction}>
                          <View class="flex-1 bg-background">
                            <AppShell />
                          </View>
                        </InteractionContext.Provider>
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
        <Toaster />
      </View>
    </ShellContext.Provider>
  );
}
