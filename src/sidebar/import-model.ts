// Pure helpers for Import Session dialog: pagination, workspace target resolution,
// directory labeling, and specific empty-state messaging.

import type { ImportableSession, ProjectDescriptor } from "@/contracts";

export const IMPORT_ALL_PROVIDERS = "__all__";
export const IMPORT_INITIAL_LIMIT = 15;
const IMPORT_PAGE_LIMITS: readonly number[] = [IMPORT_INITIAL_LIMIT, 45, 90, 200];

export function nextImportPageLimit(current: number): number {
  return IMPORT_PAGE_LIMITS.find((candidate) => candidate > current) ?? current;
}

export function hasMoreImportSessions(entryCount: number, limit: number): boolean {
  return nextImportPageLimit(limit) > limit && entryCount >= limit;
}

function stripTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/**
 * Only binds the import to `workspaceId` when the selected session belongs to that workspace's
 * directory; under "Show all", sessions from other directories import cross-workspace.
 */
export function resolveImportTarget(input: {
  readonly entryCwd: string;
  readonly workspaceCwd?: string;
  readonly workspaceId?: string;
  readonly isScopedListing: boolean;
}): { readonly workspaceId?: string; readonly crossWorkspace: boolean } {
  if (!input.workspaceId || !input.workspaceCwd) {
    return { crossWorkspace: true };
  }
  const sameWorkspace =
    input.isScopedListing ||
    stripTrailingSlash(input.entryCwd) === stripTrailingSlash(input.workspaceCwd);
  return sameWorkspace
    ? { workspaceId: input.workspaceId, crossWorkspace: false }
    : { crossWorkspace: true };
}

/** Maps a session's `cwd` to `Project · relative/path` when owned by a known project. */
export function formatImportDirectory(
  cwd: string,
  projects: readonly Pick<ProjectDescriptor, "name" | "rootPath">[],
): string {
  const normalized = stripTrailingSlash(cwd.trim());
  if (!normalized) return "";
  let bestRoot = "";
  let bestName = "";
  for (const project of projects) {
    const root = stripTrailingSlash(project.rootPath);
    if (!root || root.length <= bestRoot.length) continue;
    if (normalized === root || normalized.startsWith(`${root}/`)) {
      bestRoot = root;
      bestName = project.name;
    }
  }
  if (!bestRoot) return normalized;
  const rel = normalized.slice(bestRoot.length + 1);
  return rel ? `${bestName} · ${rel}` : bestName;
}

export function resolveImportEmptyMessage(input: {
  readonly hostOnline: boolean;
  readonly hasImportableProviders: boolean;
  readonly query: string;
  readonly selectedProviderLabel?: string;
  readonly filteredAlreadyImportedCount: number;
}): string {
  if (!input.hostOnline) return "Connect to a host to import sessions.";
  if (!input.hasImportableProviders) return "No importable providers are enabled.";
  if (input.query.trim().length > 0) return "No sessions match your search.";
  if (input.filteredAlreadyImportedCount > 0) return "All recent sessions are already imported.";
  if (input.selectedProviderLabel) return `No ${input.selectedProviderLabel} sessions found.`;
  return "No recent sessions to import.";
}

export function sessionDisplayTitle(entry: ImportableSession): string {
  return entry.title.trim() || entry.lastPrompt?.trim() || "Untitled session";
}
