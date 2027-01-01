// Lightweight imperative bridge between shell chrome (`⋯` menus, tab context menu, command
// palette) and a mounted `AgentStreamView`, keeping stream overlays inside the stream pane
// without duplicating any header row above the conversation.

import { signal } from "nsh";

export interface AgentStreamController {
  readonly openFind: () => void;
  readonly toggleBtw: () => void;
  readonly isBtwOpen: () => boolean;
  readonly toggleOutline: () => void;
  readonly isOutlineOpen: () => boolean;
  readonly openExport: () => void;
}

const controllers = new Map<string, AgentStreamController>();
const revisionSig = signal(0);

/** Registers the active `AgentStreamView`'s actions; returns a cleanup callback. */
export function registerAgentStreamController(
  agentId: string,
  controller: AgentStreamController,
): () => void {
  controllers.set(agentId, controller);
  revisionSig.update((n) => n + 1);
  return () => {
    if (controllers.get(agentId) === controller) {
      controllers.delete(agentId);
      revisionSig.update((n) => n + 1);
    }
  };
}

/** Reactively resolves the mounted controller for an agent conversation, if any. */
export function getAgentStreamController(
  agentId: string | undefined,
): AgentStreamController | undefined {
  revisionSig();
  return agentId ? controllers.get(agentId) : undefined;
}
