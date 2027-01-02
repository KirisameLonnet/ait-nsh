import type {
  Agent,
  AgentModeOption,
  AgentProfile,
  AppSettings,
  BtwSession,
  ComposerAttachment,
  DraftAgentConfig,
  HostProfile,
  HostRuntimeSnapshot,
  ModelPreset,
  PermissionRequest,
  ProjectDescriptor,
  ProviderDescriptor,
  QueuedMessageItem,
  RealtimeVoiceState,
  ReviewCommentDraft,
  ScheduleEntry,
  SidebarDisplayPrefs,
  SlashCommandItem,
  StreamItem,
  TerminalProfile,
  UsageReport,
  VoiceDictationState,
  WorkspaceDescriptor,
  WorkspaceLabel,
  WorkspaceScriptDescriptor,
} from "./models";
import type { OpenWorkspacePanel, PanelHostZone, SheetStackEntry, WorkspaceTabTarget } from "./panels";

/** Where the settings page of a wide window stands; the workspace behind it is untouched. */
export interface SettingsRoute {
  readonly section?: string;
  readonly serverId?: string;
}

export interface AgentStreamState {
  readonly tail: readonly StreamItem[];
  readonly head: readonly StreamItem[];
  readonly hasOlder: boolean;
  readonly loadingOlder?: boolean;
  /** The newest rows are not loaded (after a jump to an old message). */
  readonly hasNewer?: boolean;
  /** Authoritative timeline epoch reported by the daemon, when known. */
  readonly epoch?: string | null;
  /** Absent in mocks: ready. Tells "not loaded yet" and "failed" from an empty conversation. */
  readonly phase?: "loading" | "ready" | "catchingUp" | "failed";
  readonly error?: string;
  /** Turns that still run, also those a message of the user steered since. */
  readonly runningTurnIds?: readonly string[];
}

/** How far data that is loaded from a Host is; an empty list is `ready`. */
export interface LoadState {
  readonly status: "loading" | "ready" | "offline" | "error";
  readonly error?: string;
}

/**
 * Single reactive data port consumed by all UI shards (A–F).
 * Every getter reads NSH `signal` / `computed` values directly.
 *
 * Host scoping: workspace, agent, project and label ids are unique only within one Host. Every
 * id-keyed member takes an optional trailing `serverId`; when it is omitted the implementation
 * resolves the id on the currently selected Host first (`activeServerId()`), which keeps
 * single-host callers working. Views that know their Host (`PanelRenderContext.serverId`,
 * `WorkspaceDescriptor.serverId`, `Agent.serverId`) must pass it.
 */
/**
 * The `workspaceId` of pages that belong to no workspace: where app pages (`isAppTarget`) open
 * while none is selected. It holds one page at a time.
 */
export const APP_SCOPE = "";

export interface AitStorePort {
  // Hosts
  readonly hosts: () => readonly HostProfile[];
  /** `hosts()` with the shared Hosts the user hid; absent where nothing is hidden. */
  readonly allHosts?: () => readonly HostProfile[];
  readonly hostSnapshot: (serverId: string) => HostRuntimeSnapshot | undefined;
  readonly activeServerId: () => string | null;
  upsertHost(host: HostProfile, snapshot?: HostRuntimeSnapshot): void;
  removeHost(serverId: string): void;
  /** Connects to a new Host and resolves its `serverId`, which `upsertHost` cannot report. */
  addHost(host: HostProfile): Promise<string>;
  /** False until the saved Hosts were read, so "no Host" is not shown too early. */
  readonly hostsReady?: () => boolean;
  /** Why the last action nobody awaits failed. */
  readonly actionError?: () => string | null;
  /** The state of a list loaded on first read; `scopeId` is a `serverId`, a workspace or an agent id. */
  readonly resourceState?: (name: string, scopeId: string) => LoadState | undefined;
  /** Re-fetches a cached host resource (`schedules`, `usage`, `scripts`, etc.). */
  readonly reloadResource?: (name: string, scopeId: string) => Promise<void> | void;
  /** Requests an immediate refresh of host resource statistics. */
  readonly retryHostStats?: (serverId: string) => void;
  /** Requests an immediate reconnect attempt for an offline Host. */
  readonly retryHostConnection?: (serverId: string) => void;

  // Projects
  readonly projects: (serverId?: string) => readonly ProjectDescriptor[];
  /** Adds or replaces a project (after `DaemonClientPort.addProject`). */
  upsertProject(project: ProjectDescriptor): void;
  /** Forgets a project (after `DaemonClientPort.removeProject`). */
  dropProject(serverId: string, projectId: string): void;

  // Labels (host catalog; `serverId` defaults to the selected Host)
  readonly labels: (serverId?: string) => readonly WorkspaceLabel[];
  /** Creates a label in the catalog and returns it with its assigned id. */
  createLabel(label: Omit<WorkspaceLabel, "id">, serverId?: string): WorkspaceLabel;
  /** Renames and/or recolours a label in one operation. */
  updateLabel(labelId: string, patch: Partial<Omit<WorkspaceLabel, "id">>, serverId?: string): void;
  /** Deletes a label and removes it from every workspace. */
  deleteLabel(labelId: string, serverId?: string): void;
  setWorkspaceLabel(workspaceId: string, labelId: string, assigned: boolean, serverId?: string): void;

  // Workspaces
  readonly workspaces: () => readonly WorkspaceDescriptor[];
  readonly workspaceById: (workspaceId: string, serverId?: string) => WorkspaceDescriptor | undefined;
  readonly activeWorkspaceId: () => string | null;
  readonly activeWorkspace: () => WorkspaceDescriptor | undefined;
  readonly sidebarPrefs: () => SidebarDisplayPrefs;
  selectWorkspace(serverId: string, workspaceId: string): void;
  updateSidebarPrefs(patch: Partial<SidebarDisplayPrefs>): void;
  toggleWorkspacePin(workspaceId: string, serverId?: string): void;
  markWorkspaceRead(workspaceId: string, unread: boolean, serverId?: string): void;
  renameWorkspace(workspaceId: string, title: string, serverId?: string): void;
  archiveWorkspace(workspaceId: string, serverId?: string): void;
  restoreWorkspace(workspaceId: string, serverId?: string): void;

  // Providers, Modes, Profiles & Presets
  readonly providers: (serverId: string) => readonly ProviderDescriptor[];
  readonly agentModes: (agentId?: string) => readonly AgentModeOption[];
  readonly agentProfiles: (serverId?: string) => readonly AgentProfile[];
  upsertAgentProfile(profile: AgentProfile, serverId?: string): void;
  removeAgentProfile(profileId: string, serverId?: string): void;
  /** All presets of a Host, or one provider's when `providerId` is given. */
  readonly modelPresets: (serverId?: string, providerId?: string) => readonly ModelPreset[];
  upsertModelPreset(preset: ModelPreset, serverId?: string): void;
  removeModelPreset(presetId: string, serverId?: string): void;

  // Agents, Stream & Approvals
  readonly agentsForWorkspace: (workspaceId: string, serverId?: string) => readonly Agent[];
  readonly agentById: (agentId: string, serverId?: string) => Agent | undefined;
  /** Adds or replaces an agent (after `createAgent`, `forkAgent` or `importSession`). */
  upsertAgent(agent: Agent): void;
  readonly streamForAgent: (agentId: string, serverId?: string) => AgentStreamState;
  readonly pendingPermissions: (agentId: string, serverId?: string) => readonly PermissionRequest[];
  readonly btwSessions: (agentId: string, serverId?: string) => readonly BtwSession[];
  readonly slashCommands: (agentId: string, serverId?: string) => readonly SlashCommandItem[];

  // Draft tabs (before their agent exists)
  readonly draftConfig: (draftId: string) => DraftAgentConfig;
  updateDraftConfig(draftId: string, patch: Partial<DraftAgentConfig>): void;
  clearDraftConfig(draftId: string): void;

  // Composer Queue, Attachments & Voice
  readonly queuedMessages: (agentId: string, serverId?: string) => readonly QueuedMessageItem[];
  readonly composerAttachments: (
    agentOrDraftId: string,
    serverId?: string,
  ) => readonly ComposerAttachment[];
  addComposerAttachment(agentOrDraftId: string, attachment: ComposerAttachment, serverId?: string): void;
  removeComposerAttachment(agentOrDraftId: string, attachmentId: string, serverId?: string): void;
  clearComposerAttachments(agentOrDraftId: string, serverId?: string): void;
  /** Moves a draft tab's attachments onto the agent its first send created. */
  moveComposerAttachments(fromId: string, toId: string, serverId?: string): void;
  readonly dictationState: () => VoiceDictationState;
  readonly realtimeVoiceState: () => RealtimeVoiceState;

  // Panels, Sheet Stack & Navigation
  readonly openPanels: (workspaceId: string, serverId?: string) => readonly OpenWorkspacePanel[];
  readonly activePanelId: (workspaceId: string, serverId?: string) => string | null;
  readonly sheetStack: () => readonly SheetStackEntry[];
  /** `at` opens it in another workspace than the selected one; `background` leaves the tab in front. */
  openWorkspaceTarget(
    target: WorkspaceTabTarget,
    zone?: PanelHostZone,
    at?: { serverId: string; workspaceId: string; background?: boolean },
  ): void;
  /** Turns a tab into another target where it stands, keeping it selected if it was. */
  replaceWorkspacePanel(workspaceId: string, panelId: string, target: WorkspaceTabTarget, serverId?: string): void;
  closeWorkspacePanel(workspaceId: string, panelId: string, serverId?: string): void;
  selectWorkspacePanel(workspaceId: string, panelId: string, serverId?: string): void;
  pushCompactSheet(entry: Omit<SheetStackEntry, "id">): void;
  popCompactSheet(): void;
  /** On a wide window settings is a page of its own (`settingsRoute`); on a phone, a tab. */
  openSettings(section?: string, serverId?: string): void;
  /** The open settings page, or null while the workspace shows. */
  readonly settingsRoute: () => SettingsRoute | null;
  closeSettings(): void;

  // Review Comments, Scripts & Terminal Profiles
  readonly reviewCommentDrafts: (workspaceId: string, serverId?: string) => readonly ReviewCommentDraft[];
  addReviewCommentDraft(workspaceId: string, draft: ReviewCommentDraft, serverId?: string): void;
  updateReviewCommentDraft(workspaceId: string, draftId: string, body: string, serverId?: string): void;
  removeReviewCommentDraft(workspaceId: string, draftId: string, serverId?: string): void;
  clearReviewCommentDrafts(workspaceId: string, serverId?: string): void;
  readonly workspaceScripts: (
    workspaceId: string,
    serverId?: string,
  ) => readonly WorkspaceScriptDescriptor[];
  readonly terminalProfiles: (serverId: string) => readonly TerminalProfile[];

  // Usage, Schedules & App Settings
  readonly usageReports: (serverId: string) => readonly UsageReport[];
  toggleUsageWindowPin(serverId: string, providerId: string, windowId: string): void;
  readonly schedules: (serverId?: string) => readonly ScheduleEntry[];
  upsertSchedule(entry: ScheduleEntry): void;
  removeSchedule(scheduleId: string): void;
  readonly settings: () => AppSettings;
  updateSettings(patch: Partial<AppSettings>): void;
}
