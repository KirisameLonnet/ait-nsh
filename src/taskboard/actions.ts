/** One-click task operations: what is in flight and what failed, shared by cards and details. */
import { signal } from "nsh";

import type { BoardTask } from "./model";
import type { TaskBoardPort } from "./taskboard-port";

export type TaskOperation = "stop" | "markRead" | "archive";

export interface TaskOperations {
  readonly pending: (key: string) => TaskOperation | undefined;
  readonly error: (key: string) => string | undefined;
  run(task: BoardTask, operation: TaskOperation): Promise<void>;
}

function without<T>(map: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}

export function createTaskOperations(port: TaskBoardPort): TaskOperations {
  const pending = signal<Readonly<Record<string, TaskOperation>>>({});
  const errors = signal<Readonly<Record<string, string>>>({});

  return {
    pending: (key) => pending()[key],
    error: (key) => errors()[key],
    async run(task, operation) {
      if (pending()[task.key]) return;
      pending.update((map) => ({ ...map, [task.key]: operation }));
      errors.update((map) => without(map, task.key));
      try {
        if (operation === "stop") await port.stopAgent(task.serverId, task.agentId);
        else if (operation === "markRead") await port.markAgentRead(task.serverId, task.agentId);
        else await port.archiveAgent(task.serverId, task.agentId);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        errors.update((map) => ({ ...map, [task.key]: message }));
      } finally {
        pending.update((map) => without(map, task.key));
      }
    },
  };
}
