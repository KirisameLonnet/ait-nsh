// The app before it knows any Host.

import { mount, View } from "nsh";
import { Window } from "nsh/desktop";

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
import { AppShell } from "@/shell";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = { ...createMockAitStore(), hosts: () => [] };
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
              <View class="flex-1 bg-background">
                <AppShell />
              </View>
            </PanelRegistryContext.Provider>
          </CommandRegistryContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
