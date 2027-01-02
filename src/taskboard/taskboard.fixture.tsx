// Entry for `taskboard.test.tsx`: the board over a port with two hosts, one that can go offline,
// recording what the board asks of the port and the store.
import { mount, signal, Text, View } from "nsh";

import {
  type Agent,
  AitStoreContext,
  type AitStorePort,
  createMockAitStore,
  createMockDaemonClient,
  DaemonClientContext,
  type HostProfile,
  type PermissionRequest,
  type WorkspaceDescriptor,
} from "@/contracts";
import { BUILTIN_THEME_PRESETS } from "@/theme/presets";
import { initThemeBus } from "@/theme/theme-bus";

import type { TaskAgentDetail } from "./model";
import { TaskBoardView } from "./TaskBoardView";
import { type TaskBoardPort, TaskBoardPortContext } from "./taskboard-port";

initThemeBus(BUILTIN_THEME_PRESETS);

const log = signal<readonly string[]>([]);
const record = (line: string) => log.update((lines) => [...lines, line]);

const workspace = (serverId: string, id: string, branch?: string): WorkspaceDescriptor => ({
  id,
  serverId,
  projectId: id,
  projectName: id,
  title: id,
  branch,
  path: `/work/${id}`,
  isolation: "local",
  status: "done",
  unread: false,
  pinned: false,
  updatedAt: 0,
  labelIds: [],
});

const NOW = Date.now();
const MIN = 60_000;

const agent = (serverId: string, id: string, title: string, over: Partial<Agent> = {}): Agent => ({
  id,
  serverId,
  workspaceId: serverId === "mac" ? "nsh" : "daemon",
  title,
  status: "idle",
  providerId: "claude",
  modelId: "opus",
  modeId: "default",
  unread: false,
  subagents: [],
  createdAt: NOW - 45 * MIN,
  updatedAt: NOW - 12 * MIN,
  ...over,
});

const agents = signal<readonly Agent[]>([
  agent("mac", "asking", "Ship the release", { updatedAt: NOW - 2 * MIN }),
  agent("mac", "running", "Rewrite the parser", {
    status: "running",
    thinkingOptionId: "high",
    updatedAt: NOW - MIN,
    subagents: [
      {
        id: "native-check",
        parentAgentId: "running",
        kind: "provider_native",
        title: "Verify AST edge cases",
        status: "running",
        updatedAt: NOW - 30_000,
      },
    ],
  }),
  agent("mac", "helper", "Write parser tests", {
    parentAgentId: "running",
    status: "running",
    updatedAt: NOW - 45_000,
  }),
  agent("mac", "review", "Tidy the docs", { unread: true, updatedAt: NOW - 18 * MIN }),
  ...[1, 2, 3, 4, 5, 6].map((n) =>
    agent("mac", `done-${n}`, `Finished job ${n}`, { updatedAt: NOW - (n + 1) * 60 * MIN }),
  ),
  agent("box", "failed", "Migrate the database", {
    status: "error",
    providerId: "codex",
    modelId: "gpt-5",
    updatedAt: NOW - 8 * MIN,
  }),
]);

const approval: PermissionRequest = {
  id: "perm-1",
  agentId: "asking",
  kind: "tool",
  title: "Run git push",
  createdAt: 1,
  phase: "open",
  options: [
    { id: "allow", label: "Allow once", emphasis: "primary", payload: { behavior: "allow" } },
    { id: "deny", label: "Deny", emphasis: "destructive", payload: { behavior: "deny" } },
  ],
};
const permissions = signal<readonly PermissionRequest[]>([approval]);
const boxOnline = signal(true);

const hostProfile = (id: string, name: string): HostProfile => ({
  id,
  name,
  isLocal: id === "mac",
  preferredKind: "directTcp",
  endpoints: [],
});

const base = createMockAitStore();
const store: AitStorePort = {
  ...base,
  hosts: () => [hostProfile("mac", "MacBook"), hostProfile("box", "Build box")],
  selectWorkspace: (serverId, workspaceId) => record(`workspace:${serverId}:${workspaceId}`),
  openWorkspaceTarget: (target) =>
    record(`open:${target.kind}:${target.kind === "agent" ? target.agentId : ""}`),
};

const detail = (id: string): TaskAgentDetail | undefined =>
  id === "failed" ? { lastError: "relation users already exists" } : undefined;

const change = (id: string, over: Partial<Agent>) =>
  agents.update((list) => list.map((item) => (item.id === id ? { ...item, ...over } : item)));

const port: TaskBoardPort = {
  hosts: () =>
    ["mac", "box"].map((serverId) => ({
      serverId,
      label: serverId === "mac" ? "MacBook" : "Build box",
      shared: false,
      agents: agents().filter((item) => item.serverId === serverId),
      workspaces: [
        workspace(
          serverId,
          serverId === "mac" ? "nsh" : "daemon",
          serverId === "mac" ? "feat/parser" : "main",
        ),
      ],
      detail,
      permissions: (agentId) => permissions().filter((item) => item.agentId === agentId),
    })),
  online: (serverId) => serverId === "mac" || boxOnline(),
  connecting: () => false,
  pendingPermissions: (_serverId, agentId) =>
    permissions().filter((item) => item.agentId === agentId),
  async respondPermission(serverId, agentId, requestId, payload) {
    record(`respond:${serverId}:${agentId}:${requestId}:${String(payload.behavior)}`);
    permissions.update((list) => list.filter((item) => item.id !== requestId));
  },
  async stopAgent(serverId, agentId) {
    record(`stop:${serverId}:${agentId}`);
    change(agentId, { status: "idle" });
  },
  async markAgentRead(serverId, agentId) {
    record(`read:${serverId}:${agentId}`);
    change(agentId, { unread: false });
  },
  async archiveAgent(serverId, agentId) {
    record(`archive:${serverId}:${agentId}`);
    if (agentId === "done-1") throw new Error("Workspace is busy");
    change(agentId, { status: "archived" });
  },
  async latestReply(_serverId, agentId) {
    record(`reply:${agentId}`);
    return `Last words of ${agentId}`;
  },
  refresh: () => record("refresh"),
};

mount(() => (
  <AitStoreContext.Provider value={store}>
    <DaemonClientContext.Provider value={createMockDaemonClient()}>
      <TaskBoardPortContext.Provider value={port}>
        <View class="flex-1 bg-background">
          <TaskBoardView />
          <View class="flex-row items-center gap-1 px-2" style={{ height: 4, opacity: 0.01 }}>
            <Text testID="log" class="text-xs text-muted-foreground">{log().join("|")}</Text>
            <View
              role="button"
              accessibilityLabel="Drop build box"
              onPress={() => boxOnline.set(false)}
              class="h-1 w-4"
            />
            <View
              role="button"
              accessibilityLabel="Clear tasks"
              onPress={() => agents.set([])}
              class="h-1 w-4"
            />
          </View>
        </View>
      </TaskBoardPortContext.Provider>
    </DaemonClientContext.Provider>
  </AitStoreContext.Provider>
));
