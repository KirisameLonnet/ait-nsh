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
const hidden = signal(false);
const target = signal<string | null>(null);
const shouldFailCreate = signal(true);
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
      if (shouldFailCreate()) throw new Error("No shell");
      return "created-real-1";
    },
  }),
};

const panelFor = (terminalId: string) => {
  const open = store
    .openPanels(workspace.id, workspace.serverId)
    .find((p) => p.target.kind === "terminal");
  if (open) return open;
  return {
    panelId: `panel-terminal:${terminalId}`,
    serverId: workspace.serverId,
    workspaceId: workspace.id,
    zone: "bottom" as const,
    target: { kind: "terminal" as const, terminalId },
  };
};

const context = (panel: OpenWorkspacePanel) =>
  ({
    panelId: panel.panelId,
    serverId: panel.serverId,
    workspaceId: panel.workspaceId,
    target: panel.target,
    openTarget: () => {},
    closeSelf: () => closed.update((all) => [...all, panel.target.kind === "terminal" ? panel.target.terminalId : panel.panelId]),
  }) as PanelRenderContext;

const currentPanel = () => {
  if (hidden()) return null;
  const terminalId = target();
  if (terminalId == null) return null;
  return panelFor(terminalId);
};

const shown = () => {
  const panel = currentPanel();
  if (!panel) return "none";
  return shownTerminal(panel)?.id ?? "none";
};

const openTargetId = () => {
  const open = store
    .openPanels(workspace.id, workspace.serverId)
    .find((p) => p.target.kind === "terminal");
  return open && open.target.kind === "terminal" ? open.target.terminalId : "none";
};

mount(() => (
  <Window id="main">
    {() => (
      <AitStoreContext.Provider value={store}>
        <DaemonClientContext.Provider value={daemon}>
          <View class="flex-1 bg-background">
            <Text onPress={() => { shouldFailCreate.set(true); target.set("ended"); }}>open ended</Text>
            <Text onPress={() => { shouldFailCreate.set(true); target.set("script"); }}>open script</Text>
            <Text onPress={() => { shouldFailCreate.set(true); target.set("1767225600000"); }}>open new</Text>
            <Text
              onPress={() => {
                shouldFailCreate.set(false);
                store.openWorkspaceTarget({ kind: "terminal", terminalId: "1767225600001" }, "bottom");
                target.set("1767225600001");
              }}
            >
              open created
            </Text>
            <Text onPress={() => publish?.(scripts)}>list arrives</Text>
            <Text
              onPress={() =>
                publish?.([
                  ...scripts,
                  { id: "created-real-1", name: "Shell", title: "Shell" },
                ])
              }
            >
              list with created arrives
            </Text>
            <Text onPress={() => hidden.set(true)}>unmount tab</Text>
            <Text onPress={() => hidden.set(false)}>remount tab</Text>
            <Text>{`shown ${shown()}`}</Text>
            <Text>{`panel ${openTargetId()}`}</Text>
            <Text>{`closed ${closed().join(",")}`}</Text>
            <Each of={currentPanel() ? [currentPanel()!] : []} key={(p) => p.panelId}>
              {(p) => <TerminalPanel ctx={context(p())} />}
            </Each>
          </View>
        </DaemonClientContext.Provider>
      </AitStoreContext.Provider>
    )}
  </Window>
));
