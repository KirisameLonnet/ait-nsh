// The desktop shell with a switchable guest Host: which menus offer `Share…`, and for what.

import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  type AitStorePort,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  PanelRegistryContext,
} from "@/contracts";
import { AppShell } from "@/shell/AppShell";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Button } from "@/ui";

import { type SharingPort, SharingPortContext } from "./port";

initThemeBus(BUILTIN_THEME_PRESETS);

const guest = signal(false);
const listed = signal("");
const mock = createMockAitStore();
const store: AitStorePort = {
  ...mock,
  // A pinned workspace leaves its project, and the seed has no other one.
  workspaces: () => mock.workspaces().map((one) => ({ ...one, pinned: false })),
  hosts: () =>
    mock.hosts().map((host) => (guest() ? { ...host, sharePermission: "view" as const } : host)),
};

const port = {
  host: () => ({ online: true, isGuest: guest(), supportsSharing: true }),
  account: () => ({ signedIn: false, centerUrl: null, userName: null, accountId: null }),
  listShares: async (serverId: string) => {
    listed.set(serverId);
    return { shares: [], groups: [] };
  },
} as unknown as SharingPort; // The sheet of a new share only lists.

const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const panels = createPanelRegistry();

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <CommandRegistryContext.Provider value={commands}>
            <PanelRegistryContext.Provider value={panels}>
              <SharingPortContext.Provider value={port}>
                <View class="flex-1 bg-background">
                  <Button size="sm" onPress={() => guest.set(true)}>
                    become guest
                  </Button>
                  <Text accessibilityLabel="listed">{listed()}</Text>
                  <AppShell />
                </View>
              </SharingPortContext.Provider>
            </PanelRegistryContext.Provider>
          </CommandRegistryContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
