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
const serverIdSig = signal("s1");
const status = signal<HostConnectionStatus>("online");
const empty = signal(false);
const enabled = signal(true);
const claudeEnabled = signal(true);
const customPresent = signal(true);
const last = signal("none");
const lastServer = signal("none");
// An open sheet covers the buttons, so the test arms the switch and a diagnostic call makes it.
let switchOnDiagnostic = false;
let diagnostics = 0;
// A native dialog holds every press until it is answered: its title reading the name switches.
let switchOnNameReads = 0;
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
  get name() {
    if (switchOnNameReads > 0) {
      switchOnNameReads -= 1;
      if (switchOnNameReads === 0) queueMicrotask(() => serverIdSig.set("s2"));
    }
    return "My ACP";
  },
  status: "available",
  enabled: true,
  source: "custom",
  authState: "unknown",
  models: [],
});

const missingClaude = (): ProviderDescriptor => ({
  id: "claude",
  name: "Claude Code",
  status: claudeEnabled() ? "not_installed" : "disabled",
  enabled: claudeEnabled(),
  source: "builtin",
  authState: "unknown",
  errorMessage: claudeEnabled() ? "CLI binary `claude` not found in PATH" : undefined,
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
  providers: () =>
    empty()
      ? []
      : customPresent()
        ? [codex(), myAcp(), missingClaude()]
        : [codex(), missingClaude()],
};

const unused = async (): Promise<never> => {
  throw new Error("not used by this fixture");
};
const port: ProvidersPort = {
  supports: (_serverId, feature) => feature === "providerRemoval",
  config: async () => ({}),
  patchProvider: async (serverId, providerId, patch) => {
    lastServer.set(serverId);
    last.set(`${providerId}=${String(patch.enabled)}`);
    if (patch.enabled !== undefined) {
      if (providerId === "codex") enabled.set(patch.enabled);
      if (providerId === "claude") claudeEnabled.set(patch.enabled);
    }
  },
  removeProvider: async (serverId, providerId) => {
    lastServer.set(serverId);
    last.set(`remove:${providerId}`);
    if (providerId === "my-acp") customPresent.set(false);
  },
  addCatalogProvider: async (serverId, entry) => {
    lastServer.set(serverId);
    last.set(`catalog:${entry.id}`);
  },
  diagnostic: async (serverId, providerId) => {
    lastServer.set(serverId);
    diagnostics += 1;
    if (switchOnDiagnostic) {
      switchOnDiagnostic = false;
      serverIdSig.set("s2");
    }
    return `diag ok for ${providerId}@${serverId} #${diagnostics}`;
  },
  reloadProviders: (serverId) => {
    lastServer.set(serverId);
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
              <Button
                size="sm"
                variant="outline"
                onPress={() => serverIdSig.set(serverIdSig() === "s1" ? "s2" : "s1")}
              >
                Switch host
              </Button>
              <Button size="sm" variant="outline" onPress={() => (switchOnDiagnostic = true)}>
                Switch on diagnostic
              </Button>
              <Button size="sm" variant="outline" onPress={() => (switchOnNameReads = 2)}>
                Switch on confirm
              </Button>
            </View>
            <Text>{`shown:${serverIdSig()}`}</Text>
            <Text>{`last:${last()}`}</Text>
            <Text>{`last-server:${lastServer()}`}</Text>
            <ProvidersPage serverId={serverIdSig()} />
          </View>
        </ProvidersPortContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
