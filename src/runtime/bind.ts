// Applying the core's patches to snapshots. Unchanged rows keep their identity.

import type { TimelinePatch, TimelineSnapshot, TreePatch, TreeSnapshot } from "ait-client-core";

/** The snapshot after a patch; `null` when a patch was missed: read the snapshot again. */
export function applyTimeline(state: TimelineSnapshot, patch: TimelinePatch): TimelineSnapshot | null {
  if (patch.baseRevision !== state.revision) return null;
  const rows = state.rows.slice();
  for (const op of patch.ops) {
    switch (op.op) {
      case "splice":
        rows.splice(op.index, op.remove, ...op.rows);
        break;
      case "update":
        rows[op.index] = op.row;
        break;
      case "append": {
        const row = rows[op.index];
        if (!row || row.id !== op.id) return null;
        const body = row.body;
        if (body.kind !== "assistant_message" && body.kind !== "thought") return null;
        rows[op.index] = { ...row, body: { ...body, text: body.text + op.text } };
        break;
      }
    }
  }
  const { revision, epoch, phase, hasOlder, loadingOlder, hasNewer, error } = patch;
  return { revision, epoch, rows, phase, hasOlder, loadingOlder, hasNewer, error };
}

function merge<T extends { key: string }>(all: T[], changed: T[], removed: string[]): T[] {
  if (changed.length === 0 && removed.length === 0) return all;
  const next = new Map(all.map((one) => [one.key, one]));
  for (const id of removed) next.delete(id);
  for (const one of changed) next.set(one.key, one);
  return [...next.values()];
}

/** The tree after a patch; `null` when a patch was missed. */
export function applyTree(state: TreeSnapshot, patch: TreePatch): TreeSnapshot | null {
  if (patch.baseRevision !== state.revision) return null;
  return {
    revision: patch.revision,
    projects: merge(state.projects, patch.projects, patch.removedProjects),
    workspaces: merge(state.workspaces, patch.workspaces, patch.removedWorkspaces),
    agents: merge(state.agents, patch.agents, patch.removedAgents),
    listed: patch.listed,
  };
}
