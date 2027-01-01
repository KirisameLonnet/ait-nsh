// Port for Git history, branch switching, base branch, rename, stash, merge from base, and refresh.
// Writes are sent once: a lost connection or timeout never retries automatically.

import { context } from "nsh";

export interface GitHostState {
  readonly online: boolean;
  readonly supportsCommitsList: boolean;
  readonly supportsRefresh: boolean;
  readonly supportsSetBase: boolean;
  readonly supportsRenameBranch: boolean;
  readonly supportsMergeFromBase: boolean;
}

export interface CommitEntry {
  readonly sha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly authorName: string;
  readonly authorDate: string;
  readonly isOnRemote: boolean;
  readonly isOnBase?: boolean;
}

export interface CommitListResult {
  readonly baseRef: string | null;
  readonly commits: readonly CommitEntry[];
}

export interface BranchDetail {
  readonly name: string;
  readonly committerDate: number;
  readonly hasLocal?: boolean;
  readonly hasRemote?: boolean;
  readonly localAhead?: number;
  readonly localBehind?: number;
}

export interface BranchSuggestionsResult {
  readonly branches: readonly string[];
  readonly branchDetails: readonly BranchDetail[];
}

export interface BranchValidationResult {
  readonly exists: boolean;
  readonly resolvedRef: string | null;
  readonly isRemote: boolean;
  readonly error: string | null;
}

export interface StashEntry {
  readonly index: number;
  readonly message: string;
  readonly branch: string | null;
  readonly isPaseo: boolean;
}

export interface GitPort {
  host(serverId: string): GitHostState;
  listCommits(workspaceId: string): Promise<CommitListResult>;
  branchSuggestions(
    workspaceId: string,
    query?: string,
    limit?: number,
  ): Promise<BranchSuggestionsResult>;
  validateBranch(workspaceId: string, branchName: string): Promise<BranchValidationResult>;
  switchBranch(workspaceId: string, branch: string): Promise<{ branch: string; source?: "local" | "remote" }>;
  setBase(workspaceId: string, baseRef: string): Promise<void>;
  renameBranch(workspaceId: string, branch: string): Promise<{ currentBranch: string | null }>;
  stashList(workspaceId: string, paseoOnly?: boolean): Promise<readonly StashEntry[]>;
  stashSave(workspaceId: string, branch?: string): Promise<void>;
  stashPop(workspaceId: string, stashIndex: number): Promise<void>;
  mergeFromBase(workspaceId: string, baseRef?: string, requireCleanTarget?: boolean): Promise<void>;
  refresh(workspaceId: string): Promise<void>;
}

export const GitPortContext = context<GitPort | undefined>(undefined);

export function useGitPort(): GitPort | undefined {
  return GitPortContext();
}

export function isGitUnknownOutcomeError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "core_connection_lost" || code === "core_timeout";
}

export function formatGitError(error: unknown): string {
  if (isGitUnknownOutcomeError(error)) {
    return "Connection lost or timed out. The repository operation may or may not have completed — refresh to check the current state before trying again.";
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unknown Git error";
}
