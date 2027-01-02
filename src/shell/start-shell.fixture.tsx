import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  CommandRegistryContext,
  PanelRegistryContext,
  type OpenWorkspacePanel,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { createShellActions, ShellContext } from "./actions";
import { HomeScreen } from "./HomeScreen";
import { PanelHost } from "./PanelHost";

initThemeBus(BUILTIN_THEME_PRESETS);

const base = createMockAitStore();
const eventsSig = signal<string[]>([]);
const record = (entry: string) => eventsSig.update((all) => [...all, entry]);

const store = {
  ...base,
  retryHostConnection(serverId: string) {
    record(`retryHostConnection:${serverId}`);
  },
  openSettings(section?: string, serverId?: string) {
    record(`openSettings:${section ?? ""}:${serverId ?? ""}`);
    base.openSettings(section, serverId);
  },
};
const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const panels = createPanelRegistry();
const shell = createShellActions(store, daemon, panels, () => "desktop");

const viewSig = signal<"home" | "offline-panel" | "missing-panel">("home");

const missingPanel: OpenWorkspacePanel = {
  panelId: "p-missing",
  serverId: "host-local",
  workspaceId: "wks-does-not-exist",
  zone: "center",
  target: { kind: "agent", agentId: "a-missing" },
};

function StartShellFixture() {
  return (
    <AitStoreContext.Provider value={store}>
      <DaemonClientContext.Provider value={daemon}>
        <CommandRegistryContext.Provider value={commands}>
          <PanelRegistryContext.Provider value={panels}>
            <ShellContext.Provider value={shell}>
              <View class="flex-1 bg-background">
                <View class="flex-row gap-2 p-2">
                  <View
                    role="button"
                    onPress={() => {
                      store.upsertHost(store.hosts()[0]!, {
                        ...store.hostSnapshot("host-local")!,
                        status: "error",
                        errorMessage: "Connection refused",
                      });
                      viewSig.set("home");
                    }}
                  >
                    <Text>scene-home-error</Text>
                  </View>
                  <View
                    role="button"
                    onPress={() => {
                      store.upsertHost(store.hosts()[0]!, {
                        ...store.hostSnapshot("host-local")!,
                        status: "offline",
                        errorMessage: "Socket closed",
                      });
                      viewSig.set("offline-panel");
                    }}
                  >
                    <Text>scene-offline-panel</Text>
                  </View>
                  <View
                    role="button"
                    onPress={() => {
                      store.upsertHost(store.hosts()[0]!, {
                        ...store.hostSnapshot("host-local")!,
                        status: "online",
                        errorMessage: undefined,
                      });
                      viewSig.set("missing-panel");
                    }}
                  >
                    <Text>scene-missing-panel</Text>
                  </View>
                  <Text accessibilityLabel="events">{eventsSig().join("|")}</Text>
                </View>

                <View class="min-h-0 flex-1">
                  <If when={viewSig() === "home"}>
                    <HomeScreen />
                  </If>
                  <If when={viewSig() === "offline-panel" || viewSig() === "missing-panel"}>
                    <PanelHost panel={missingPanel} onClose={() => record("dismiss")} />
                  </If>
                </View>
              </View>
            </ShellContext.Provider>
          </PanelRegistryContext.Provider>
        </CommandRegistryContext.Provider>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <StartShellFixture />);
