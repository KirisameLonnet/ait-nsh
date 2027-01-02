import type { QuestionItemSpec } from "@/ui/questionnaire";
import type { UiDensity } from "./appearance";

export * from "./appearance";

// ============================================================================
// 1. Hosts & Connections
// ============================================================================

export type HostConnectionKind =
  | "directTcp"
  | "directSocket"
  | "directPipe"
  | "remoteSsh"
  | "accountRelay"
  | "shared";

export type HostConnectionStatus = "idle" | "connecting" | "online" | "offline" | "error";

export type HostShareScope = "node" | "project" | "workspace" | "agent";

export interface HostEndpoint {
  readonly id: string;
  readonly kind: HostConnectionKind;
  readonly label: string;
  readonly uri?: string;
  readonly host?: string;
  readonly port?: number;
  readonly tls?: boolean;
  readonly latencyMs?: number;
  readonly active?: boolean;
  /** The daemon password typed for a new Host; only `addHost` reads it, no port reports it back. */
  readonly token?: string;
}

export interface HostShareGrant {
  readonly shareId: string;
  readonly center: string;
  readonly scope: HostShareScope;
  readonly readonly: boolean;
  readonly grantedBy?: string;
}

/** The grant a shared Host is reached through, as `ait-client-core` reports it. */
export interface SharedGrant {
  readonly resourceKind: "node" | "project" | "workspace" | "agent";
  /** The Host's own id of the resource; `""` for a node. */
  readonly resourceKey: string;
  readonly displayName: string;
  /** Role preset or `custom`, from the live handshake; absent without one. */
  readonly role?: string;
  readonly canSendMessage: boolean;
  /** The methods a guest may call; none without a live handshake. */
  readonly allows: readonly string[];
}

export interface HostProfile {
  readonly share?: SharedGrant;
  readonly id: string;
  readonly name: string;
  readonly isLocal: boolean;
  readonly preferredKind: HostConnectionKind;
  readonly endpoints: readonly HostEndpoint[];
  /** Real permission reported by `ait-client-core` for a shared Host (`"view"` | `"edit"`). */
  readonly sharePermission?: "view" | "edit";
  readonly shareGrants?: readonly HostShareGrant[];
  readonly daemonVersion?: string;
  readonly platformOs?: string;
}

export interface HostDiskMetrics {
  readonly mount: string;
  readonly totalBytes: number;
  readonly availableBytes: number;
}

export interface HostMetricsSample {
  readonly at: number;
  readonly cpuPercent: number | null;
  readonly memoryUsedBytes: number;
  readonly memoryTotalBytes: number;
  readonly memoryPressurePercent?: number | null;
  readonly rxBytesPerSec: number | null;
  readonly txBytesPerSec: number | null;
}

export interface HostSystemMetrics {
  readonly cpuPercent: number;
  readonly cpuPercentRaw?: number | null;
  readonly memoryUsedBytes: number;
  readonly memoryTotalBytes: number;
  readonly memoryPressurePercent?: number;
  readonly diskUsedBytes?: number;
  readonly diskTotalBytes?: number;
  readonly diskAvailableBytes?: number;
  readonly disks?: readonly HostDiskMetrics[];
  readonly netRxBytesPerSec?: number;
  readonly netTxBytesPerSec?: number;
  readonly platform?: string;
  readonly cpuCount?: number;
  readonly uptimeSeconds?: number;
  readonly sampledAt?: number;
  readonly history?: readonly HostMetricsSample[];
}

export interface HostFeatureFlags {
  readonly workspaceNotepad: boolean;
  readonly hostQueue: boolean;
  readonly browserAutomation: boolean;
  readonly realtimeVoice: boolean;
  readonly dictation: boolean;
  readonly schedules: boolean;
  readonly terminalProfiles: boolean;
  readonly scripts: boolean;
  /** Which new workspaces the Host can create beyond a local checkout and a worktree. */
  readonly workspaceSandbox?: boolean;
  readonly workspaceReadOnly?: boolean;
  readonly workspaceSuper?: boolean;
  readonly workspaceSuperMembers?: boolean;
  readonly projectRemove?: boolean;
  readonly hostStats?: boolean;
  readonly agentTimelineExport?: boolean;
  readonly agentTimelinePromptIndex?: boolean;
  readonly providerPresets?: boolean;
  readonly agentModelPresetSelection?: boolean;
  readonly agentConfigApply?: boolean;
}

export interface HostRuntimeSnapshot {
  readonly serverId: string;
  readonly status: HostConnectionStatus;
  readonly activeEndpointId?: string;
  readonly latencyMs?: number;
  readonly errorMessage?: string;
  readonly lastConnectedAt?: number;
  readonly metrics?: HostSystemMetrics;
  readonly features: HostFeatureFlags;
}

// ============================================================================
// 2. Projects, Labels & Workspaces
// ============================================================================

export type WorkspaceIsolationMode =
  | "local"
  | "worktree"
  | "sandboxed-worktree"
  | "super-workspace"
  | "readonly";

/** Strict priority order: needs_input > failed > attention > running > done */
export type WorkspaceStatus = "needs_input" | "failed" | "attention" | "running" | "done";

export interface WorkspaceLabel {
  readonly id: string;
  readonly name: string;
  readonly colorToken: "primary" | "info" | "success" | "warning" | "destructive" | "chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5";
}

export interface WorkspacePrBadge {
  readonly number: number;
  readonly title: string;
  readonly state: "open" | "draft" | "merged" | "closed";
  readonly url: string;
  readonly checksStatus?: "passing" | "pending" | "failing" | "none";
  readonly checksSummary?: string;
}

export interface WorkspaceDiffStats {
  readonly additions: number;
  readonly deletions: number;
  readonly filesChanged: number;
  readonly isDirty: boolean;
  readonly aheadOfOrigin: number;
  readonly behindOrigin: number;
}

export type WorkspaceRecoveryStatus = "unarchive" | "restore" | "needsHostUpgrade" | "unavailable";

export interface ProjectDescriptor {
  readonly id: string;
  readonly serverId: string;
  readonly name: string;
  readonly rootPath: string;
  readonly pinned?: boolean;
  readonly defaultBranch?: string;
  /** The Host's record of it is a Git repository. */
  readonly git?: boolean;
  /** The Host's synthetic project that only groups super workspaces. */
  readonly superGroup?: boolean;
  /** What the project is a copy of (its upstream repository): the same on every Host that has one. */
  readonly projectKey?: string;
  /** Its name was given by the user, not read from the folder or repository. */
  readonly customNamed?: boolean;
  /** Effective icon revision reported by the Host (custom or automatic), used as cache key. */
  readonly iconRevision?: string;
  /** Custom icon revision when the user uploaded one. */
  readonly customIconRevision?: string | null;
}

/** One project of a super workspace, with its own worktree in the workspace directory. */
export interface SuperWorkspaceMember {
  readonly projectId: string;
  readonly name: string;
  readonly branch: string;
}

export interface WorkspaceDescriptor {
  readonly id: string;
  readonly serverId: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly title: string;
  readonly branch?: string;
  readonly baseBranch?: string;
  readonly path: string;
  readonly isolation: WorkspaceIsolationMode;
  readonly status: WorkspaceStatus;
  readonly unread: boolean;
  readonly pinned: boolean;
  readonly archived?: boolean;
  readonly viewerOnly?: boolean;
  readonly updatedAt: number;
  readonly diffStats?: WorkspaceDiffStats;
  readonly pr?: WorkspacePrBadge;
  readonly runningServicesSummary?: string;
  readonly labelIds: readonly string[];
  /** Set for a super workspace. */
  readonly members?: readonly SuperWorkspaceMember[];
  /** Set for an isolated copy of a non-Git directory. */
  readonly isolatedSourceDirectory?: string;
}

export type SidebarGroupMode = "project" | "status";
export type SidebarTitleSource = "title" | "branch";

export interface SidebarDisplayPrefs {
  readonly groupMode: SidebarGroupMode;
  readonly titleSource: SidebarTitleSource;
  readonly showBranch: boolean;
  readonly showProject: boolean;
  readonly showHost: boolean;
  readonly showPr: boolean;
  readonly showChecks: boolean;
  readonly showServices: boolean;
  readonly showLabels: boolean;
  readonly hostFilterId: string | "all";
  readonly projectFilterId: string | "all";
  readonly labelFilterIds: readonly string[];
  readonly includeUnlabelled: boolean;
  /** What a row shows at its end; absent means the diff. */
  readonly trailing?: "diff" | "timestamp" | "none";
}

// ============================================================================
// 3. Providers, Models, Agents & Subagents
// ============================================================================

export type ProviderStatus = "available" | "error" | "not_installed" | "disabled";

export interface ThinkingOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

/** A response-speed tier a model offers (upstream "fast mode"). `normal` is the default tier. */
export interface ProviderSpeedOption {
  readonly id: "normal" | "fast" | (string & {});
  readonly label: string;
  readonly description?: string;
}

export interface ProviderModelConnection {
  readonly id: string;
  readonly name: string;
  readonly remoteModelId: string;
}

export interface ProviderModelOption {
  readonly id: string;
  readonly providerId: string;
  readonly label: string;
  readonly description?: string;
  readonly aliases?: readonly string[];
  readonly isDefault?: boolean;
  readonly isSelectable?: boolean;
  readonly defaultThinkingOptionId?: string;
  readonly connection?: ProviderModelConnection;
  readonly contextWindow?: number;
  readonly supportsVision?: boolean;
  readonly supportsSpeedToggle?: boolean;
  readonly thinkingOptions?: readonly ThinkingOption[];
  /** Speed tiers; absent or a single entry means the model has no speed choice. */
  readonly speedOptions?: readonly ProviderSpeedOption[];
  readonly defaultSpeedOptionId?: string;
  readonly curated?: boolean;
}

/** One choice of a `select` provider feature (upstream `AgentSelectOption`). */
export interface AgentSelectOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly isDefault?: boolean;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/** A provider-defined on/off switch (upstream `AgentFeatureToggle`). */
export interface AgentFeatureToggle {
  readonly type: "toggle";
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly tooltip?: string;
  readonly icon?: string;
  readonly value: boolean;
}

/** A provider-defined single choice (upstream `AgentFeatureSelect`). */
export interface AgentFeatureSelect {
  readonly type: "select";
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly tooltip?: string;
  readonly icon?: string;
  readonly value: string | null;
  readonly options: readonly AgentSelectOption[];
}

export type AgentFeature = AgentFeatureToggle | AgentFeatureSelect;

/** Feature id to value (`boolean` for toggles, option id or `null` for selects). */
export type AgentFeatureValues = Readonly<Record<string, unknown>>;

/**
 * A named launch bundle stored host-wide (upstream `AgentProfileSchema`): provider plus the
 * agent-config values a client would otherwise set one control at a time. No system prompt.
 */
export interface AgentProfile {
  readonly id: string;
  readonly name: string;
  /** Key into the client's icon registry; unknown keys draw the default glyph. */
  readonly icon?: string;
  /** Identity colour token name; unknown values draw unthemed. */
  readonly color?: WorkspaceLabel["colorToken"] | (string & {});
  readonly description?: string;
  readonly providerId: string;
  readonly modelId?: string;
  readonly modeId?: AgentModeId;
  readonly thinkingOptionId?: string;
  readonly speedOptionId?: string;
  readonly featureValues?: AgentFeatureValues;
  /** Free text, surfaced to orchestrating agents. */
  readonly notes?: string;
}

export type ModelPresetSource = "ait" | "global" | "project";

/** Canonical selection identity of a model preset on the Host (ADR-301). */
export interface ModelPresetSelection {
  readonly name: string;
  readonly source: ModelPresetSource;
}

/** A provider model preset (upstream `ProviderPresetEntrySchema`). */
export interface ModelPreset {
  readonly id: string;
  readonly name: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly thinkingOptionId?: string;
  readonly speedOptionId?: string;
  readonly featureValues?: AgentFeatureValues;
  readonly source?: ModelPresetSource;
  /** `false` for presets owned by a read-only native store. */
  readonly editable?: boolean;
}

/** Host-authoritative preset context for an existing agent (`agent.model_preset.context.response`). */
export interface AgentModelPresetContext {
  readonly agentId: string;
  readonly provider: string;
  readonly presets: readonly ModelPreset[];
  readonly selectedModelPreset: ModelPresetSelection | null;
  readonly selectedAvailable: boolean;
  readonly error: string | null;
}

/** Result of `provider.presets.list.request` for a provider and working directory. */
export interface ProviderPresetListResult {
  readonly presets: readonly ModelPreset[];
  readonly error: string | null;
}

/** Preset payload written via `provider.presets.save.request`. */
export interface ProviderPresetSaveInput {
  readonly name: string;
  readonly model: string;
  readonly thinkingOptionId?: string;
  readonly featureValues?: AgentFeatureValues;
}

/** Preset reference attached to `agent.create.request` with baseline values for restoring on exit. */
export interface CreateAgentModelPreset {
  readonly name: string;
  readonly source: ModelPresetSource;
  readonly baseFeatureValues: AgentFeatureValues;
  readonly baseThinkingOptionId?: string | null;
}

/** Draft-local preset selection identity and baseline captured before applying the preset. */
export interface DraftModelPresetSelection {
  readonly providerId: string;
  readonly cwd: string;
  readonly name: string;
  readonly source: ModelPresetSource;
  readonly baseFeatureValues: AgentFeatureValues;
  readonly baseModelId?: string;
  readonly baseThinkingOptionId?: string | null;
}

export interface ProviderDescriptor {
  readonly id: string;
  readonly name: string;
  readonly status: ProviderStatus;
  readonly enabled: boolean;
  readonly source?: "builtin" | "custom";
  readonly authState: "authenticated" | "unauthenticated" | "expired" | "unknown";
  readonly errorMessage?: string;
  /** The Host is still probing it: its models are not known yet. */
  readonly loading?: boolean;
  readonly models: readonly ProviderModelOption[];
  /** Permission choices for a new agent on this Host. Some providers have no modes. */
  readonly modes?: readonly AgentModeOption[];
  readonly defaultModeId?: AgentModeId;
  /** Model ids checked by the user in Settings → Providers; empty/absent shows all models. */
  readonly shownModels?: readonly string[];
  /** Draft-time features for the default model; live agents report theirs on `Agent.features`. */
  readonly features?: readonly AgentFeature[];
  /** The adapter predicts follow-up prompts after turns. */
  readonly supportsPromptSuggestions?: boolean;
  /** Host config switch; `false` hides suggestions even when supported. */
  readonly promptSuggestionsEnabled?: boolean;
  /** The provider can list and import its native sessions. */
  readonly supportsSessionImport?: boolean;
}

export type AgentStatus = "idle" | "running" | "waiting_permission" | "error" | "archived";

export type AgentModeId = "review" | "read-only" | "plan" | "acceptEdits" | "yolo" | (string & {});

export interface AgentModeOption {
  readonly id: AgentModeId;
  readonly label: string;
  readonly description?: string;
}

export type SubagentKind = "ait" | "provider_native";

export interface SubagentSummary {
  readonly id: string;
  readonly parentAgentId: string;
  readonly kind: SubagentKind;
  readonly title: string;
  readonly role?: string;
  readonly status: AgentStatus;
  readonly remoteHostId?: string;
  readonly children?: readonly SubagentSummary[];
  readonly updatedAt: number;
}

export interface AgentContextUsage {
  readonly usedTokens: number;
  readonly maxTokens: number;
  readonly percent: number;
  /** What the session has cost so far, when the host reports it. */
  readonly costUsd?: number;
}

export interface AgentOrchestrationModelFact {
  readonly id: string;
  readonly label?: string;
}

export interface AgentOrchestrationConfiguration {
  readonly planner?: AgentOrchestrationModelFact;
  readonly executor?: AgentOrchestrationModelFact;
}

export interface Agent {
  readonly id: string;
  readonly serverId: string;
  readonly workspaceId: string;
  readonly parentAgentId?: string;
  readonly title: string;
  readonly status: AgentStatus;
  readonly providerId: string;
  readonly modelId: string;
  readonly cwd?: string;
  /** Monotonic host configuration revision; increments when model/preset config changes. */
  readonly modelPresetRevision?: number;
  /** Whether the agent currently has a host-selected model preset (even for guests without context). */
  readonly hasSelectedModelPreset?: boolean;
  /** The provider takes a model only when it creates the session, which has happened. */
  readonly modelLocked?: boolean;
  /** Readonly planner/executor pairing reported by the host; absent means never guess. */
  readonly orchestrationConfig?: AgentOrchestrationConfiguration;
  readonly thinkingOptionId?: string;
  readonly modeId: AgentModeId;
  readonly fastMode?: boolean;
  readonly speedOptionId?: string;
  /** Live provider features with their current values. */
  readonly features?: readonly AgentFeature[];
  readonly featureValues?: AgentFeatureValues;
  /** The profile the agent was launched from or last had applied. */
  readonly profileId?: string;
  /** Single-line follow-up the provider predicts after the last turn; accepted with Tab. */
  readonly promptSuggestion?: string;
  readonly unread: boolean;
  readonly contextUsage?: AgentContextUsage;
  readonly subagents: readonly SubagentSummary[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly resumeCommand?: string;
  readonly quotaFailure?: QuotaFailureInfo;
}

/** Provider quota exhaustion metadata from `agent.runtimeInfo.extra.quotaFailure`. */
export interface QuotaFailureInfo {
  readonly id: string;
  readonly resetsAt?: string;
  readonly window?: string;
}

// ============================================================================
// 4. Stream Items (All 9 kinds) & ToolCallDetail (All 10 kinds)
// ============================================================================

export type ToolCallStatus = "pending" | "running" | "done" | "error";

export type ToolCallDetail =
  | {
      readonly kind: "shell";
      readonly command: string;
      readonly description?: string;
      readonly cwd?: string;
      readonly exitCode?: number;
      readonly output?: string;
    }
  | {
      readonly kind: "edit";
      readonly path: string;
      readonly oldText?: string;
      readonly newText?: string;
      readonly patch?: string;
      readonly additions?: number;
      readonly deletions?: number;
    }
  | {
      readonly kind: "write";
      readonly path: string;
      readonly content: string;
      readonly language?: string;
    }
  | {
      readonly kind: "read";
      readonly path: string;
      readonly content: string;
      readonly lineStart?: number;
      readonly lineEnd?: number;
      readonly language?: string;
    }
  | {
      readonly kind: "search";
      readonly mode: "grep" | "glob" | "web";
      readonly query: string;
      readonly matches: readonly {
        readonly path?: string;
        readonly url?: string;
        readonly line?: number;
        readonly title?: string;
        readonly snippet?: string;
      }[];
    }
  | {
      readonly kind: "fetch";
      readonly url: string;
      readonly statusCode?: number;
      readonly contentType?: string;
      readonly excerpt?: string;
    }
  | {
      readonly kind: "sub_agent";
      readonly subagentId?: string;
      readonly subAgentType?: string;
      readonly title: string;
      readonly activities: readonly {
        readonly tool: string;
        readonly summary: string;
        readonly status?: ToolCallStatus;
      }[];
    }
  | {
      readonly kind: "worktree_setup";
      readonly step: string;
      readonly branch?: string;
      readonly output?: string;
    }
  | {
      readonly kind: "plain_text";
      readonly label?: string;
      readonly icon?: string;
      readonly text: string;
    }
  | {
      readonly kind: "unknown";
      readonly rawName: string;
      readonly fields: Record<string, unknown>;
      readonly images?: readonly string[];
    };

export interface TurnChangesSummary {
  readonly turnId: string;
  /** Timeline row id of the recorded `turn-changes` snapshot, when present. */
  readonly anchorId?: string;
  readonly files: readonly DiffFileSummary[];
  readonly totalAdditions: number;
  readonly totalDeletions: number;
  readonly checkpointAvailable?: boolean;
}

export type RewindScope = "conversation" | "files" | "both";

export interface VoiceTranscriptEntry {
  readonly role: "user" | "assistant" | "unknown";
  readonly text: string;
}

export type MessageAuthor =
  | { readonly kind: "owner" }
  | { readonly kind: "agent"; readonly shortId: string }
  | {
      readonly kind: "guest";
      readonly userId: string;
      readonly shareId: string;
      readonly ownerId?: string;
      readonly displayName?: string;
      readonly groupId?: string;
      readonly groupName?: string;
      readonly deviceId?: string;
      readonly deviceName?: string;
    };

export interface AgentTimelinePrompt {
  readonly seq: number;
  readonly timestamp: string;
  readonly preview: string;
}

export interface AgentTimelinePromptIndex {
  readonly epoch: string;
  readonly prompts: readonly AgentTimelinePrompt[];
}

export interface StreamItemBase {
  readonly id: string;
  readonly turnId: string;
  readonly createdAt: number;
  /** The daemon's timeline sequence number when persisted. */
  readonly seq?: number;
}

export type StreamItem =
  | (StreamItemBase & {
      readonly kind: "user_message";
      readonly clientMessageId?: string;
      readonly optimistic?: boolean;
      readonly text: string;
      readonly attachments?: readonly ComposerAttachment[];
      readonly imageSources?: readonly string[];
      readonly voiceTranscript?: readonly VoiceTranscriptEntry[];
      readonly author?: MessageAuthor;
      readonly transcript?: string;
      readonly sourceLabel?: string;
      readonly originKind?: string;
      readonly rewindScopes?: readonly RewindScope[];
    })
  | (StreamItemBase & {
      readonly kind: "assistant_message";
      readonly markdown: string;
      readonly streaming: boolean;
      readonly elapsedMs?: number;
      readonly completedAt?: number;
      readonly outcome?: "completed" | "failed" | "canceled";
      readonly changes?: TurnChangesSummary;
    })
  | (StreamItemBase & {
      readonly kind: "thought";
      readonly text: string;
      readonly streaming: boolean;
      readonly elapsedMs?: number;
    })
  | (StreamItemBase & {
      readonly kind: "tool_call";
      readonly source: "agent" | "orchestrator";
      readonly toolName: string;
      readonly summary?: string;
      readonly status: ToolCallStatus;
      readonly durationMs?: number;
      readonly pendingPlanPermissionId?: string;
      readonly detail: ToolCallDetail;
    })
  | (StreamItemBase & {
      readonly kind: "todo_list";
      readonly items: readonly {
        readonly id: string;
        readonly text: string;
        readonly status: "pending" | "in_progress" | "completed";
      }[];
    })
  | (StreamItemBase & {
      readonly kind: "notification";
      readonly level: "info" | "warning" | "error" | "success";
      readonly title: string;
      readonly body?: string;
      readonly handoffGroupId?: string;
      readonly quotaFailureId?: string;
    })
  | (StreamItemBase & {
      readonly kind: "compaction";
      readonly status: "loading" | "completed" | "failed";
      readonly trigger?: "auto" | "manual";
      readonly tokensBefore?: number;
      readonly tokensAfter?: number;
      readonly summary?: string;
    })
  | (StreamItemBase & {
      readonly kind: "turn_changes";
      readonly changes: TurnChangesSummary;
    })
  | (StreamItemBase & {
      readonly kind: "voice";
      readonly direction: "user" | "assistant";
      readonly durationMs: number;
      readonly transcript?: string;
      readonly status: "recording" | "transcribing" | "playing" | "done" | "error";
    });

// ============================================================================
// 5. Permissions, Questionnaire, Plan & /btw
// ============================================================================

export type PermissionRequestKind = "tool" | "commandExecution" | "plan" | "question";

/** How far the answer to a request is, as the core reports it (`AnswerPhase`). */
export type PermissionResolutionState = "open" | "submitting" | "slow" | "uncertain" | "rejected";

export interface PermissionActionOption {
  readonly id: string;
  readonly label: string;
  readonly emphasis: "primary" | "outline" | "ghost" | "destructive";
  readonly payload: Record<string, unknown>;
}

export interface PermissionRequest {
  readonly id: string;
  readonly agentId: string;
  readonly kind: PermissionRequestKind;
  readonly title: string;
  readonly reason?: string;
  readonly createdAt: number;
  readonly cwd?: string;
  readonly bypassSafetyCheck?: boolean;
  readonly toolDetail?: ToolCallDetail;
  readonly planMarkdown?: string;
  readonly planStatus?: "pending" | "approved" | "rejected" | "canceled";
  readonly questions?: readonly QuestionItemSpec[];
  readonly options: readonly PermissionActionOption[];
  readonly phase: PermissionResolutionState;
  /** Why the Host refused the answer, or why its outcome is unknown. */
  readonly error?: string;
}

export interface BtwSession {
  readonly id: string;
  readonly agentId: string;
  readonly prompt: string;
  readonly markdown: string;
  readonly streaming: boolean;
  readonly error?: string;
}

// ============================================================================
// 6. Composer, Queue, Attachments & Voice
// ============================================================================

export type ComposerSendBehavior = "queue" | "steer" | "interrupt";

export type ComposerAttachment =
  | {
      readonly id: string;
      readonly kind: "image";
      readonly name: string;
      readonly uri: string;
      readonly mimeType?: string;
      readonly byteSize?: number;
    }
  | {
      readonly id: string;
      readonly kind: "file";
      readonly path: string;
      readonly name: string;
      readonly byteSize?: number;
      readonly lineStart?: number;
      readonly lineEnd?: number;
    }
  | {
      readonly id: string;
      readonly kind: "forge_item";
      readonly item: ForgeSearchItem;
    }
  | {
      readonly id: string;
      readonly kind: "quote";
      readonly sourceLabel: string;
      readonly text: string;
    }
  | {
      readonly id: string;
      readonly kind: "review";
      readonly comments: readonly ReviewCommentDraft[];
    }
  | {
      readonly id: string;
      readonly kind: "browser_element";
      readonly annotation: BrowserElementAnnotation;
    };

export interface QueuedMessageItem {
  readonly id: string;
  readonly agentId: string;
  readonly text: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly source: "host" | "client";
  readonly createdAt: number;
  readonly retryError?: string;
}

export interface SlashCommandItem {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly argumentHint?: string;
  readonly source: "builtin" | "host" | "provider";
}

export interface VoiceDictationState {
  readonly active: boolean;
  readonly elapsedMs: number;
  readonly level: number;
  readonly transcript: string;
  readonly error?: string;
}

export interface RealtimeVoiceState {
  readonly active: boolean;
  readonly muted: boolean;
  readonly speaking: "idle" | "user" | "assistant";
  readonly level: number;
  readonly error?: string;
}

// ============================================================================
// 7. Diff, Review Comments, Files, Terminal, Scripts & Browser
// ============================================================================

export type DiffMode = "uncommitted" | "base" | "all";

export interface DiffFileSummary {
  readonly path: string;
  readonly status: "added" | "modified" | "deleted" | "renamed" | "untracked";
  readonly additions: number;
  readonly deletions: number;
  readonly oldPath?: string;
  readonly binary?: boolean;
}

/** What a diff compares: worktree, index, branch base, one commit, or one agent turn. */
export type ReviewCompareMode = "working" | "staged" | "branch" | "commit" | "turn";

/**
 * The comparison a review comment was written against. A comment only mounts on a diff with an
 * equal context (`reviewCompareKey`), so switching comparison never moves it to a wrong line.
 */
export interface ReviewCompareContext {
  readonly mode: ReviewCompareMode;
  /** Base ref for `branch`, the commit sha for `commit`, the turn id for `turn`. */
  readonly baseRef?: string;
  readonly headRef?: string;
  readonly ignoreWhitespace: boolean;
  /** Owning agent for `turn` comparisons. */
  readonly agentId?: string;
}

export interface ReviewCommentDraft {
  readonly id: string;
  readonly serverId?: string;
  readonly path: string;
  readonly line: number;
  readonly side: "old" | "new";
  readonly body: string;
  readonly contextLines: readonly string[];
  readonly compare: ReviewCompareContext;
  readonly createdAt: number;
}

/** Stable identity of a comparison; drafts mount only where this key matches. */
export function reviewCompareKey(compare: ReviewCompareContext): string {
  return [
    compare.mode,
    compare.baseRef ?? "",
    compare.headRef ?? "",
    compare.ignoreWhitespace ? "ws-ignored" : "ws",
    compare.agentId ?? "",
  ].join("|");
}

export interface FileNodeEntry {
  readonly path: string;
  readonly name: string;
  readonly isDir: boolean;
  readonly size?: number;
  readonly modifiedAt?: number;
}

export type FileConflictState = "none" | "external_modified" | "deleted" | "save_error";

export interface TerminalProfile {
  readonly id: string;
  readonly name: string;
  readonly shell?: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Record<string, string>;
}

export interface WorkspaceScriptDescriptor {
  readonly id: string;
  readonly name: string;
  readonly kind: "script" | "service";
  readonly command: string;
  readonly status: "idle" | "running" | "healthy" | "error" | "stopped";
  readonly exitCode?: number;
  readonly url?: string;
  readonly terminalId?: string;
}

export interface BrowserViewportPreset {
  readonly id: string;
  readonly label: string;
  readonly category: "responsive" | "phone" | "tablet" | "desktop";
  readonly width?: number;
  readonly height?: number;
}

// ============================================================================
// 7b. Forge search, external session import, timeline export
// ============================================================================

/** An issue or change request found by `forge.search` (GitHub, GitLab). */
export interface ForgeSearchItem {
  readonly kind: "issue" | "change_request";
  readonly forge?: "github" | "gitlab" | (string & {});
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: string;
  readonly body?: string | null;
  readonly labels: readonly string[];
  readonly projectPath?: string;
  readonly baseRefName?: string | null;
  readonly headRefName?: string | null;
  readonly updatedAt?: string;
  readonly author?: string;
  readonly additions?: number;
  readonly deletions?: number;
  readonly changedFiles?: number;
  readonly isDraft?: boolean;
}

export interface ForgeSearchOptions {
  readonly kinds?: readonly ("issue" | "change_request")[];
  /** Open items only when absent; `all` also reaches merged and closed ones. */
  readonly state?: "open" | "all";
  readonly limit?: number;
}

/** A native provider session (Claude Code, Codex, ...) that can be imported as an agent. */
export interface ImportableSession {
  readonly providerId: string;
  readonly providerLabel?: string;
  readonly providerHandleId: string;
  readonly sessionId?: string;
  readonly cwd: string;
  readonly title: string;
  readonly lastPrompt?: string;
  readonly updatedAt: number;
  readonly messageCount?: number;
}

export interface ImportableSessionList {
  readonly entries: readonly ImportableSession[];
  readonly filteredAlreadyImportedCount?: number;
  readonly providerErrors?: readonly { readonly providerId: string; readonly message: string }[];
}

export type TimelineExportFormat = "markdown" | "html";
export type TimelineExportScope = "conversation" | "timeline";

export interface TimelineExportResult {
  readonly format: TimelineExportFormat;
  readonly scope: TimelineExportScope;
  readonly fileName: string;
  readonly mimeType: string;
  readonly content: string;
  readonly path?: string;
  readonly size?: number;
  readonly token?: string;
  readonly expiresAt?: string;
  readonly entries: number;
}

export interface TimelineExportProgress {
  readonly bytesWritten: number;
  readonly totalBytes: number;
}

export interface AgentHistoryEntry {
  readonly id: string;
  readonly serverId: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly status: AgentStatus;
  readonly providerId: string;
  readonly modelId: string;
  readonly cwd: string;
  readonly projectName?: string;
  readonly workspaceName?: string;
  readonly branch?: string;
  readonly pendingPermissionCount?: number;
  readonly archivedAt?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AgentHistoryPage {
  readonly entries: readonly AgentHistoryEntry[];
  readonly hasMore: boolean;
  readonly nextCursor?: string;
  readonly searchTruncated?: boolean;
}

/** Read-only reconciliation of a submitted permission answer. */
export type PermissionStatusCheck = "pending" | "resolved" | "missing";

/**
 * Launch settings of a draft tab before its agent exists: chosen in the new-tab page or the
 * composer menus, applied by `createAgent` when the first message is sent.
 */
export interface DraftAgentConfig {
  readonly providerId?: string;
  readonly modelId?: string;
  readonly modeId?: AgentModeId;
  readonly thinkingOptionId?: string;
  readonly speedOptionId?: string;
  readonly featureValues?: AgentFeatureValues;
  readonly profileId?: string;
  readonly presetId?: string;
  readonly modelPreset?: DraftModelPresetSelection;
}

export interface BrowserElementAnnotation {
  readonly selector: string;
  readonly tagName: string;
  readonly textExcerpt?: string;
  readonly note?: string;
  readonly screenshotUri?: string;
  readonly boundingBox?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

// ============================================================================
// 8. Schedules, Usage & Settings (Explicitly NO Vim settings!)
// ============================================================================

export type ScheduleStatus = "upcoming" | "paused" | "completed";

export type ScheduleTemplateId =
  | "nightly-test-heal"
  | "pr-gatekeeper"
  | "domain-radar"
  | "weekly-work-draft"
  | "docs-freshness";

export type ScheduleCadence =
  | { readonly kind: "once"; readonly at: string }
  | { readonly kind: "every"; readonly intervalMinutes: number }
  | { readonly kind: "cron"; readonly expression: string; readonly timezone: string };

export type ScheduleRunStatus = "running" | "succeeded" | "failed";

export interface ScheduleRun {
  readonly id: string;
  readonly scheduledFor: number;
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly status: ScheduleRunStatus;
  readonly agentId?: string;
  readonly workspaceId?: string;
  readonly output?: string;
  readonly error?: string;
}

export interface ScheduleEntry {
  readonly id: string;
  readonly serverId: string;
  readonly workspaceId?: string;
  readonly projectId?: string;
  readonly name: string;
  readonly prompt: string;
  readonly status: ScheduleStatus;
  readonly cadence: ScheduleCadence;
  readonly targetType?: "agent" | "new-agent";
  readonly targetAgentId?: string;
  readonly archiveOnFinish?: boolean;
  readonly thinkingOptionId?: string;
  readonly modeId?: string;
  readonly startAt?: string;
  readonly expiresAt?: string;
  readonly maxRuns?: number | null;
  readonly runs?: readonly ScheduleRun[];
  readonly nextRunAt?: number;
  readonly lastRunAt?: number;
  readonly createdAt?: number;
  readonly updatedAt?: number;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly templateId?: ScheduleTemplateId;
  readonly quotaFailureId?: string;
}

export type UsageTone = "default" | "ok" | "warning" | "danger";

export type UsageReportStatus = "available" | "unavailable" | "error";

export type UsageProblem =
  | {
      readonly kind: "expired";
      readonly expiresAt: string;
      readonly refreshedBy?: string;
    }
  | {
      readonly kind: "rejected";
      readonly status: number;
      readonly refreshedBy?: string;
    }
  | {
      readonly kind: "no_quota";
      readonly detail: string;
    };

export interface UsageDetail {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly tone?: UsageTone;
}

export interface UsageWindow {
  readonly id: string;
  readonly label: string;
  readonly shortLabel?: string;
  readonly summary?: boolean;
  readonly used: number;
  readonly limit: number;
  /** True when neither `usedPct` nor `remainingPct` was reported; never render as 0%. */
  readonly unknown?: boolean;
  readonly unit: "tokens" | "requests" | "percent" | "credits";
  readonly resetsAt?: number;
  readonly runsOutAt?: number;
  readonly shortfallPct?: number;
  readonly tone?: UsageTone;
  readonly pinned: boolean;
}

export interface UsageBalance {
  readonly id?: string;
  readonly label?: string;
  readonly currency: string;
  readonly used?: number;
  readonly remaining: number;
  readonly total?: number;
  readonly resetsAt?: number;
  readonly tone?: UsageTone;
}

export interface UsageHistoryPoint {
  readonly date: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd?: number;
}

export interface UsageReport {
  readonly serverId: string;
  readonly providerId: string;
  readonly providerName: string;
  readonly status?: UsageReportStatus;
  readonly problem?: UsageProblem;
  readonly error?: string;
  readonly stale?: boolean;
  readonly sourceLabel?: string;
  readonly accountLabel?: string;
  readonly planBadge?: string;
  readonly fetchedAt?: number;
  readonly updatedAt: number;
  readonly windows: readonly UsageWindow[];
  readonly balance?: UsageBalance;
  readonly balances?: readonly UsageBalance[];
  readonly details?: readonly UsageDetail[];
  readonly history: readonly UsageHistoryPoint[];
}

export const WORK_DETAIL_LEVELS = ["compact", "standard", "detailed", "verbose"] as const;

export type WorkDetailLevel = (typeof WORK_DETAIL_LEVELS)[number];

/** Alias preserved for existing settings storage (`AppSettings.toolDetailDensity`). */
export type ToolDetailDensity = WorkDetailLevel;

export const DEFAULT_WORK_DETAIL_LEVEL: WorkDetailLevel = "standard";

export const WORK_DETAIL_LABELS: Readonly<Record<WorkDetailLevel, string>> = {
  compact: "Compact",
  standard: "Standard",
  detailed: "Detailed",
  verbose: "Verbose",
};

export const WORK_DETAIL_DESCRIPTIONS: Readonly<Record<WorkDetailLevel, string>> = {
  compact: "Category summary only, collapsed",
  standard: "Summary with live step and reasoning preview",
  detailed: "Flat while running, collapsed when done",
  verbose: "Always expanded with full reasoning",
};

/** Verbose treats "Always expand reasoning" as enabled without duplicating the switch. */
export function effectiveAutoExpandReasoning(
  level: WorkDetailLevel,
  autoExpandReasoning: boolean,
): boolean {
  return level === "verbose" || autoExpandReasoning;
}

/**
 * Normalizes a persisted or incoming work detail setting:
 * - `"compact" | "standard" | "detailed" | "verbose"` pass through unchanged
 * - legacy `"overview"` migrates to `"standard"`
 * - any other value falls back to `"standard"`
 */
export function normalizeWorkDetailLevel(value: unknown): WorkDetailLevel {
  if (
    value === "compact" ||
    value === "standard" ||
    value === "detailed" ||
    value === "verbose"
  ) {
    return value;
  }
  if (value === "overview") return "standard";
  return DEFAULT_WORK_DETAIL_LEVEL;
}

export type StatusBarUsageMode = "auto" | "percent" | "meter" | "both";

export type PanelDestination = "main" | "side" | "explorer";

export type LayoutDestinationSource =
  | "explorerFiles"
  | "diffs"
  | "chatFiles"
  | "diffFiles"
  | "subagents"
  | "pullRequests";

export type ServiceUrlMode = "in-app" | "system";

export type BrowserSearchEngine = "Bing" | "Google" | "Baidu" | "Custom";

export interface NotificationPrefs {
  readonly enabled: boolean;
  readonly needsInput: boolean;
  readonly completed: boolean;
  readonly failed: boolean;
  readonly scheduleDone: boolean;
  readonly sound: boolean;
}

export type SyntaxHighlightThemeId =
  | "github"
  | "catppuccin"
  | "dracula"
  | "tokyo-night"
  | "one"
  | "nord"
  | "gruvbox"
  | "solarized";

export interface SidebarNavPreference {
  readonly key: string;
  readonly visible: boolean;
}

export interface AppSettings {
  readonly defaultSendBehavior: ComposerSendBehavior;
  readonly language: string;
  readonly serviceUrlMode?: ServiceUrlMode;
  readonly browserIncognito?: boolean;
  readonly browserSearchEngine?: BrowserSearchEngine;
  readonly browserCustomSearchUrl?: string;
  readonly browserShowAgentCursor?: boolean;
  readonly panelDestinations?: Readonly<Partial<Record<LayoutDestinationSource, PanelDestination>>>;
  readonly notifications?: Partial<NotificationPrefs>;
  readonly toolDetailDensity: ToolDetailDensity;
  readonly autoExpandReasoning: boolean;
  readonly chatOutlineEnabled?: boolean;
  readonly syntaxTheme?: SyntaxHighlightThemeId;
  readonly uiFontFamily?: string;
  readonly monoFontFamily?: string;
  readonly sidebarNavItems?: readonly SidebarNavPreference[];
  readonly uiFontSize: number;
  readonly bodyFontSize: number;
  readonly codeFontSize: number;
  readonly uiDensity?: UiDensity;
  readonly readingMaxWidth: number;
  readonly terminalScrollback: number;
  readonly experimentalFeatures: boolean;
  readonly updateChannel: "stable" | "beta";
  readonly focusMode: boolean;
  readonly statusBarUsageMode?: StatusBarUsageMode;
  readonly usageSidebarHostId?: string | null;
}
