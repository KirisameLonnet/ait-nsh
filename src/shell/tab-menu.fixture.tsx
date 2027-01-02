import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  CommandRegistryContext,
  createCommandRegistry,
  createMockAitStore,
  createMockDaemonClient,
  createPanelRegistry,
  DaemonClientContext,
  type OpenWorkspacePanel,
  PanelRegistryContext,
} from "@/contracts";
import { registerShownTerminal } from "@/panels/terminal";
import { WorkspaceMenuItems } from "@/sidebar/WorkspaceRow";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";
import { Menu, MenuContent, MenuTrigger } from "@/ui";

import { createShellActions, ShellContext } from "./actions";
import { useShellCommands } from "./commands";
import { NewTabMenu, TabBarOverflowMenu, TabMenuItems } from "./TabMenu";

initThemeBus(BUILTIN_THEME_PRESETS);

const store = createMockAitStore();
const daemon = createMockDaemonClient();
const commands = createCommandRegistry();
const panels = createPanelRegistry();
panels.register({
  kind: "setup",
  title: () => "Pinned Setup",
  allowedZones: ["center", "right", "bottom"],
  closable: false,
  render: () => <View />,
});
const closedIds = signal<string[]>([]);
const baseShell = createShellActions(store, daemon, panels, () => "desktop");
const shell = {
  ...baseShell,
  requestClose(list: readonly OpenWorkspacePanel[]) {
    closedIds.update((prev) => [...prev, ...list.map((p) => p.panelId)]);
    baseShell.requestClose(list);
  },
};

const ws = store.activeWorkspace()!;
const serverId = ws.serverId;
const workspaceId = ws.id;

const agentPanel: OpenWorkspacePanel = {
  panelId: "panel-agent",
  serverId,
  workspaceId,
  zone: "center",
  target: { kind: "agent", agentId: "abcdef1234567" },
};
const terminalPanel: OpenWorkspacePanel = {
  panelId: "panel-terminal",
  serverId,
  workspaceId,
  zone: "center",
  target: { kind: "terminal", terminalId: "term987654321" },
};
const requestedPanel: OpenWorkspacePanel = {
  panelId: "panel-requested",
  serverId,
  workspaceId,
  zone: "center",
  target: { kind: "terminal", terminalId: "zsh-1798800000000" },
};
const pendingPanel: OpenWorkspacePanel = { ...requestedPanel, target: { kind: "terminal", terminalId: "main" } };
registerShownTerminal(
  { serverId, workspaceId, targetId: "zsh-1798800000000" },
  () => ({ id: "realterm42", title: "zsh" }),
);
const filePanel: OpenWorkspacePanel = {
  panelId: "panel-file",
  serverId,
  workspaceId,
  zone: "center",
  target: { kind: "file", path: "src/app.tsx" },
};
const otherPanel: OpenWorkspacePanel = {
  panelId: "panel-browser",
  serverId,
  workspaceId,
  zone: "center",
  target: { kind: "browser", browserId: "browser-1" },
};
const pinnedPanel: OpenWorkspacePanel = {
  panelId: "panel-pinned",
  serverId,
  workspaceId,
  zone: "center",
  target: { kind: "setup", workspaceId },
};
const siblings: readonly OpenWorkspacePanel[] = [
  agentPanel,
  terminalPanel,
  filePanel,
  otherPanel,
];
const pinnedSiblings: readonly OpenWorkspacePanel[] = [pinnedPanel, otherPanel];

const lastSplit = signal("none");

function FixtureBody() {
  useShellCommands(commands, shell);
  return (
    <View class="flex-1 gap-4 bg-background p-6">
      <View class="flex-row flex-wrap items-center gap-3">
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Open Agent Menu
          </MenuTrigger>
          <MenuContent>
            <TabMenuItems panel={agentPanel} siblings={siblings} />
          </MenuContent>
        </Menu>
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Open Terminal Menu
          </MenuTrigger>
          <MenuContent>
            <TabMenuItems panel={terminalPanel} siblings={siblings} />
          </MenuContent>
        </Menu>
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Open Requested Terminal Menu
          </MenuTrigger>
          <MenuContent>
            <TabMenuItems panel={requestedPanel} siblings={siblings} />
          </MenuContent>
        </Menu>
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Open Pending Terminal Menu
          </MenuTrigger>
          <MenuContent>
            <TabMenuItems panel={pendingPanel} siblings={siblings} />
          </MenuContent>
        </Menu>
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Open File Menu
          </MenuTrigger>
          <MenuContent>
            <TabMenuItems panel={filePanel} siblings={siblings} />
          </MenuContent>
        </Menu>
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Open Other Menu
          </MenuTrigger>
          <MenuContent>
            <TabMenuItems panel={otherPanel} siblings={siblings} />
          </MenuContent>
        </Menu>
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Open Pinned Menu
          </MenuTrigger>
          <MenuContent>
            <TabMenuItems panel={pinnedPanel} siblings={pinnedSiblings} />
          </MenuContent>
        </Menu>
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Open Next To Pinned Menu
          </MenuTrigger>
          <MenuContent>
            <TabMenuItems panel={otherPanel} siblings={pinnedSiblings} />
          </MenuContent>
        </Menu>
        <NewTabMenu />
        <Menu>
          <MenuTrigger variant="secondary" size="sm">
            Open Workspace Menu
          </MenuTrigger>
          <MenuContent>
            <WorkspaceMenuItems workspace={ws} store={store} />
          </MenuContent>
        </Menu>
        <TabBarOverflowMenu
          onSplitRight={() => lastSplit.set("right")}
          onSplitDown={() => lastSplit.set("down")}
        />
      </View>
      <Text testID="last-split">{`split:${lastSplit()}`}</Text>
      <Text testID="closed-ids">{`closed:${closedIds().join(",")}`}</Text>
    </View>
  );
}

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={daemon}>
      <CommandRegistryContext.Provider value={commands}>
        <PanelRegistryContext.Provider value={panels}>
          <ShellContext.Provider value={shell}>
            <FixtureBody />
          </ShellContext.Provider>
        </PanelRegistryContext.Provider>
      </CommandRegistryContext.Provider>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
