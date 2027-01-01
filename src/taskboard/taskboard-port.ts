/**
 * What the task board needs beyond the frozen contracts. `src/runtime/` provides
 * `TaskBoardPortContext` with a daemon-backed port; without one the board reads the shared
 * store and sends what `DaemonClientPort` can send.
 */
import { computed, context, signal } from "nsh";

import {
  type Agent,
  AitStoreContext,
  type AitStorePort,
  DaemonClientContext,
  type DaemonClientPort,
  type HostProfile,
  type PermissionRequest,
  type WorkspaceDescriptor,
} from "@/contracts";

import { type TaskBoardHost, taskKey } from "./model";

export interface TaskBoardPort {
  /** Every connected host's directory. Reactive. */
  readonly hosts: () => readonly TaskBoardHost[];
  /** False while the host is offline or its directory could not be read. Reactive. */
  readonly online: (serverId: string) => boolean;
  /** True while the host's first connection is still being made. Reactive. */
  readonly connecting: (serverId: string) => boolean;
  /** Pending permission requests of one agent on one host. Reactive. */
  readonly pendingPermissions: (serverId: string, agentId: string) => readonly PermissionRequest[];
  respondPermission(
    serverId: string,
    agentId: string,
    requestId: string,
    payload: Record<string, unknown>,
  ): Promise<void>;
  stopAgent(serverId: string, agentId: string): Promise<void>;
  markAgentRead(serverId: string, agentId: string): Promise<void>;
  archiveAgent(serverId: string, agentId: string): Promise<void>;
  /** The latest assistant message, read for the selected task only. */
  latestReply(serverId: string, agentId: string): Promise<string | null>;
  /** Retries offline hosts and re-reads directories. */
  refresh(): void;
}

/** A host reached only through someone else's share grant. */
export function isSharedHost(host: HostProfile): boolean {
  return host.preferredKind === "shared";
}

/**
 * The port over the shared store. Two operations have no daemon call in `DaemonClientPort`:
 * - `markAgentRead` is remembered on this client until the agent reports new activity;
 * - `refresh` can only reload agents, so offline hosts wait for the connection runtime.
 * A daemon-backed port replaces both.
 */
export function createStoreTaskBoardPort(
  store: AitStorePort,
  daemon: DaemonClientPort,
): TaskBoardPort {
  // Task key to the `updatedAt` the user had seen when marking it read.
  const read = signal<Readonly<Record<string, number>>>({});

  const agentsOf = (serverId: string, workspaces: readonly WorkspaceDescriptor[]): Agent[] => {
    const seen = read();
    return workspaces.flatMap((workspace) =>
      store
        .agentsForWorkspace(workspace.id)
        .filter((agent) => agent.serverId === serverId)
        .map((agent) => {
          const at = seen[taskKey(serverId, agent.id)];
          return agent.unread && at != null && agent.updatedAt <= at
            ? { ...agent, unread: false }
            : agent;
        }),
    );
  };

  const online = (serverId: string) => store.hostSnapshot(serverId)?.status === "online";
  const connecting = (serverId: string) => {
    const status = store.hostSnapshot(serverId)?.status;
    return status === "connecting" || status === "idle";
  };

  const hosts = computed<readonly TaskBoardHost[]>(() =>
    store.hosts().map((host) => {
      const workspaces = store.workspaces().filter((workspace) => workspace.serverId === host.id);
      return {
        serverId: host.id,
        label: host.name,
        shared: isSharedHost(host),
        workspaces,
        agents: agentsOf(host.id, workspaces),
        detail: () => undefined,
        permissions: (agentId: string) => store.pendingPermissions(agentId),
      };
    }),
  );

  return {
    hosts,
    online,
    connecting,
    pendingPermissions: (_serverId, agentId) => store.pendingPermissions(agentId),
    respondPermission: (_serverId, agentId, requestId, payload) =>
      daemon.respondPermission(agentId, requestId, payload),
    stopAgent: (_serverId, agentId) => daemon.cancelAgent(agentId),
    async markAgentRead(serverId, agentId) {
      const agent = store.agentById(agentId);
      if (!agent || agent.serverId !== serverId) return;
      read.update((map) => ({ ...map, [taskKey(serverId, agentId)]: agent.updatedAt }));
    },
    archiveAgent: (_serverId, agentId) => daemon.archiveAgent(agentId),
    async latestReply(_serverId, agentId) {
      const stream = store.streamForAgent(agentId);
      const items = [...stream.tail, ...stream.head];
      for (let index = items.length - 1; index >= 0; index -= 1) {
        const item = items[index];
        if (item?.kind === "assistant_message") return item.markdown;
      }
      return null;
    },
    refresh() {
      for (const host of hosts()) {
        for (const agent of host.agents) void daemon.reloadAgent(agent.id).catch(() => undefined);
      }
    },
  };
}

/** Set by the runtime; `null` means "derive from the store". */
export const TaskBoardPortContext = context<TaskBoardPort | null>(null);

const derived = new WeakMap<AitStorePort, TaskBoardPort>();

/**
 * The provided port, or one over the store and daemon in context. The derived port is kept per
 * store so what it remembers survives closing and reopening the board.
 */
export function useTaskBoardPort(): TaskBoardPort {
  const provided = TaskBoardPortContext();
  if (provided) return provided;
  const store = AitStoreContext();
  const daemon = DaemonClientContext();
  let port = derived.get(store);
  if (!port) {
    port = createStoreTaskBoardPort(store, daemon);
    derived.set(store, port);
  }
  return port;
}
