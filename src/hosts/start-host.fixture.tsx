import type { AccountNode, AccountView } from "ait-client-core";
import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  PanelRegistryContext,
} from "@/contracts";
import { AccountContext, type AccountPort } from "@/settings/account";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { NoHost } from "./NoHost";

initThemeBus(BUILTIN_THEME_PRESETS);

const listeners = new Set<(view: AccountView) => void>();
const accountViewSig = signal<AccountView>({
  phase: "signedOut",
  center: { kind: "auto" },
  centerUrl: null,
  userName: null,
  deviceVerified: false,
  credentialPersistenceUnavailable: false,
  error: null,
});

const nodesList: AccountNode[] = [
  { nodeId: "n-mac", name: "Mac Studio", platform: "macos", online: false, current: false },
];

const fakeAccount: AccountPort = {
  view: () => accountViewSig(),
  onChange: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  setCenter: async () => {},
  beginLoopbackLogin: async () => ({ url: "https://example.test/login", expiresAtMs: Date.now() + 60_000 }),
  beginLogin: async () => ({ url: "https://example.test/login", expiresAtMs: Date.now() + 60_000 }),
  completeLogin: async () => {},
  cancelLogin: () => {},
  logout: async () => {
    const next: AccountView = { ...accountViewSig(), phase: "signedOut", userName: null };
    accountViewSig.set(next);
    for (const fn of listeners) fn(next);
  },
  nodes: async () => nodesList,
  removeNode: async () => {},
  request: async () => ({}),
};

const store = { ...createMockAitStore(), hosts: () => [] };
const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const panels = createPanelRegistry();

function signInDemo() {
  const next: AccountView = {
    ...accountViewSig(),
    phase: "online",
    userName: "alice@example.com",
  };
  accountViewSig.set(next);
  for (const fn of listeners) fn(next);
}

function signOutDemo() {
  const next: AccountView = {
    ...accountViewSig(),
    phase: "signedOut",
    userName: null,
  };
  accountViewSig.set(next);
  for (const fn of listeners) fn(next);
}

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={daemon}>
      <CommandRegistryContext.Provider value={commands}>
        <PanelRegistryContext.Provider value={panels}>
          <AccountContext.Provider value={fakeAccount}>
            <View class="flex-1 bg-background">
              <View class="flex-row gap-2 p-2">
                <View role="button" onPress={signInDemo}>
                  <Text>trigger-sign-in</Text>
                </View>
                <View role="button" onPress={signOutDemo}>
                  <Text>trigger-sign-out</Text>
                </View>
              </View>
              <NoHost />
            </View>
          </AccountContext.Provider>
        </PanelRegistryContext.Provider>
      </CommandRegistryContext.Provider>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
