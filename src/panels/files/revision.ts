// Changes whenever a workspace's working tree did (git action, discard, save), so file
// trees and diffs reload.
import { signal } from "nsh";

const revisionSig = signal<Record<string, number>>({});

export function diffRevision(workspaceId: string): number {
  return revisionSig()[workspaceId] ?? 0;
}

export function bumpDiffRevision(workspaceId: string): void {
  revisionSig.update((map) => ({ ...map, [workspaceId]: (map[workspaceId] ?? 0) + 1 }));
}
