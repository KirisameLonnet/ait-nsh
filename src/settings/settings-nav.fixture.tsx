import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import { AitStoreContext, createMockAitStore, type HostProfile } from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { SettingsNav, settingsSection } from "./SettingsPage";

initThemeBus(BUILTIN_THEME_PRESETS);

const OWNED_HOST: HostProfile = {
  id: "host-owned",
  name: "Owned Mac",
  isLocal: true,
  preferredKind: "directTcp",
  endpoints: [{ id: "ep-1", kind: "directTcp", label: "127.0.0.1:7316", active: true }],
};

const GUEST_HOST: HostProfile = {
  id: "host-guest",
  name: "Invited Box",
  isLocal: false,
  preferredKind: "shared",
  sharePermission: "view",
  share: {
    resourceKind: "workspace",
    resourceKey: "ws-1",
    displayName: "Invited WS",
    role: "viewer",
    canSendMessage: false,
    allows: [],
  },
  endpoints: [{ id: "ep-2", kind: "shared", label: "Relay", active: true }],
};

const NODE_OPERATOR_HOST: HostProfile = {
  id: "host-node-op",
  name: "Shared Node Op",
  isLocal: false,
  preferredKind: "shared",
  sharePermission: "edit",
  share: {
    resourceKind: "node",
    resourceKey: "",
    displayName: "Shared Node Op",
    role: "operator",
    canSendMessage: true,
    allows: ["*"],
  },
  endpoints: [{ id: "ep-3", kind: "shared", label: "Relay", active: true }],
};

const baseStore = createMockAitStore();
const hostsSig = signal<readonly HostProfile[]>([OWNED_HOST]);

const store = {
  ...baseStore,
  hosts: () => hostsSig(),
  allHosts: () => hostsSig(),
};
store.openSettings("general");

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <View class="flex-1 bg-background">
          <View class="flex-row gap-2 p-2">
            <Button size="sm" onPress={() => hostsSig.set([])}>Mode Empty</Button>
            <Button
              size="sm"
              onPress={() => {
                hostsSig.set([GUEST_HOST]);
                store.openSettings("providers", GUEST_HOST.id);
              }}
            >
              Mode Guest
            </Button>
            <Button
              size="sm"
              onPress={() => {
                hostsSig.set([OWNED_HOST]);
                store.openSettings("general", OWNED_HOST.id);
              }}
            >
              Mode Owned
            </Button>
            <Button
              size="sm"
              onPress={() => {
                hostsSig.set([NODE_OPERATOR_HOST]);
                store.openSettings("providers", NODE_OPERATOR_HOST.id);
              }}
            >
              Mode NodeOp
            </Button>
          </View>
          <View class="min-h-0 flex-1 flex-row">
            <View class="w-[240px]">
              <SettingsNav />
            </View>
            <View class="min-h-0 flex-1 p-4">
              <Text>{`active-section:${settingsSection(store).label}`}</Text>
            </View>
          </View>
        </View>
      </AitStoreContext.Provider>
    )}
  </Window>
));
