// What every action of the daemon port shares: the core, the tree and the default Host.

import type { AgentView, HostSession, TreeSnapshot, WorkspaceView } from "ait-client-core";

import { type CorePort, failure, request } from "./host";
import { key, splitKey } from "./keys";

export interface Deps {
  readonly core: CorePort;
  /** The tree as last pushed: reading `Core.tree()` would copy all of it. */
  readonly tree: () => TreeSnapshot;
  /** The selected Host, for calls that name none. */
  readonly activeServerId: () => string | null;
}

export function createContext(deps: Deps, scope?: string) {
  const server = (serverId?: string): string => {
    const id = serverId ?? scope ?? deps.activeServerId() ?? deps.core.hosts()[0]?.serverId;
    if (!id) throw failure("core_unknown_host", "No Host is selected.");
    return id;
  };
  /** A UI id as `[serverId, entityId]`. */
  const target = (id: string): [string, string] => (id.includes("/") ? splitKey(id) : [server(), id]);
  const workspace = (id: string): WorkspaceView => {
    const [serverId, workspaceId] = target(id);
    const found = deps.tree().workspaces.find((one) => one.key === key(serverId, workspaceId));
    if (!found) throw failure("not_found", `Unknown workspace ${workspaceId}.`);
    return found;
  };
  const agent = (id: string): AgentView => {
    const [serverId, agentId] = target(id);
    const found = deps.tree().agents.find((one) => one.key === key(serverId, agentId));
    if (!found) throw failure("not_found", `Unknown agent ${agentId}.`);
    return found;
  };
  return {
    deps,
    scope,
    server,
    target,
    workspace,
    agent,
    host(serverId?: string): HostSession {
      return deps.core.host(server(serverId));
    },
    session(id: string) {
      const [serverId, agentId] = target(id);
      return deps.core.host(serverId).agent(agentId);
    },
    send(serverId: string, method: string, params: Record<string, unknown>) {
      return request(deps.core, serverId, method, params);
    },
  };
}

export type Context = ReturnType<typeof createContext>;
