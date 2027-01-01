import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type LoadState,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { UsageSettingsPage } from "./UsageSettingsPage";

initThemeBus(BUILTIN_THEME_PRESETS);

const baseStore = createMockAitStore();
const baseClient = createMockDaemonClient();

const secondHost = {
  id: "host-secondary",
  name: "Build Box",
  isLocal: false,
  preferredKind: "directTcp" as const,
  endpoints: [{ id: "ep-2", kind: "directTcp" as const, label: "tcp", host: "127.0.0.1", port: 9999, active: true }],
};
baseStore.upsertHost(secondHost, {
  serverId: secondHost.id,
  status: "online",
  features: baseStore.hostSnapshot(baseStore.hosts()[0]!.id)!.features,
});

const usageStateSig = signal<LoadState>({ status: "ready" });
const failRefreshSig = signal(false);

const store: AitStorePort = {
  ...baseStore,
  resourceState: (name) => (name === "usage" ? usageStateSig() : undefined),
  reloadResource: (name) => {
    if (name === "usage") usageStateSig.set({ status: "ready" });
  },
};

const client = {
  ...baseClient,
  async refreshUsage() {
    if (failRefreshSig()) throw new Error("quota endpoint down");
  },
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={client}>
          <View class="flex-1 bg-background p-4">
            <View class="flex-row gap-2 pb-2">
              <View role="button" onPress={() => failRefreshSig.set(true)}>
                <Text>fail-refresh</Text>
              </View>
              <View role="button" onPress={() => usageStateSig.set({ status: "offline" })}>
                <Text>set-offline</Text>
              </View>
              <Text>sidebar:{store.settings().usageSidebarHostId ?? "none"}</Text>
              <Text>bar:{store.settings().statusBarUsageMode ?? "auto"}</Text>
            </View>
            <UsageSettingsPage serverId={secondHost.id} />
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
