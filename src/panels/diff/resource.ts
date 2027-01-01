import { effect, resource, untracked } from "nsh";

import { DaemonClientContext, type DiffResult } from "@/contracts";
import { bumpDiffRevision, diffRevision } from "@/panels/files";


/** Loads a diff, again whenever `key` or the workspace's working tree changes. */
export function createDiffResource(
  workspaceId: () => string,
  key: () => string,
  load: () => Promise<DiffResult>,
) {
  const daemon = DaemonClientContext();
  effect(() => {
    const id = workspaceId();
    return untracked(() => daemon.watchDiff?.(id, () => bumpDiffRevision(id)));
  });
  return resource(
    () => `${workspaceId()}|${diffRevision(workspaceId())}|${key()}`,
    () => load(),
  );
}
