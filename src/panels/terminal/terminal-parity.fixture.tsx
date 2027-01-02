import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type PanelRenderContext,
  type TerminalSummary,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { TerminalRenamePortContext } from "./rename-port";
import { TerminalPanel, terminalPanelRegistration } from "./TerminalPanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const ws = store.workspaces()[0]!;
const baseDaemon = createMockDaemonClient();

const terms = signal<readonly TerminalSummary[]>([
  { id: "term-1", name: "zsh", title: "Build shell" },
]);

const daemon = {
  ...baseDaemon,
  terminals: (workspaceId: string) => {
    const inner = baseDaemon.terminals(workspaceId);
    return {
      ...inner,
      watch: (onList: (items: readonly TerminalSummary[]) => void) => {
        onList(terms());
        return () => {};
      },
    };
  },
};

const ctx: PanelRenderContext = {
  panelId: "panel-term-1",
  serverId: ws.serverId,
  workspaceId: ws.id,
  target: { kind: "terminal", terminalId: "term-1" },
  openTarget: () => {},
  closeSelf: () => {},
};

const renamePort = {
  rename: async (_serverId: string, _terminalId: string, title: string) => {
    terms.set([{ id: "term-1", name: "zsh", title }]);
  },
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <TerminalRenamePortContext.Provider value={renamePort}>
            <View class="flex-1 flex-col bg-background">
              <Text accessibilityLabel="terminal-tab-title">
                {`tab:${terminalPanelRegistration.title(ctx)}`}
              </Text>
              <TerminalPanel ctx={ctx} />
            </View>
          </TerminalRenamePortContext.Provider>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
