// View preferences, focus requests, and in-progress review editor drafts shared by diff panels.
import { signal } from "nsh";

import type { DiffMode } from "@/contracts";

export interface DiffPrefs {
  readonly mode: DiffMode;
  readonly layout: "split" | "unified";
  readonly ignoreWhitespace: boolean;
  readonly softWrap: boolean;
}

export interface ReviewEditorAnchor {
  readonly path: string;
  readonly side: "old" | "new";
  readonly number: number;
}

export interface ReviewEditorDraft {
  readonly commentId: string | null;
  readonly anchor: ReviewEditorAnchor;
  readonly body: string;
}

const DEFAULT_PREFS: DiffPrefs = {
  mode: "uncommitted",
  layout: "split",
  ignoreWhitespace: false,
  softWrap: false,
};

const prefsSig = signal<Record<string, DiffPrefs>>({});
const focusSig = signal<Record<string, { readonly path: string; readonly seq: number }>>({});
const reviewEditorsSig = signal<Record<string, ReviewEditorDraft>>({});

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

export function reviewEditorDraft(key: string): ReviewEditorDraft | null {
  return reviewEditorsSig()[key] ?? null;
}

export function setReviewEditorDraft(key: string, draft: ReviewEditorDraft | null): void {
  reviewEditorsSig.update((map) => {
    if (draft == null) {
      if (!(key in map)) return map;
      const next = { ...map };
      delete next[key];
      return next;
    }
    return { ...map, [key]: draft };
  });
}

export function updateReviewEditorBody(key: string, body: string): void {
  reviewEditorsSig.update((map) => {
    const existing = map[key];
    if (!existing) return map;
    return { ...map, [key]: { ...existing, body } };
  });
}

export function clearReviewEditorDrafts(): void {
  reviewEditorsSig.set({});
}
