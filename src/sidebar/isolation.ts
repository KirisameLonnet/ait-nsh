// Which kinds of workspace a project can have, after the original's `new-workspace/isolation.ts`.

import type { WorkspaceIsolationMode } from "@/contracts";

export interface IsolationAvailability {
  /** The project can host a Git worktree or, outside Git, an isolated copy. */
  readonly canCreateWorktree: boolean;
  readonly canSandboxWorktree: boolean;
  /** The Host can create super workspaces and has a Git project to put in one. */
  readonly canCreateSuperWorkspace: boolean;
  /** The Host can run a local directory read-only; needs no worktree support. */
  readonly canReadOnly: boolean;
}

/** Placements weakest first, then read-only. */
export function availableIsolations(available: IsolationAvailability): WorkspaceIsolationMode[] {
  const levels: WorkspaceIsolationMode[] = ["local"];
  if (available.canCreateWorktree) levels.push("worktree");
  if (available.canCreateWorktree && available.canSandboxWorktree) levels.push("sandboxed-worktree");
  if (available.canCreateSuperWorkspace) levels.push("super-workspace");
  if (available.canReadOnly) levels.push("readonly");
  return levels;
}

/** A remembered choice lowered to the strongest level the Host and project support. */
export function effectiveIsolation(
  choice: WorkspaceIsolationMode,
  available: IsolationAvailability,
): WorkspaceIsolationMode {
  if (choice === "readonly") return available.canReadOnly ? "readonly" : "local";
  if (choice === "super-workspace" && available.canCreateSuperWorkspace) return choice;
  if (!available.canCreateWorktree || choice === "local") return "local";
  if (choice === "super-workspace") return "worktree";
  if (choice === "sandboxed-worktree" && !available.canSandboxWorktree) return "worktree";
  return choice;
}

/** Most projects one super workspace may span (`SUPER_WORKSPACE_MAX_PROJECTS`). */
export const SUPER_WORKSPACE_MAX_PROJECTS = 16;
