import type {
  Agent,
  AgentModeOption,
  AppSettings,
  BtwSession,
  ComposerAttachment,
  HostProfile,
  HostRuntimeSnapshot,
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

export interface AgentStreamState {
  readonly tail: readonly StreamItem[];
  readonly head: readonly StreamItem[];
  readonly hasOlder: boolean;
  readonly loadingOlder?: boolean;
}

/**
 * Single reactive data port consumed by all UI shards (A–F).
 * Every getter reads NSH `signal` / `computed` values directly.
 * Wave 0 provides a reactive in-memory mock; Wave 2 binds Shard F's live Daemon runtime.
 */
export interface AitStorePort {
  // Hosts
  readonly hosts: () => readonly HostProfile[];
  readonly hostSnapshot: (serverId: string) => HostRuntimeSnapshot | undefined;
  readonly activeServerId: () => string | null;
  selectHost(serverId: string): void;
  upsertHost(host: HostProfile, snapshot?: HostRuntimeSnapshot): void;
  removeHost(serverId: string): void;

  // Projects, Labels & Workspaces
  readonly projects: (serverId?: string) => readonly ProjectDescriptor[];
  readonly labels: () => readonly WorkspaceLabel[];
  readonly workspaces: () => readonly WorkspaceDescriptor[];
  readonly activeWorkspaceId: () => string | null;
  readonly activeWorkspace: () => WorkspaceDescriptor | undefined;
  readonly sidebarPrefs: () => SidebarDisplayPrefs;
  selectWorkspace(serverId: string, workspaceId: string): void;
  updateSidebarPrefs(patch: Partial<SidebarDisplayPrefs>): void;
  toggleWorkspacePin(workspaceId: string): void;
  markWorkspaceRead(workspaceId: string, unread: boolean): void;
  renameWorkspace(workspaceId: string, title: string): void;
  archiveWorkspace(workspaceId: string): void;
  restoreWorkspace(workspaceId: string): void;

  // Providers & Modes
  readonly providers: (serverId: string) => readonly ProviderDescriptor[];
  readonly agentModes: () => readonly AgentModeOption[];

  // Agents, Stream & Approvals
  readonly agentsForWorkspace: (workspaceId: string) => readonly Agent[];
  readonly agentById: (agentId: string) => Agent | undefined;
  readonly streamForAgent: (agentId: string) => AgentStreamState;
  readonly pendingPermissions: (agentId: string) => readonly PermissionRequest[];
  readonly btwSessions: (agentId: string) => readonly BtwSession[];
  readonly slashCommands: (agentId: string) => readonly SlashCommandItem[];

  // Composer Queue, Attachments & Voice
  readonly queuedMessages: (agentId: string) => readonly QueuedMessageItem[];
  readonly composerAttachments: (agentOrDraftId: string) => readonly ComposerAttachment[];
  addComposerAttachment(agentOrDraftId: string, attachment: ComposerAttachment): void;
  removeComposerAttachment(agentOrDraftId: string, attachmentId: string): void;
  clearComposerAttachments(agentOrDraftId: string): void;
  readonly dictationState: () => VoiceDictationState;
  readonly realtimeVoiceState: () => RealtimeVoiceState;

  // Panels, Sheet Stack & Navigation
  readonly openPanels: (workspaceId: string) => readonly OpenWorkspacePanel[];
  readonly activePanelId: (workspaceId: string) => string | null;
  readonly sheetStack: () => readonly SheetStackEntry[];
  openWorkspaceTarget(target: WorkspaceTabTarget, zone?: PanelHostZone): void;
  closeWorkspacePanel(workspaceId: string, panelId: string): void;
  selectWorkspacePanel(workspaceId: string, panelId: string): void;
  pushCompactSheet(entry: Omit<SheetStackEntry, "id">): void;
  popCompactSheet(): void;
  openSettings(section?: string, serverId?: string): void;

  // Review Comments, Scripts & Terminal Profiles
  readonly reviewCommentDrafts: (workspaceId: string) => readonly ReviewCommentDraft[];
  addReviewCommentDraft(workspaceId: string, draft: ReviewCommentDraft): void;
  removeReviewCommentDraft(workspaceId: string, draftId: string): void;
  clearReviewCommentDrafts(workspaceId: string): void;
  readonly workspaceScripts: (workspaceId: string) => readonly WorkspaceScriptDescriptor[];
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
