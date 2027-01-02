// Core views of the tree as UI models.

import type { AgentView, HostView, ProjectView, WorkspaceView } from "ait-client-core";

import type {
  Agent,
  AgentFeature,
  AgentOrchestrationConfiguration,
  AgentOrchestrationModelFact,
  AgentStatus,
  HostEndpoint,
  HostFeatureFlags,
  HostMetricsSample,
  HostProfile,
  SharedGrant,
  HostRuntimeSnapshot,
  HostSystemMetrics,
  ProjectDescriptor,
  QuotaFailureInfo,
  SubagentSummary,
  WorkspaceDescriptor,
  WorkspacePrBadge,
} from "../../contracts/models";
import { key } from "../keys";
import { list, num, obj, str, time } from "../wire";

export function toHostProfile(view: HostView): HostProfile {
  const endpoints: HostEndpoint[] = view.connections.map((one) => ({
    id: one.connectionId,
    kind: one.transport,
    label: one.display,
    latencyMs: one.latencyMs ?? undefined,
    active: one.active,
  }));
  const active = endpoints.find((one) => one.active) ?? endpoints[0];
  return {
    id: view.serverId,
    name: view.label,
    isLocal: view.isLocal,
    // No connection at all: an account host that is offline.
    preferredKind: view.sharePermission
      ? "shared"
      : (active?.kind ?? (view.connections.length === 0 ? "accountRelay" : "directTcp")),
    sharePermission: view.sharePermission ?? undefined,
    share: view.share
      ? {
          resourceKind: view.share.resourceKind as SharedGrant["resourceKind"],
          resourceKey: view.share.resourceKey,
          displayName: view.share.displayName,
          role: view.share.role ?? undefined,
          canSendMessage: view.share.canSendMessage,
          allows: view.share.allows,
        }
      : undefined,
    endpoints,
    daemonVersion: view.version ?? undefined,
  };
}

/** Feature flags of the contract, from the names the Host reports. */
export function toFeatureFlags(features: readonly string[]): HostFeatureFlags {
  const has = (...names: string[]) => names.some((name) => features.includes(name));
  return {
    workspaceNotepad: has("workspaceNotepad"),
    hostQueue: has("agentInputQueue"),
    browserAutomation: has("browserAutomation", "browserHost", "browser_host"),
    realtimeVoice: has("agentRealtimeVoice", "realtimeVoice"),
    dictation: has("dictation"),
    schedules: has("schedules", "scheduleWorkspace", "workspaceSchedules"),
    terminalProfiles: has("terminalProfiles"),
    scripts: has("workspaceScripts", "workspaceScriptControl"),
    workspaceSandbox: has("workspaceSandbox"),
    workspaceReadOnly: has("workspaceReadOnly"),
    workspaceSuper: has("workspaceSuper"),
    workspaceSuperMembers: has("workspaceSuperMembers"),
    projectRemove: has("projectRemove"),
    hostStats: has("hostStats"),
    agentTimelineExport: has("agentTimelineExport"),
    agentTimelinePromptIndex: has("agentTimelinePromptIndex"),
    providerPresets: has("providerPresets"),
    agentModelPresetSelection: has("agentModelPresetSelection"),
    agentConfigApply: has("agentConfigApply"),
  };
}

export function toHostSnapshot(view: HostView, metrics?: HostSystemMetrics): HostRuntimeSnapshot {
  const active = view.connections.find((one) => one.active);
  return {
    serverId: view.serverId,
    status: view.status,
    activeEndpointId: active?.connectionId,
    latencyMs: active?.latencyMs ?? undefined,
    errorMessage: view.error?.message,
    metrics,
    features: toFeatureFlags(view.features),
  };
}

/** `daemon.host_stats.request`'s result. */
export function toMetrics(result: unknown): HostSystemMetrics | undefined {
  const root = obj(result);
  const now = obj(root.current);
  if (now.memoryTotalBytes === undefined) return undefined;
  const disks = list(root.disks)
    .map(obj)
    .map((disk) => ({
      mount: str(disk.mount) ?? "/",
      totalBytes: num(disk.totalBytes) ?? 0,
      availableBytes: num(disk.availableBytes) ?? Math.max(0, (num(disk.totalBytes) ?? 0) - (num(disk.usedBytes) ?? 0)),
    }));
  const systemDisk = disks.find((disk) => disk.mount === "/") ?? disks[0];
  const diskTotalBytes = systemDisk?.totalBytes;
  const diskAvailableBytes = systemDisk?.availableBytes;
  const diskUsedBytes =
    diskTotalBytes !== undefined && diskAvailableBytes !== undefined
      ? Math.max(0, diskTotalBytes - diskAvailableBytes)
      : undefined;
  const rawHistory = list(root.history)
    .map(obj)
    .flatMap((entry): HostMetricsSample[] => {
      const at = num(entry.at);
      const memoryTotalBytes = num(entry.memoryTotalBytes);
      if (at === undefined || memoryTotalBytes === undefined) return [];
      return [
        {
          at,
          cpuPercent: num(entry.cpuPercent) ?? null,
          memoryUsedBytes: num(entry.memoryUsedBytes) ?? 0,
          memoryTotalBytes,
          memoryPressurePercent: num(entry.memoryPressurePercent) ?? null,
          rxBytesPerSec: num(entry.rxBytesPerSecond) ?? null,
          txBytesPerSec: num(entry.txBytesPerSecond) ?? null,
        },
      ];
    });
  return {
    cpuPercent: num(now.cpuPercent) ?? 0,
    cpuPercentRaw: num(now.cpuPercent) ?? null,
    memoryUsedBytes: num(now.memoryUsedBytes) ?? 0,
    memoryTotalBytes: num(now.memoryTotalBytes) ?? 0,
    memoryPressurePercent: num(now.memoryPressurePercent),
    diskUsedBytes,
    diskTotalBytes,
    diskAvailableBytes,
    disks,
    netRxBytesPerSec: num(now.rxBytesPerSecond),
    netTxBytesPerSec: num(now.txBytesPerSecond),
    platform: str(root.platform),
    cpuCount: num(root.cpuCount),
    uptimeSeconds: num(root.uptimeSeconds),
    sampledAt: num(now.at),
    ...(rawHistory.length > 0 ? { history: rawHistory } : {}),
  };
}

/** `SUPER_WORKSPACE_PROJECT_KEY` of the protocol. */
const SUPER_PROJECT_KEY = "ait-super-workspace";

export function toProject(view: ProjectView): ProjectDescriptor {
  const wire = obj(view.wire);
  const superGroup = view.projectId === SUPER_PROJECT_KEY || wire.projectKey === SUPER_PROJECT_KEY;
  return {
    id: view.key,
    serverId: view.serverId,
    name: view.name,
    rootPath: view.rootPath,
    git: wire.projectKind === "git",
    superGroup,
    projectKey: superGroup ? SUPER_PROJECT_KEY : str(wire.projectKey),
    customNamed: str(wire.projectCustomName) != null,
    iconRevision: str(wire.projectIconRevision),
    customIconRevision: str(wire.projectCustomIconRevision) ?? null,
  };
}

function toPr(wire: Record<string, unknown>): WorkspacePrBadge | undefined {
  const pr = obj(obj(wire.githubRuntime).pullRequest);
  const url = str(pr.url);
  const number = num(pr.number) ?? Number(url?.match(/(\d+)\/?$/)?.[1] ?? Number.NaN);
  if (!url || Number.isNaN(number)) return undefined;
  const state = pr.isMerged ? "merged" : pr.isDraft ? "draft" : String(pr.state).toLowerCase();
  const checks = str(pr.checksStatus);
  return {
    number,
    url,
    title: str(pr.title) ?? "",
    state: state === "open" || state === "draft" || state === "merged" ? state : "closed",
    checksStatus:
      checks === "success" ? "passing" : checks === "failure" ? "failing" : checks === "pending" ? "pending" : "none",
  };
}

export function toWorkspace(view: WorkspaceView): WorkspaceDescriptor {
  const wire = obj(view.wire);
  const git = obj(wire.gitRuntime);
  const additions = view.additions ?? 0;
  const deletions = view.deletions ?? 0;
  return {
    id: view.key,
    serverId: view.serverId,
    projectId: key(view.serverId, view.projectId),
    projectName: view.projectName,
    title: view.title ?? view.name,
    branch: str(git.currentBranch),
    path: view.directory,
    isolation: wire.superWorkspace
      ? "super-workspace"
      : wire.readOnly === true
        ? "readonly"
        : view.kind === "worktree"
          ? wire.sandbox
            ? "sandboxed-worktree"
            : "worktree"
          : "local",
    status: view.status,
    unread: view.status === "attention",
    pinned: view.pinned,
    archived: view.archiving || undefined,
    // A read-only workspace is the user's own; only a shared Host makes them a viewer.
    viewerOnly: (view.readOnly && wire.readOnly !== true) || undefined,
    updatedAt: view.activityAtMs,
    diffStats:
      view.additions == null && git.isDirty !== true
        ? undefined
        : {
            additions,
            deletions,
            filesChanged: 0,
            isDirty: git.isDirty === true || additions + deletions > 0,
            aheadOfOrigin: num(git.aheadOfOrigin) ?? 0,
            behindOrigin: num(git.behindOfOrigin) ?? 0,
          },
    pr: toPr(wire),
    labelIds: view.labels.map((name) => key(view.serverId, name)),
    members: wire.superWorkspace
      ? list(obj(wire.superWorkspace).members).map((raw) => {
          const member = obj(raw);
          return {
            projectId: key(view.serverId, str(member.projectId) ?? ""),
            name: str(member.name) ?? "",
            branch: str(member.branch) ?? "",
          };
        })
      : undefined,
    isolatedSourceDirectory: wire.isolatedDirectory
      ? str(obj(wire.isolatedDirectory).sourceDirectory)
      : undefined,
  };
}

export function toAgentStatus(view: AgentView): AgentStatus {
  if (view.archived) return "archived";
  const wire = obj(view.wire);
  const attentionReason = str(wire.attentionReason);
  if (view.pendingPermissions > 0 || attentionReason === "permission") return "waiting_permission";
  if (view.status === "error" || attentionReason === "error") return "error";
  if (view.status === "initializing" || str(obj(wire.turn).phase) === "open") return "running";
  if (view.status === "closed") return "idle";
  return view.status;
}

export function toSubagent(
  view: AgentView,
  parentOverride?: { readonly serverId: string; readonly agentId: string },
): SubagentSummary {
  const parentServerId = parentOverride?.serverId ?? view.serverId;
  const parentId = parentOverride?.agentId ?? view.parentAgentId ?? "";
  return {
    id: view.key,
    parentAgentId: key(parentServerId, parentId),
    kind: "ait",
    title: view.title ?? "Subagent",
    status: toAgentStatus(view),
    ...(view.serverId !== parentServerId ? { remoteHostId: view.serverId } : {}),
    updatedAt: view.updatedAtMs,
  };
}

/** Codex cloud takes a model only when it creates the thread; an empty draft can still change it. */
export function isModelLocked(view: AgentView): boolean {
  if (view.provider !== "codex-cloud") return false;
  const wire = obj(view.wire);
  const sessionId = str(obj(wire.runtimeInfo).sessionId) ?? str(obj(wire.persistence).sessionId);
  return view.status === "running" || Boolean(sessionId && !sessionId.startsWith("draft:"));
}

const QUOTA_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toQuotaFailure(wire: Record<string, unknown>): QuotaFailureInfo | undefined {
  const raw = obj(obj(obj(wire.runtimeInfo).extra).quotaFailure);
  const id = str(raw.id);
  if (!id || !QUOTA_UUID_RE.test(id)) return undefined;
  const resetsAt = str(raw.resetsAt);
  const window = str(raw.window);
  return {
    id,
    ...(resetsAt && Number.isFinite(Date.parse(resetsAt)) ? { resetsAt } : {}),
    ...(window && window.length <= 8 ? { window } : {}),
  };
}

function toOrchestrationModelFact(raw: unknown): AgentOrchestrationModelFact | undefined {
  const one = obj(raw);
  const id = str(one.id);
  if (!id) return undefined;
  const label = str(one.label);
  return label ? { id, label } : { id };
}

function toOrchestrationConfig(wire: Record<string, unknown>): AgentOrchestrationConfiguration | undefined {
  const raw = obj(obj(obj(wire.runtimeInfo).extra).orchestration);
  const cfg = obj(raw.configuration);
  const planner = toOrchestrationModelFact(cfg.planner);
  const executor = toOrchestrationModelFact(cfg.executor);
  if (!planner && !executor) return undefined;
  return { ...(planner ? { planner } : {}), ...(executor ? { executor } : {}) };
}

export function toAgent(view: AgentView, subagents: readonly SubagentSummary[] = []): Agent {
  const wire = obj(view.wire);
  const features = list(wire.features) as AgentFeature[];
  const used = view.usage?.contextUsedTokens;
  const max = view.usage?.contextMaxTokens;
  const fast = features.find((one) => one.id === "fast_mode");
  const orchestrationConfig = toOrchestrationConfig(wire);
  const modelPresetRevision = num(wire.modelPresetRevision);
  const hasSelectedModelPreset =
    typeof wire.hasSelectedModelPreset === "boolean" ? wire.hasSelectedModelPreset : undefined;
  return {
    id: view.key,
    serverId: view.serverId,
    workspaceId: view.workspaceId ? key(view.serverId, view.workspaceId) : "",
    parentAgentId: view.parentAgentId ? key(view.serverId, view.parentAgentId) : undefined,
    title: view.title ?? "New agent",
    status: toAgentStatus(view),
    providerId: view.provider,
    modelId: view.model ?? "",
    ...(view.cwd ? { cwd: view.cwd } : {}),
    ...(modelPresetRevision !== undefined ? { modelPresetRevision } : {}),
    ...(hasSelectedModelPreset !== undefined ? { hasSelectedModelPreset } : {}),
    modelLocked: isModelLocked(view),
    ...(orchestrationConfig ? { orchestrationConfig } : {}),
    thinkingOptionId: view.thinkingOptionId ?? undefined,
    modeId: view.modeId ?? "",
    fastMode: fast?.type === "toggle" ? fast.value : undefined,
    features,
    unread: view.requiresAttention,
    contextUsage:
      used != null && max
        ? {
            usedTokens: used,
            maxTokens: max,
            percent: Math.round((used / max) * 100),
            costUsd: view.usage?.totalCostUsd ?? undefined,
          }
        : undefined,
    subagents,
    createdAt: time(wire.createdAt) ?? view.updatedAtMs,
    updatedAt: view.updatedAtMs,
    quotaFailure: toQuotaFailure(wire),
  };
}
