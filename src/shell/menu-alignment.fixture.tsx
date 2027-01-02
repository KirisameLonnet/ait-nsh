import { mount, View } from "nsh";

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
import { AccountContext } from "@/settings";
import { SidebarFooter } from "@/sidebar/SidebarNav";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Checkbox, Menu, MenuContent, MenuTrigger } from "@/ui";

import { createShellActions, ShellContext } from "./actions";
import { TabMenuItems } from "./TabMenu";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const panels = createPanelRegistry();
const shell = createShellActions(store, daemon, panels, () => "desktop");
const account = {
  view: () => ({ userName: "Demo User" }),
  onChange: () => () => {},
  logout: async () => {},
} as never;

const wsId = store.activeWorkspaceId()!;
const serverId = store.activeServerId()!;
const openPanels = store.openPanels(wsId, serverId);
const agentPanel = openPanels[0]!;

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={daemon}>
      <CommandRegistryContext.Provider value={commands}>
        <PanelRegistryContext.Provider value={panels}>
          <AccountContext.Provider value={account}>
            <ShellContext.Provider value={shell}>
              <View class="flex-1 justify-between bg-background p-6">
                <View class="flex-row items-center gap-4">
                  <Menu>
                    <MenuTrigger variant="secondary" size="sm">
                      Open Tab Menu
                    </MenuTrigger>
                    <MenuContent>
                      <TabMenuItems panel={agentPanel} siblings={openPanels} onZoom={() => {}} />
                    </MenuContent>
                  </Menu>
                  <Checkbox testID="ssl-checkbox" checked={false}>
                    Use SSL / TLS
                  </Checkbox>
                </View>
                <View class="w-64">
                  <SidebarFooter />
                </View>
              </View>
            </ShellContext.Provider>
          </AccountContext.Provider>
        </PanelRegistryContext.Provider>
      </CommandRegistryContext.Provider>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
