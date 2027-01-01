// The action port on the real core. Host scoping: ids are keys and route themselves; `forServer`
// only decides for calls without one.

import type { DaemonClientPort } from "../contracts/transport";
import { createAgentActions } from "./daemon-agent";
import { createWorkspaceActions, type DiffWatches, type FileMemory } from "./daemon-workspace";
import { createContext, type Deps } from "./context";

export function createDaemonClient(
  deps: Deps,
  scope?: string,
  memory: FileMemory = new Map(),
  watches: DiffWatches = new Map(),
): DaemonClientPort {
  const context = createContext(deps, scope);
  return {
    forServer: (serverId) => createDaemonClient(deps, serverId, memory, watches),
    ...createAgentActions(context),
    ...createWorkspaceActions(context, memory, watches),
  };
}
