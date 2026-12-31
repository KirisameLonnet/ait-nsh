import { ErrorBoundary, mount, Text, View } from "nsh";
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
import { AppShell } from "@/shell/AppShell";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

// Synchronously initialize the theme bus before first frame render (zero startup flash).
initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const daemonClient = createMockDaemonClient();
const commandRegistry = createCommandRegistry();
const panelRegistry = createPanelRegistry();

function Root() {
  return (
    <ErrorBoundary
      fallback={(error, reset) => (
        <View class="flex-1 items-center justify-center gap-3 bg-background p-6">
          <Text class="text-base font-semibold text-destructive">
            {error instanceof Error ? error.message : String(error)}
          </Text>
          <View
            role="button"
            onPress={reset}
            class="rounded-(--radius) bg-primary px-4 py-2 active:opacity-80"
          >
            <Text class="text-sm font-medium text-primary-foreground">Retry</Text>
          </View>
        </View>
      )}
    >
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemonClient}>
          <CommandRegistryContext.Provider value={commandRegistry}>
            <PanelRegistryContext.Provider value={panelRegistry}>
              <View class="flex-1 bg-background">
                <AppShell />
              </View>
            </PanelRegistryContext.Provider>
          </CommandRegistryContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    </ErrorBoundary>
  );
}

mount(() => (
  <Window id="main">
    {() => <Root />}
  </Window>
));
