import { mount, signal, Text, View } from "nsh";

import {
  AitStoreContext,
  CommandRegistryContext,
  DaemonClientContext,
  createMockAitStore,
  createMockDaemonClient,
  type AgentHistoryEntry,
  type CommandDescriptor,
  type CommandRegistryPort,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS, initThemeBus } from "@/theme";

import { SessionsView } from "./SessionsView";
import { SidebarFooter, SidebarNavRows } from "./SidebarNav";

initThemeBus(BUILTIN_THEME_PRESETS);

function HistoryFixture() {
  const store = createMockAitStore();
  const baseDaemon = createMockDaemonClient();
  const host = store.hosts()[0]!;
  const logSig = signal<string[]>([]);

  const entries: AgentHistoryEntry[] = [
    {
      id: `${host.id}/arch-1`,
      serverId: host.id,
      workspaceId: store.workspaces()[0]?.id ?? "",
      title: "Archived refactor session",
      status: "archived",
      providerId: "claude",
      modelId: "sonnet",
      cwd: "/repo",
      workspaceName: "Main",
      archivedAt: Date.now() - 60_000,
      createdAt: Date.now() - 120_000,
      updatedAt: Date.now() - 60_000,
    },
    {
      id: `${host.id}/live-1`,
      serverId: host.id,
      workspaceId: store.workspaces()[0]?.id ?? "",
      title: "Active bugfix",
      status: "idle",
      providerId: "claude",
      modelId: "sonnet",
      cwd: "/repo",
      workspaceName: "Main",
      createdAt: Date.now() - 30_000,
      updatedAt: Date.now() - 30_000,
    },
  ];

  const daemon = {
    ...baseDaemon,
    forServer: () => daemon,
    async listAgentHistory(opts?: { search?: string }) {
      const q = opts?.search?.toLowerCase() ?? "";
      const filtered = q
        ? entries.filter((e) => e.title.toLowerCase().includes(q))
        : entries;
      return { entries: filtered, hasMore: false };
    },
  };

  const registry: CommandRegistryPort = {
    register: () => () => {},
    list: () => [] as CommandDescriptor[],
    search: () => [] as CommandDescriptor[],
    execute: async (id: string) => {
      logSig.update((l) => [...l, `cmd:${id}`]);
      return true;
    },
    shortcutFor: () => undefined,
    setShortcutOverride: () => {},
    resetShortcuts: () => {},
  };

  return (
    <AitStoreContext.Provider value={{ ...store, activeWorkspaceId: () => null }}>
      <DaemonClientContext.Provider value={daemon}>
        <CommandRegistryContext.Provider value={registry}>
          <View class="flex-col flex-1 bg-background">
            <SidebarNavRows />
            <SessionsView onOpenAgent={(entry) => logSig.update((l) => [...l, `open:${entry.id}`])} />
            <SidebarFooter />
            <Text accessibilityLabel="log">{logSig().join(",")}</Text>
          </View>
        </CommandRegistryContext.Provider>
      </DaemonClientContext.Provider>
    </AitStoreContext.Provider>
  );
}

mount(() => <HistoryFixture />);
