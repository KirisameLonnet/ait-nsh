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

const DAY_MS = 24 * 60 * 60 * 1000;

function HistoryFixture() {
  const store = createMockAitStore();
  const baseDaemon = createMockDaemonClient();
  const host = store.hosts()[0]!;
  const logSig = signal<string[]>([]);
  const now = Date.now();

  const entries: AgentHistoryEntry[] = [
    {
      id: `${host.id}/live-1`,
      serverId: host.id,
      workspaceId: store.workspaces()[0]?.id ?? "",
      title: "Active bugfix",
      status: "idle",
      providerId: "claude",
      modelId: "sonnet",
      cwd: "/repo",
      projectName: "ait-nsh",
      workspaceName: "Main",
      branch: "fix/history-rows",
      pendingPermissionCount: 2,
      createdAt: now - 30_000,
      updatedAt: now - 30_000,
    },
    {
      id: `${host.id}/run-1`,
      serverId: host.id,
      workspaceId: store.workspaces()[0]?.id ?? "",
      title: "Running migration",
      status: "running",
      providerId: "codex",
      modelId: "gpt-5",
      cwd: "/repo",
      projectName: "ait-nsh",
      workspaceName: "Migration",
      branch: "feat/migrate",
      createdAt: now - 10_000,
      updatedAt: now - 10_000,
    },
    {
      id: `${host.id}/arch-1`,
      serverId: host.id,
      workspaceId: store.workspaces()[0]?.id ?? "",
      title: "Archived refactor session",
      status: "archived",
      providerId: "claude",
      modelId: "sonnet",
      cwd: "/repo",
      projectName: "ait-nsh",
      workspaceName: "Refactor",
      branch: "chore/cleanup",
      archivedAt: now - 2 * DAY_MS,
      createdAt: now - 3 * DAY_MS,
      updatedAt: now - 2 * DAY_MS,
    },
  ];

  const daemon = {
    ...baseDaemon,
    forServer: () => daemon,
    async archiveAgent(agentId: string) {
      logSig.update((l) => [...l, `archive:${agentId}`]);
    },
    async listAgentHistory(opts?: { search?: string }) {
      const q = opts?.search?.toLowerCase() ?? "";
      const filtered = q
        ? entries.filter(
            (e) =>
              e.title.toLowerCase().includes(q) ||
              (e.branch ?? "").toLowerCase().includes(q) ||
              (e.workspaceName ?? "").toLowerCase().includes(q),
          )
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
