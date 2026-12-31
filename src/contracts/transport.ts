import type { TerminalConnect } from "tyray-nsh-ui";

import type {
  Agent,
  ComposerAttachment,
  DiffFileSummary,
  DiffMode,
  FileNodeEntry,
  RewindScope,
  ScheduleEntry,
  WorkspaceIsolationMode,
  WorkspaceRecoveryStatus,
} from "./models";

export interface SendPromptPayload {
  readonly text: string;
  readonly attachments?: readonly ComposerAttachment[];
  readonly mode?: "send" | "queue" | "steer" | "interrupt";
  readonly clientMessageId?: string;
}

export interface CreateWorkspacePayload {
  readonly serverId: string;
  readonly projectId: string;
  readonly title?: string;
  readonly baseBranch?: string;
  readonly isolation: WorkspaceIsolationMode;
  readonly initialPrompt?: string;
}

export interface FileReadResult {
  readonly content: string;
  readonly revision: string;
  readonly modifiedAt: number;
  readonly binary?: boolean;
  readonly mimeType?: string;
}

export interface FileWriteResult {
  readonly revision: string;
  readonly modifiedAt: number;
}

export interface DiffResult {
  readonly patch: string;
  readonly files: readonly DiffFileSummary[];
  readonly baseRef?: string;
  readonly headRef?: string;
}

export type GitActionKind =
  | "commit"
  | "pull"
  | "push"
  | "rebase"
  | "create_pr"
  | "merge_pr"
  | "auto_merge_pr"
  | "merge_branch"
  | "reset_workspace";

/**
 * Daemon RPC / transport abstraction consumed by UI shards.
 * Shields UI layers from TCP / Unix socket / Named Pipe / SSH / Relay transport details.
 */
export interface DaemonClientPort {
  // Agent lifecycle & messaging
  createAgent(workspaceId: string, opts?: { providerId?: string; modelId?: string; title?: string }): Promise<Agent>;
  forkAgent(agentId: string, opts?: { turnId?: string; newWorkspace?: boolean }): Promise<Agent>;
  renameAgent(agentId: string, title: string): Promise<void>;
  archiveAgent(agentId: string): Promise<void>;
  reloadAgent(agentId: string): Promise<void>;
  sendPrompt(agentId: string, payload: SendPromptPayload): Promise<void>;
  cancelAgent(agentId: string, opts?: { keepQueue?: boolean }): Promise<void>;
  rewindAgent(agentId: string, turnId: string, scope: RewindScope): Promise<void>;
  loadOlderStream(agentId: string): Promise<void>;

  // Queue operations
  editQueuedMessage(agentId: string, queuedId: string, text: string): Promise<void>;
  steerQueuedMessage(agentId: string, queuedId: string): Promise<void>;
  removeQueuedMessage(agentId: string, queuedId: string): Promise<void>;

  // Permissions, modes, models & /btw
  respondPermission(agentId: string, requestId: string, response: Record<string, unknown>): Promise<void>;
  setAgentMode(agentId: string, modeId: string): Promise<void>;
  setAgentModel(agentId: string, providerId: string, modelId: string, thinkingOptionId?: string): Promise<void>;
  startBtw(agentId: string, prompt: string): Promise<string>;
  cancelBtw(agentId: string, btwId: string): Promise<void>;

  // Subagents
  guideSubagent(parentAgentId: string, subagentId: string, text: string): Promise<void>;
  stopSubagent(parentAgentId: string, subagentId: string): Promise<void>;
  detachSubagent(parentAgentId: string, subagentId: string): Promise<void>;
  archiveSubagent(parentAgentId: string, subagentId: string): Promise<void>;

  // Workspaces & Git
  createWorkspace(payload: CreateWorkspacePayload): Promise<{ workspaceId: string }>;
  inspectWorkspaceRecovery(workspaceId: string): Promise<{ status: WorkspaceRecoveryStatus; reason?: string }>;
  getDiff(
    workspaceId: string,
    mode: DiffMode,
    opts?: { ignoreWhitespace?: boolean; baseRef?: string },
  ): Promise<DiffResult>;
  getTurnDiff(workspaceId: string, turnId: string, path?: string): Promise<DiffResult>;
  getCommitDiff(workspaceId: string, sha: string): Promise<DiffResult>;
  discardChanges(workspaceId: string, paths: readonly string[]): Promise<void>;
  runGitAction(workspaceId: string, action: GitActionKind, params?: Record<string, unknown>): Promise<void>;

  // Files & Notepad
  listDirectory(workspaceId: string, dirPath: string): Promise<readonly FileNodeEntry[]>;
  suggestPaths(
    workspaceId: string,
    query: string,
    opts?: { includeFiles?: boolean; includeDirectories?: boolean },
  ): Promise<readonly string[]>;
  readFile(workspaceId: string, path: string): Promise<FileReadResult>;
  writeFile(
    workspaceId: string,
    path: string,
    content: string,
    expectedRevision?: string,
  ): Promise<FileWriteResult>;
  createFileOrDir(workspaceId: string, path: string, isDir: boolean): Promise<void>;
  renamePath(workspaceId: string, oldPath: string, newPath: string): Promise<void>;
  deletePath(workspaceId: string, path: string): Promise<void>;
  getWorkspaceNotepad(workspaceId: string): Promise<{ directory: string; path: string }>;

  // Terminal & Scripts
  createTerminalConnect(workspaceId: string, terminalId: string, profileId?: string): TerminalConnect;
  runWorkspaceScript(workspaceId: string, scriptId: string, action: "start" | "stop" | "restart"): Promise<void>;

  // Usage & Schedules
  refreshUsage(serverId: string, providerId?: string): Promise<void>;
  saveSchedule(entry: ScheduleEntry): Promise<ScheduleEntry>;
  deleteSchedule(serverId: string, scheduleId: string): Promise<void>;
  runScheduleNow(serverId: string, scheduleId: string): Promise<void>;
}
