// View preferences and invalidation shared by the diff panels of one workspace.
import { signal } from "nsh";

import type { DiffMode } from "@/contracts";

export interface DiffPrefs {
  readonly mode: DiffMode;
  readonly layout: "split" | "unified";
  readonly ignoreWhitespace: boolean;
  readonly softWrap: boolean;
}

const DEFAULT_PREFS: DiffPrefs = {
  mode: "uncommitted",
  layout: "split",
  ignoreWhitespace: false,
  softWrap: false,
};

const prefsSig = signal<Record<string, DiffPrefs>>({});
const focusSig = signal<Record<string, { readonly path: string; readonly seq: number }>>({});

export function diffPrefs(workspaceId: string): DiffPrefs {
  return prefsSig()[workspaceId] ?? DEFAULT_PREFS;
}

export function updateDiffPrefs(workspaceId: string, patch: Partial<DiffPrefs>): void {
  prefsSig.update((map) => ({
    ...map,
    [workspaceId]: { ...(map[workspaceId] ?? DEFAULT_PREFS), ...patch },
  }));
}

/** The file the Explorer list asked the working diff to scroll to. */
export function diffFocus(workspaceId: string) {
  return focusSig()[workspaceId];
}

export function requestDiffFocus(workspaceId: string, path: string): void {
  focusSig.update((map) => ({ ...map, [workspaceId]: { path, seq: (map[workspaceId]?.seq ?? 0) + 1 } }));
}
