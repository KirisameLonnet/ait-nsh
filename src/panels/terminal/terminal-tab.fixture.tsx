// Tabs of one terminal each: one still listed, one from before a restart, one whose shell fails.

import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";

import {
  AitStoreContext,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type OpenWorkspacePanel,
  type PanelRenderContext,
  type TerminalSummary,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { shownTerminal } from "./shown-terminal";
import { TerminalPanel } from "./TerminalPanel";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const workspace = store.workspaces()[0]!;
const base = createMockDaemonClient();
const closed = signal<readonly string[]>([]);
const target = signal<string | null>(null);
let publish: ((items: readonly TerminalSummary[]) => void) | undefined;
const scripts: readonly TerminalSummary[] = [{ id: "script", name: "Script", title: "Script" }];

const daemon = {
  ...base,
  terminals: (workspaceId: string) => ({
    ...base.terminals(workspaceId),
    watch: (onList: (items: readonly TerminalSummary[]) => void) => {
      publish = onList;
      return () => {};
    },
    create: async () => {
      throw new Error("No shell");
    },
  }),
};

const context = (terminalId: string) =>
  ({
    panelId: terminalId,
    serverId: workspace.serverId,
    workspaceId: workspace.id,
    target: { kind: "terminal", terminalId },
    openTarget: () => {},
    closeSelf: () => closed.update((all) => [...all, terminalId]),
  }) as PanelRenderContext;

const shown = () => {
  const terminalId = target();
  if (terminalId == null) return "none";
  const panel = { ...context(terminalId), zone: "center" } as unknown as OpenWorkspacePanel;
  return shownTerminal(panel)?.id ?? "none";
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <View class="flex-1 bg-background">
            <Text onPress={() => target.set("ended")}>open ended</Text>
            <Text onPress={() => target.set("script")}>open script</Text>
            <Text onPress={() => target.set("1767225600000")}>open new</Text>
            <Text onPress={() => publish?.(scripts)}>list arrives</Text>
            <Text>{`shown ${shown()}`}</Text>
            <Text>{`closed ${closed().join(",")}`}</Text>
            <Each of={target() ? [target()!] : []} key={(id) => id}>
              {(id) => <TerminalPanel ctx={context(id())} />}
            </Each>
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
