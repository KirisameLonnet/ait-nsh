import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  createMockAitStore,
  type HostConnectionStatus,
  type ProviderDescriptor,
} from "@/contracts";
import { Button } from "@/ui";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { ProvidersPage } from "./ProvidersPage";
import { type ProvidersPort, ProvidersPortContext } from "./providers-port";

initThemeBus(BUILTIN_THEME_PRESETS);

// The Host's answer, as the store reloads it after a write.
const status = signal<HostConnectionStatus>("online");
const empty = signal(false);
const enabled = signal(true);
const customPresent = signal(true);
const last = signal("none");
const mockStore = createMockAitStore();

const codex = (): ProviderDescriptor => ({
  id: "codex",
  name: "Codex",
  status: enabled() ? "available" : "disabled",
  enabled: enabled(),
  source: "builtin",
  authState: "unknown",
  models: [{ id: "m1", providerId: "codex", label: "M1" }],
});

const myAcp = (): ProviderDescriptor => ({
  id: "my-acp",
  name: "My ACP",
  status: "available",
  enabled: true,
  source: "custom",
  authState: "unknown",
  models: [],
});

const store = {
  ...mockStore,
  hostSnapshot: (serverId: string) => ({
    ...mockStore.hostSnapshot(serverId),
    serverId,
    status: status(),
    features: mockStore.hostSnapshot(serverId)?.features ?? {
      workspaceNotepad: false,
      hostQueue: false,
      browserAutomation: false,
      realtimeVoice: false,
      dictation: false,
      schedules: false,
      terminalProfiles: false,
      scripts: false,
    },
  }),
  providers: () => (empty() ? [] : customPresent() ? [codex(), myAcp()] : [codex()]),
};

const unused = async (): Promise<never> => {
  throw new Error("not used by this fixture");
};
const port: ProvidersPort = {
  supports: (_serverId, feature) => feature === "providerRemoval",
  config: async () => ({}),
  patchProvider: async (_serverId, providerId, patch) => {
    last.set(`${providerId}=${String(patch.enabled)}`);
    if (patch.enabled !== undefined) enabled.set(patch.enabled);
  },
  removeProvider: async (_serverId, providerId) => {
    last.set(`remove:${providerId}`);
    if (providerId === "my-acp") customPresent.set(false);
  },
  addCatalogProvider: async (_serverId, entry) => {
    last.set(`catalog:${entry.id}`);
  },
  diagnostic: async (_serverId, providerId) => `diag ok for ${providerId}`,
  reloadProviders: () => {
    last.set("reloaded");
  },
  refresh: unused,
  presetStore: unused,
  savePreset: unused,
  deletePreset: unused,
  connections: unused,
  saveConnection: unused,
  testConnection: unused,
  refreshConnection: unused,
  deleteConnection: unused,
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <ProvidersPortContext.Provider value={port}>
          <View class="flex-1 gap-3 bg-background p-4">
            <View class="flex-row gap-2">
              <Button size="sm" variant="outline" onPress={() => status.set("offline")}>
                Set offline
              </Button>
              <Button
                size="sm"
                variant="outline"
                onPress={() => {
                  status.set("online");
                  empty.set(true);
                }}
              >
                Set empty
              </Button>
              <Button
                size="sm"
                variant="outline"
                onPress={() => {
                  status.set("online");
                  empty.set(false);
                  customPresent.set(true);
                  enabled.set(true);
                }}
              >
                Reset fixture
              </Button>
            </View>
            <Text>{`last:${last()}`}</Text>
            <ProvidersPage serverId="s1" />
          </View>
        </ProvidersPortContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
