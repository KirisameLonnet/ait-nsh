// What the host settings pages need from a Host: one member per protocol method, named as the
// protocol names its fields. A write is sent once: a lost connection never sends it again.

import { context } from "nsh";

export interface TerminalProfileRecord {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly icon?: string;
}

export interface MetadataProviderChoice {
  readonly provider: string;
  readonly model?: string;
}

/** The parts of `daemon.config.get.request`'s `config` the pages read. */
export interface DaemonConfig {
  readonly mcp?: { readonly injectIntoAgents?: boolean; readonly acceptPeers?: boolean };
  readonly browserTools?: { readonly enabled?: boolean };
  readonly metadataGeneration?: { readonly providers?: readonly MetadataProviderChoice[] };
  readonly autoArchiveAfterMerge?: boolean;
  /** Absent on a Host that always runs `git worktree`. */
  readonly gitWorktreeSubcommand?: string;
  /** Absent on a Host without the setting. */
  readonly backgroundAgentNotifications?: boolean;
  /** Absent on a Host without the setting. */
  readonly promptSuggestions?: boolean;
  readonly appendSystemPrompt?: string;
  readonly terminalProfiles?: readonly TerminalProfileRecord[];
}

export interface DaemonConfigPatch {
  readonly mcp?: { readonly injectIntoAgents?: boolean; readonly acceptPeers?: boolean };
  readonly browserTools?: { readonly enabled: boolean };
  readonly metadataGeneration?: { readonly providers: readonly MetadataProviderChoice[] };
  readonly autoArchiveAfterMerge?: boolean;
  readonly gitWorktreeSubcommand?: string;
  readonly backgroundAgentNotifications?: boolean;
  readonly promptSuggestions?: boolean;
  readonly appendSystemPrompt?: string;
  readonly terminalProfiles?: readonly TerminalProfileRecord[];
}

export type AccessSubject =
  | "everyone"
  | { readonly group: string }
  | { readonly user: string }
  | { readonly device: string }
  | { readonly kind: "web" | "mobile" | "desktop" };

export interface AccessRule {
  readonly subject: AccessSubject;
  readonly operation: "read" | "write" | "terminal" | "files" | "download" | "approve";
  readonly shareId: string | null;
  readonly when: "always" | "night" | "weekend";
  readonly allow: boolean;
}

export interface RecentDenial {
  readonly at: string;
  readonly method: string;
  readonly userId: string;
  readonly shareId: string;
  readonly displayName?: string | null;
  readonly deviceName?: string | null;
}

export interface AccessRules {
  readonly rules: readonly AccessRule[];
  readonly recentDenials: readonly RecentDenial[];
}

export interface ShareSetting {
  readonly settingId: string;
  readonly shareId?: string | null;
  readonly resourceKind: "workspace" | "project" | "node" | "agent";
  readonly groupId?: string | null;
  /** A preset's name, or an object for custom permissions. */
  readonly permission: string | object;
  readonly displayName?: string | null;
  readonly projectName?: string | null;
  readonly state: "pending" | "accepted" | "rejected" | "revoked";
}

export interface SeenDevice {
  readonly userId: string;
  readonly deviceId: string;
  readonly deviceName?: string | null;
  readonly displayName?: string | null;
}

export interface HostShares {
  readonly shares: readonly ShareSetting[];
  readonly groups: readonly { readonly groupId: string; readonly name: string }[];
  readonly recentDevices: readonly SeenDevice[];
}

export interface StorageEntry {
  readonly workspaceId: string;
  readonly path: string;
  /** The directory the Host deletes once nothing uses it; `null` when archiving keeps the files. */
  readonly reclaimPath: string | null;
  readonly status: "pending" | "measured" | "missing" | "failed";
  readonly bytes?: number | null;
  readonly truncated?: boolean;
  readonly sharedPool?: string;
}

export interface StoragePool {
  readonly pool: string;
  readonly physicalBytes: number;
  readonly logicalBytes: number;
  readonly storedBytes: number;
  readonly reusableBytes: number;
  readonly activeWorkspaces: number;
  readonly needsCompact: boolean;
}

export interface WorkspaceStorage {
  readonly state: "idle" | "scanning" | "complete";
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly entries: readonly StorageEntry[];
  readonly sharedPools?: readonly StoragePool[];
}

export interface CompactOutcome {
  readonly pool: string;
  readonly freedBytes: number;
  readonly physicalBytesBefore: number;
  readonly physicalBytesAfter: number;
  readonly busyWorkspaces: number;
}

export interface DoctorOutcome {
  readonly pool: string;
  readonly ok: boolean;
  readonly message?: string | null;
}

/** A workspace as the storage page needs it to say what archiving it deletes. */
export interface StorageWorkspace {
  readonly id: string;
  readonly name: string;
  readonly directory: string;
  readonly kind: "local_checkout" | "worktree" | "directory";
  readonly archiving: boolean;
  /** Its checkout has changes that are not committed. */
  readonly dirty: boolean;
  /** Projects of a super workspace. */
  readonly members?: readonly string[];
  /** The directory an isolated copy was made from. */
  readonly sourceDirectory?: string;
}

export interface HostSettingsHost {
  readonly online: boolean;
  /** False for a guest who was given only a project or a workspace of the Host. */
  readonly wholeHost: boolean;
}

export interface HostSettingsPort {
  host(serverId: string): HostSettingsHost;
  /** Whether the connected Host implements `method`. */
  supports(serverId: string, method: string): boolean;

  config(serverId: string): Promise<DaemonConfig>;
  patchConfig(serverId: string, patch: DaemonConfigPatch): Promise<DaemonConfig>;
  /** Calls `listener` when the Host says its configuration changed. */
  onConfigChanged(serverId: string, listener: () => void): () => void;

  accessRules(serverId: string): Promise<AccessRules>;
  setAccessRules(serverId: string, rules: readonly AccessRule[]): Promise<AccessRules>;
  shares(serverId: string): Promise<HostShares>;

  storage(serverId: string): Promise<WorkspaceStorage>;
  scanStorage(serverId: string): Promise<WorkspaceStorage>;
  compactStorage(serverId: string): Promise<{ outcomes: readonly CompactOutcome[]; sharedPools?: readonly StoragePool[] }>;
  doctorStorage(serverId: string): Promise<{ outcomes: readonly DoctorOutcome[] }>;
  workspaces(serverId: string): readonly StorageWorkspace[];
  archiveWorkspace(serverId: string, workspaceId: string): Promise<void>;

  restartDaemon(serverId: string): Promise<void>;
}

export const HostSettingsPortContext = context<HostSettingsPort | undefined>(undefined);
