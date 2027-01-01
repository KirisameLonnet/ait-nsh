// Port for Workspace Setup progress (`workspace.setup.*`), Worktree management (`workspace.worktree.*`),
// and Host workspace config (`daemon.config.{get,set}`).
// Writes are sent once: a lost connection or timeout never retries automatically.

import { context } from "nsh";

export type SetupStatus = "running" | "completed" | "failed" | "blocked";
export type SetupCommandStatus = "running" | "completed" | "failed";

export interface SetupHostState {
  readonly online: boolean;
  readonly supportsSetupRun: boolean;
  readonly supportsSetupObservation: boolean;
}

export interface HostWorkspacesConfig {
  readonly autoArchiveAfterMerge: boolean;
  readonly gitWorktreeSubcommand?: string;
}

export interface HostWorkspacesConfigPatch {
  readonly autoArchiveAfterMerge?: boolean;
  readonly gitWorktreeSubcommand?: string;
}

export interface SetupCommandSnapshot {
  readonly index: number;
  readonly command: string;
  readonly cwd: string;
  readonly log: string;
  readonly status: SetupCommandStatus;
  readonly exitCode: number | null;
  readonly durationMs?: number;
}

export interface SetupBlockedSource {
  readonly kind: "change_request";
  readonly forge: string;
  readonly number: number;
  readonly headRepository: string;
}

export interface SetupSnapshot {
  readonly revision?: number;
  readonly status: SetupStatus;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly log: string;
  readonly commands: readonly SetupCommandSnapshot[];
  readonly error: string | null;
  readonly blockedSource?: SetupBlockedSource;
}

export interface SetupSummary {
  readonly status: SetupStatus;
  readonly hasCommands: boolean;
  readonly revision?: number;
}

export interface WorktreeEntry {
  readonly worktreePath: string;
  readonly createdAt: string;
  readonly branchName: string | null;
  readonly head: string | null;
}

export interface CreateWorktreeInput {
  readonly cwd: string;
  readonly projectId?: string;
  readonly worktreeSlug?: string;
  readonly refName?: string;
  readonly action?: "branch-off" | "checkout";
}

export interface CreateWorktreeResult {
  readonly workspaceId: string | null;
  readonly directory: string | null;
  readonly setupSkippedReason?: string;
}

export interface ArchiveWorktreeInput {
  readonly worktreePath?: string;
  readonly repoRoot?: string;
  readonly branchName?: string;
  readonly workspaceId?: string;
  readonly scope?: "workspace" | "worktree";
}

export interface WorkspaceSetupPort {
  host(serverId: string): SetupHostState;
  setupStatus(workspaceId: string): Promise<SetupSnapshot | null>;
  setupSummary(workspaceId: string): Promise<SetupSummary | null>;
  setupSubscribe(
    workspaceId: string,
    onUpdate: (snapshot: SetupSnapshot | null) => void,
    onError?: (message: string) => void,
  ): () => void;
  setupRun(workspaceId: string): Promise<{ started: boolean }>;
  listWorktrees(
    serverId: string,
    input: { readonly cwd?: string; readonly repoRoot?: string },
  ): Promise<readonly WorktreeEntry[]>;
  createWorktree(serverId: string, input: CreateWorktreeInput): Promise<CreateWorktreeResult>;
  archiveWorktree(serverId: string, input: ArchiveWorktreeInput): Promise<void>;
  getWorkspacesConfig(serverId: string): Promise<HostWorkspacesConfig>;
  patchWorkspacesConfig(serverId: string, patch: HostWorkspacesConfigPatch): Promise<void>;
}

export const WorkspaceSetupPortContext = context<WorkspaceSetupPort | undefined>(undefined);

export function useWorkspaceSetupPort(): WorkspaceSetupPort | undefined {
  return WorkspaceSetupPortContext();
}

export function isSetupUnknownOutcome(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  return code === "core_connection_lost" || code === "core_timeout";
}

export function formatSetupError(error: unknown): string {
  if (isSetupUnknownOutcome(error)) {
    return "Connection lost or timed out. Outcome is unknown — check status before trying again.";
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  if (typeof error === "string" && error.length > 0) return error;
  return "Unknown error";
}

export function shouldAcceptSetupRevision(
  currentRevision: number | undefined,
  nextRevision: number | undefined,
): boolean {
  if (currentRevision === undefined || nextRevision === undefined) return true;
  return nextRevision >= currentRevision;
}
