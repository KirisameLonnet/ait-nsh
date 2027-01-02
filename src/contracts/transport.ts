import type { TerminalSession } from "ait-client-core";

import type {
  Agent,
  AgentFeature,
  AgentFeatureValues,
  AgentHistoryPage,
  AgentModeId,
  AgentModelPresetContext,
  AgentTimelinePromptIndex,
  ComposerAttachment,
  CreateAgentModelPreset,
  DiffFileSummary,
  DiffMode,
  FileNodeEntry,
  ForgeSearchItem,
  ForgeSearchOptions,
  ImportableSessionList,
  ModelPresetSelection,
  PermissionStatusCheck,
  ProjectDescriptor,
  ProviderPresetListResult,
  ProviderPresetSaveInput,
  RewindScope,
  ScheduleEntry,
  TerminalProfile,
  ScheduleRun,
  TimelineExportFormat,
  TimelineExportProgress,
  TimelineExportResult,
  TimelineExportScope,
  WorkspaceIsolationMode,
  WorkspaceRecoveryStatus,
} from "./models";

export interface SendPromptPayload {
  readonly text: string;
  readonly attachments?: readonly ComposerAttachment[];
  /**
   * Bytes of `file` and `image` attachments picked on this device, keyed by attachment id.
   * The transport uploads them (binary chunk frames) before the prompt references them.
   */
  readonly attachmentFiles?: Readonly<Record<string, File>>;
  readonly mode?: "send" | "queue" | "steer" | "interrupt";
  readonly clientMessageId?: string;
}

export interface TerminalSummary {
  readonly id: string;
  readonly name: string;
  /** The title its program set. */
  readonly title?: string;
}

export interface WorkspaceTerminals {
  /** Every live terminal of the workspace, again after each change and reconnect. */
  watch(listener: (terminals: readonly TerminalSummary[]) => void, onError: (message: string) => void): () => void;
  /** Resolves with the new terminal's id. */
  create(profile?: TerminalProfile): Promise<string>;
  kill(terminalId: string): Promise<void>;
  /** The core's session: `AitTerminal` shows its `view().feed`. */
  open(terminalId: string): TerminalSession;
}

export interface CreateAgentOptions {
  readonly providerId?: string;
  readonly modelId?: string;
  readonly title?: string;
  readonly modeId?: AgentModeId;
  readonly thinkingOptionId?: string;
  readonly speedOptionId?: string;
  readonly featureValues?: AgentFeatureValues;
  readonly profileId?: string;
  readonly modelPreset?: CreateAgentModelPreset;
}

export interface CreateWorkspacePayload {
  readonly serverId: string;
  readonly projectId: string;
  readonly title?: string;
  readonly baseBranch?: string;
  readonly branchName?: string;
  readonly isolation: WorkspaceIsolationMode;
  readonly initialPrompt?: string;
  /** Check out this pull or merge request instead of cutting a new branch. */
  readonly changeRequest?: {
    readonly forge: string;
    readonly number: number;
    readonly projectPath?: string;
    readonly headRefName?: string;
  };
  /** The members of a super workspace, as project ids of the UI. */
  readonly superProjectIds?: readonly string[];
}

/** A git branch returned by `checkout.branch.suggestions.request`. */
export interface BranchSuggestion {
  readonly name: string;
  readonly committerDate?: number;
  readonly ahead?: number;
  readonly behind?: number;
}

/** What the live status of a directory says about new workspaces cut from it. */
export interface CheckoutProbe {
  /** It can host a worktree, or (outside Git) an isolated copy. */
  readonly worktree: boolean;
  /** Outside Git: the worktree levels make a copy of the directory. */
  readonly copies: boolean;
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

/** The draft settings a provider's feature list depends on (`provider.features.list`). */
export interface ProviderFeatureDraft {
  readonly providerId: string;
  readonly modelId?: string;
  readonly modeId?: AgentModeId;
  readonly thinkingOptionId?: string;
  readonly featureValues?: AgentFeatureValues;
  readonly cwd?: string;
}

export interface ImportSessionRequest {
  readonly providerId: string;
  readonly providerHandleId: string;
  readonly sessionId?: string;
  readonly cwd?: string;
  /** Target workspace; the Host places the agent by `cwd` when absent. */
  readonly workspaceId?: string;
}

/**
 * Daemon RPC / transport abstraction consumed by UI shards.
 * Shields UI layers from TCP / Unix socket / Named Pipe / SSH / Relay transport details.
 *
 * Host scoping: every method acts on the currently selected Host. Ids are unique only within a
 * Host, so a view that knows its Host (`PanelRenderContext.serverId`, `Agent.serverId`) calls
 * `client.forServer(serverId)` and uses the returned port, which routes every call to that Host.
 */
export interface DaemonClientPort {
  /** The same port bound to one Host. `forServer(id).forServer(other)` rebinds to `other`. */
  forServer(serverId: string): DaemonClientPort;

  // Agent lifecycle & messaging
  createAgent(workspaceId: string, opts?: CreateAgentOptions): Promise<Agent>;
  forkAgent(agentId: string, opts?: { turnId?: string; newWorkspace?: boolean }): Promise<Agent>;
  renameAgent(agentId: string, title: string): Promise<void>;
  archiveAgent(agentId: string): Promise<void>;
  reloadAgent(agentId: string): Promise<void>;
  sendPrompt(agentId: string, payload: SendPromptPayload): Promise<void>;
  cancelAgent(agentId: string, opts?: { keepQueue?: boolean }): Promise<void>;
  rewindAgent(agentId: string, turnId: string, scope: RewindScope): Promise<void>;
  loadOlderStream(agentId: string): Promise<void>;
  /** Lists the daemon's complete user-prompt index for an agent's timeline. */
  listAgentTimelinePrompts?(agentId: string): Promise<AgentTimelinePromptIndex>;
  /** Fetches the projected window around a prompt sequence and returns the target row id. */
  jumpToTimelinePrompt?(
    agentId: string,
    target: { readonly epoch: string; readonly seq: number },
  ): Promise<string | null>;
  /** Exports the persisted timeline (not only the loaded window) as one document. */
  exportTimeline(
    agentId: string,
    options: {
      format: TimelineExportFormat;
      scope: TimelineExportScope;
      downloadId?: string;
      onProgress?: (progress: TimelineExportProgress) => void;
    },
  ): Promise<TimelineExportResult>;
  /** Cancels an in-flight timeline export download and releases its server artifact token. */
  cancelTimelineExport?(agentId: string, token?: string, downloadId?: string): Promise<void>;
  /** Lists agent history (including archived sessions) with optional search and pagination. */
  listAgentHistory?(opts?: {
    serverId?: string;
    search?: string;
    cursor?: string;
    limit?: number;
  }): Promise<AgentHistoryPage>;

  // Queue operations
  editQueuedMessage(agentId: string, queuedId: string, text: string): Promise<void>;
  steerQueuedMessage(agentId: string, queuedId: string): Promise<void>;
  removeQueuedMessage(agentId: string, queuedId: string): Promise<void>;

  // Permissions, modes, models, features & /btw
  respondPermission(agentId: string, requestId: string, response: Record<string, unknown>): Promise<void>;
  /**
   * Read-only: asks the Host whether a permission request is still pending. Never re-submits;
   * used by "Check status" after an answer's outcome became uncertain.
   */
  checkPermissionStatus(agentId: string, requestId: string): Promise<PermissionStatusCheck>;
  setAgentMode(agentId: string, modeId: string): Promise<void>;
  setAgentModel(agentId: string, providerId: string, modelId: string, thinkingOptionId?: string): Promise<void>;
  setAgentSpeed(agentId: string, speedOptionId: string): Promise<void>;
  setAgentFeature(agentId: string, featureId: string, value: unknown): Promise<void>;
  /** Applies a coordinated model/thinking/feature config update in a single request (`agent.config.apply.request`). */
  applyAgentConfig?(
    agentId: string,
    config: {
      readonly modelId?: string;
      readonly thinkingOptionId?: string | null;
      readonly featureValues?: AgentFeatureValues;
    },
  ): Promise<void>;
  /** Reads the Host's authoritative preset list and selection identity for an existing agent. */
  getAgentModelPresetContext?(agentId: string): Promise<AgentModelPresetContext>;
  /** Selects a model preset by identity on an existing agent (`agent.model_preset.select.request`). */
  selectAgentModelPreset?(agentId: string, preset: ModelPresetSelection): Promise<void>;
  /** Lists presets for a provider in a working directory (`provider.presets.list.request`). */
  listProviderPresets?(
    serverId: string,
    providerId: string,
    cwd?: string,
  ): Promise<ProviderPresetListResult>;
  /** Saves a provider preset (`provider.presets.save.request`), e.g. "Save as preset…". */
  saveProviderPreset?(
    serverId: string,
    providerId: string,
    preset: ProviderPresetSaveInput,
    opts?: { readonly cwd?: string; readonly original?: string },
  ): Promise<void>;
  /** Features a draft would get with these settings (before an agent exists). */
  listProviderFeatures(draft: ProviderFeatureDraft): Promise<readonly AgentFeature[]>;
  startBtw(agentId: string, prompt: string): Promise<string>;
  cancelBtw(agentId: string, btwId: string): Promise<void>;

  // Subagents
  guideSubagent(parentAgentId: string, subagentId: string, text: string): Promise<void>;
  stopSubagent(parentAgentId: string, subagentId: string): Promise<void>;
  detachSubagent(parentAgentId: string, subagentId: string): Promise<void>;
  archiveSubagent(parentAgentId: string, subagentId: string): Promise<void>;

  // Projects, Workspaces, Sessions & Git
  /** Registers a directory on the Host as a project. */
  addProject(rootPath: string, opts?: { name?: string }): Promise<ProjectDescriptor>;
  createWorkspace(payload: CreateWorkspacePayload): Promise<{ workspaceId: string }>;
  probeCheckout(serverId: string, path: string): Promise<CheckoutProbe>;
  /** Removes the project from the Host; files stay. */
  removeProject(serverId: string, projectId: string): Promise<void>;
  editSuperMember(workspaceId: string, edit: "add" | "remove", projectId: string): Promise<void>;
  inspectWorkspaceRecovery(workspaceId: string): Promise<{ status: WorkspaceRecoveryStatus; reason?: string }>;
  /** Native provider sessions (Claude Code, Codex, ...) on the Host that can be imported. */
  listImportableSessions(opts?: {
    cwd?: string;
    providerIds?: readonly string[];
    query?: string;
    limit?: number;
  }): Promise<ImportableSessionList>;
  importSession(request: ImportSessionRequest): Promise<Agent>;
  getDiff(
    workspaceId: string,
    mode: DiffMode,
    opts?: { ignoreWhitespace?: boolean; baseRef?: string; staged?: boolean },
  ): Promise<DiffResult>;
  /**
   * Reports that a workspace's changes moved, until the returned function is called. Every diff view
   * of a workspace shares one subscription, and `onChange` of one of them is called per change.
   */
  watchDiff?(workspaceId: string, onChange: () => void): () => void;
  getTurnDiff(workspaceId: string, turnId: string, path?: string, agentId?: string): Promise<DiffResult>;
  getCommitDiff(workspaceId: string, sha: string): Promise<DiffResult>;
  discardChanges(workspaceId: string, paths: readonly string[]): Promise<void>;
  runGitAction(workspaceId: string, action: GitActionKind, params?: Record<string, unknown>): Promise<void>;
  searchForge(workspaceId: string, query: string, opts?: ForgeSearchOptions): Promise<readonly ForgeSearchItem[]>;
  /** Searches forge items (e.g. open PRs) by checkout directory before a workspace exists. */
  searchForgeByCwd?(
    serverId: string,
    cwd: string,
    query: string,
    opts?: ForgeSearchOptions,
  ): Promise<readonly ForgeSearchItem[]>;
  /** Suggests local/remote git branches for a checkout directory. */
  suggestBranches?(
    serverId: string,
    cwd: string,
    query?: string,
    limit?: number,
  ): Promise<readonly BranchSuggestion[]>;
  /** Suggests directories on a Host (outside any workspace, e.g. Add Project). */
  suggestHostDirectories?(serverId: string, query: string, limit?: number): Promise<readonly string[]>;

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
  terminals(workspaceId: string): WorkspaceTerminals;
  runWorkspaceScript(workspaceId: string, scriptId: string, action: "start" | "stop" | "restart"): Promise<void>;

  // Usage, Providers & Schedules
  refreshProvider?(serverId: string, providerId: string): Promise<void>;
  refreshUsage(serverId: string, providerId?: string): Promise<void>;
  saveSchedule(entry: ScheduleEntry): Promise<ScheduleEntry>;
  deleteSchedule(serverId: string, scheduleId: string): Promise<void>;
  runScheduleNow(serverId: string, scheduleId: string): Promise<void>;
  pauseSchedule?(serverId: string, scheduleId: string): Promise<ScheduleEntry | null>;
  resumeSchedule?(serverId: string, scheduleId: string): Promise<ScheduleEntry | null>;
  inspectSchedule?(serverId: string, scheduleId: string): Promise<ScheduleEntry | null>;
  getScheduleLogs?(serverId: string, scheduleId: string): Promise<readonly ScheduleRun[]>;
}
