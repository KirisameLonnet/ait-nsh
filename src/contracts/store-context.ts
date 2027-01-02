import { batch, computed, context, horizontalSizeClass, signal } from "nsh";
import type { TerminalSession } from "ait-client-core";

import type { CommandDescriptor, CommandRegistryPort } from "./commands";
import {
  DEFAULT_UI_DENSITY,
  DEFAULT_WORK_DETAIL_LEVEL,
  normalizeAppearanceFields,
  normalizeWorkDetailLevel,
  type Agent,
  type AgentFeature,
  type AgentModeOption,
  type AgentProfile,
  type AppSettings,
  type BtwSession,
  type ComposerAttachment,
  type DraftAgentConfig,
  type ForgeSearchItem,
  type HostProfile,
  type HostRuntimeSnapshot,
  type ImportableSessionList,
  type ModelPreset,
  type PermissionRequest,
  type PermissionStatusCheck,
  type ProjectDescriptor,
  type ProviderDescriptor,
  type QueuedMessageItem,
  type RealtimeVoiceState,
  type ReviewCommentDraft,
  type ScheduleEntry,
  type SidebarDisplayPrefs,
  type SlashCommandItem,
  type StreamItem,
  type TerminalProfile,
  type TimelineExportResult,
  type UsageReport,
  type VoiceDictationState,
  type WorkspaceDescriptor,
  type WorkspaceLabel,
  type WorkspaceScriptDescriptor,
} from "./models";
import {
  type OpenWorkspacePanel,
  type PanelHostZone,
  type PanelRegistration,
  type PanelRegistryPort,
  type SheetStackEntry,
  type WorkspaceTabKind,
  type WorkspaceTabTarget,
  isAppTarget,
  workspaceTabTargetKey,
} from "./panels";
import {
  type SettingsRoute, type AgentStreamState, type AitStorePort, APP_SCOPE } from "./stores";
import type {
  CreateAgentOptions,
  DaemonClientPort,
  ImportSessionRequest,
  ProviderFeatureDraft,
  SendPromptPayload,
  TerminalSummary,
  WorkspaceTerminals,
} from "./transport";

// ============================================================================
// Host-scoped key helper (prevents cross-Host workspaceId / agentId collisions)
// ============================================================================

export function hostScopedKey(serverId: string, localId: string): string {
  return `${serverId}::${localId}`;
}

// ============================================================================
// Default Seed Data (in-memory demo fixtures for Wave 0/1/2 checks)
// ============================================================================

const NOW = Date.now();
const DEFAULT_HOST_ID = "host-local";

const DEFAULT_SIDEBAR_PREFS: SidebarDisplayPrefs = {
  groupMode: "project",
  titleSource: "title",
  showBranch: true,
  showProject: false,
  showHost: true,
  showPr: true,
  showChecks: true,
  showServices: true,
  showLabels: true,
  hostFilterId: "all",
  projectFilterId: "all",
  labelFilterIds: [],
  includeUnlabelled: true,
};

const DEFAULT_APP_SETTINGS: AppSettings = {
  defaultSendBehavior: "queue",
  language: "en",
  serviceUrlMode: "in-app",
  browserIncognito: false,
  browserSearchEngine: "Bing",
  browserCustomSearchUrl: "",
  browserShowAgentCursor: true,
  panelDestinations: {
    explorerFiles: "main",
    diffs: "main",
    chatFiles: "main",
    diffFiles: "main",
    subagents: "main",
    pullRequests: "explorer",
  },
  notifications: {
    enabled: true,
    needsInput: true,
    completed: true,
    failed: true,
    scheduleDone: false,
    sound: true,
  },
  toolDetailDensity: DEFAULT_WORK_DETAIL_LEVEL,
  autoExpandReasoning: false,
  chatOutlineEnabled: true,
  syntaxTheme: "one",
  uiFontFamily: "",
  monoFontFamily: "",
  sidebarNavItems: [],
  uiFontSize: 13,
  bodyFontSize: 14,
  codeFontSize: 13,
  uiDensity: DEFAULT_UI_DENSITY,
  readingMaxWidth: 820,
  terminalScrollback: 5000,
  experimentalFeatures: true,
  updateChannel: "stable",
  focusMode: false,
  statusBarUsageMode: "auto",
  usageSidebarHostId: null,
};

const DEFAULT_AGENT_MODES: readonly AgentModeOption[] = [
  { id: "review", label: "Review", description: "Ask before editing files or running commands" },
  { id: "read-only", label: "Read-only", description: "Explore and answer without modifying files" },
  { id: "plan", label: "Plan", description: "Propose a structured plan before implementation" },
  { id: "acceptEdits", label: "Accept Edits", description: "Auto-approve file edits, confirm commands" },
  { id: "yolo", label: "Auto", description: "Execute tools autonomously within workspace bounds" },
];

const SEED_HOSTS: readonly HostProfile[] = [
  {
    id: DEFAULT_HOST_ID,
    name: "Local Workstation",
    isLocal: true,
    preferredKind: "directSocket",
    daemonVersion: "0.12.0",
    platformOs: "linux",
    endpoints: [
      {
        id: "ep-local-sock",
        kind: "directSocket",
        label: "Local",
        uri: "unix:///tmp/aitd.sock",
        latencyMs: 2,
        active: true,
      },
    ],
  },
];

const SEED_SNAPSHOTS: Record<string, HostRuntimeSnapshot> = {
  [DEFAULT_HOST_ID]: {
    serverId: DEFAULT_HOST_ID,
    status: "online",
    activeEndpointId: "ep-local-sock",
    latencyMs: 2,
    lastConnectedAt: NOW,
    metrics: {
      cpuPercent: 14,
      memoryUsedBytes: 12 * 1024 * 1024 * 1024,
      memoryTotalBytes: 32 * 1024 * 1024 * 1024,
    },
    features: {
      workspaceNotepad: true,
      hostQueue: true,
      browserAutomation: true,
      realtimeVoice: true,
      dictation: true,
      schedules: true,
      terminalProfiles: true,
      scripts: true,
      hostStats: true,
      providerPresets: true,
      agentModelPresetSelection: true,
      agentConfigApply: true,
    },
  },
};

const SEED_PROJECTS: readonly ProjectDescriptor[] = [
  {
    id: "proj-ait-nsh",
    serverId: DEFAULT_HOST_ID,
    name: "ait-nsh",
    rootPath: "/workspace/ait-nsh",
    pinned: true,
    defaultBranch: "ait-nsh",
  },
];

const SEED_LABELS: Record<string, readonly WorkspaceLabel[]> = {
  [DEFAULT_HOST_ID]: [
    { id: "lbl-ui", name: "ui-foundation", colorToken: "chart-1" },
    { id: "lbl-native", name: "nsh-0.12", colorToken: "chart-2" },
  ],
};

const SEED_WORKSPACES: readonly WorkspaceDescriptor[] = [
  {
    id: "wks-foundation",
    serverId: DEFAULT_HOST_ID,
    projectId: "proj-ait-nsh",
    projectName: "ait-nsh",
    title: "NSH UI Foundation",
    branch: "ait-nsh",
    baseBranch: "main",
    path: "/workspace/ait-nsh",
    isolation: "worktree",
    status: "running",
    unread: false,
    pinned: true,
    updatedAt: NOW,
    diffStats: {
      additions: 420,
      deletions: 12,
      filesChanged: 14,
      isDirty: true,
      aheadOfOrigin: 1,
      behindOrigin: 0,
    },
    labelIds: ["lbl-ui", "lbl-native"],
  },
];

const SEED_PROVIDER_FEATURES: Record<string, readonly AgentFeature[]> = {
  anthropic: [
    {
      type: "toggle",
      id: "web_search",
      label: "Web Search",
      description: "Allow live documentation lookups",
      value: true,
    },
    {
      type: "select",
      id: "output_style",
      label: "Output Style",
      value: "concise",
      options: [
        { id: "concise", label: "Concise" },
        { id: "explanatory", label: "Explanatory" },
      ],
    },
  ],
  google: [
    {
      type: "toggle",
      id: "google_search",
      label: "Search Grounding",
      description: "Ground answers with web search",
      value: true,
    },
    {
      type: "toggle",
      id: "code_execution",
      label: "Code Execution",
      description: "Run verification snippets inline",
      value: false,
    },
  ],
};

const SEED_PROVIDERS: Record<string, readonly ProviderDescriptor[]> = {
  [DEFAULT_HOST_ID]: [
    {
      id: "anthropic",
      name: "Anthropic",
      status: "available",
      enabled: true,
      authState: "authenticated",
      supportsPromptSuggestions: true,
      promptSuggestionsEnabled: true,
      supportsSessionImport: true,
      modes: DEFAULT_AGENT_MODES,
      defaultModeId: "acceptEdits",
      features: SEED_PROVIDER_FEATURES.anthropic,
      models: [
        {
          id: "claude-sonnet-4-6",
          providerId: "anthropic",
          label: "Claude Sonnet 4.6",
          contextWindow: 200_000,
          supportsVision: true,
          supportsSpeedToggle: true,
          curated: true,
          thinkingOptions: [
            { id: "off", label: "Off" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
          speedOptions: [
            { id: "normal", label: "Normal" },
            { id: "fast", label: "Fast", description: "Prioritize lower latency" },
          ],
          defaultSpeedOptionId: "normal",
        },
      ],
    },
    {
      id: "google",
      name: "Google Gemini",
      status: "available",
      enabled: true,
      authState: "authenticated",
      supportsPromptSuggestions: true,
      promptSuggestionsEnabled: true,
      supportsSessionImport: true,
      features: SEED_PROVIDER_FEATURES.google,
      models: [
        {
          id: "gemini-2.5-pro",
          providerId: "google",
          label: "Gemini Pro",
          contextWindow: 1_000_000,
          supportsVision: true,
          supportsSpeedToggle: true,
          curated: true,
          thinkingOptions: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
          speedOptions: [
            { id: "normal", label: "Normal" },
            { id: "fast", label: "Fast", description: "Lower latency responses" },
          ],
          defaultSpeedOptionId: "normal",
        },
      ],
    },
  ],
};

const SEED_AGENT_PROFILES: Record<string, readonly AgentProfile[]> = {
  [DEFAULT_HOST_ID]: [
    {
      id: "prof-architect",
      name: "Architect",
      icon: "plan",
      color: "chart-1",
      description: "Plan-first design reviews with high reasoning",
      providerId: "anthropic",
      modelId: "claude-sonnet-4-6",
      modeId: "plan",
      thinkingOptionId: "high",
      speedOptionId: "normal",
    },
    {
      id: "prof-fast-builder",
      name: "Fast Builder",
      icon: "zap",
      color: "chart-2",
      description: "Rapid edits with auto-accepted file changes",
      providerId: "google",
      modelId: "gemini-2.5-pro",
      modeId: "acceptEdits",
      thinkingOptionId: "medium",
      speedOptionId: "fast",
    },
    {
      id: "prof-reviewer",
      name: "Code Reviewer",
      icon: "eye",
      color: "chart-3",
      description: "Read-only inspection for diffs and audits",
      providerId: "anthropic",
      modelId: "claude-sonnet-4-6",
      modeId: "read-only",
      thinkingOptionId: "high",
      speedOptionId: "normal",
    },
  ],
};

const SEED_MODEL_PRESETS: Record<string, readonly ModelPreset[]> = {
  [DEFAULT_HOST_ID]: [
    {
      id: "preset-gemini-fast",
      name: "Gemini Fast",
      providerId: "google",
      modelId: "gemini-2.5-pro",
      thinkingOptionId: "low",
      speedOptionId: "fast",
      source: "ait",
      editable: true,
    },
    {
      id: "preset-sonnet-deep",
      name: "Sonnet Deep",
      providerId: "anthropic",
      modelId: "claude-sonnet-4-6",
      thinkingOptionId: "high",
      speedOptionId: "normal",
      source: "ait",
      editable: true,
    },
  ],
};

const SEED_AGENTS: readonly Agent[] = [
  {
    id: "agent-foundation",
    serverId: DEFAULT_HOST_ID,
    workspaceId: "wks-foundation",
    title: "UI Foundation Bootstrap",
    status: "idle",
    providerId: "google",
    modelId: "gemini-2.5-pro",
    thinkingOptionId: "high",
    speedOptionId: "normal",
    features: SEED_PROVIDER_FEATURES.google,
    featureValues: { google_search: true, code_execution: false },
    modeId: "acceptEdits",
    unread: false,
    contextUsage: { usedTokens: 24_800, maxTokens: 1_000_000, percent: 2.5 },
    subagents: [],
    createdAt: NOW - 60_000,
    updatedAt: NOW,
  },
];

const SEED_STREAMS: Record<string, AgentStreamState> = {
  [hostScopedKey(DEFAULT_HOST_ID, "agent-foundation")]: {
    hasOlder: false,
    tail: [
      {
        id: "item-u1",
        turnId: "turn-1",
        kind: "user_message",
        text: "Bootstrap the NSH 0.12 UI foundation with six-platform surface gating and hot-swappable shadcn themes.",
        createdAt: NOW - 45_000,
        rewindScopes: ["conversation"],
      },
      {
        id: "item-a1",
        turnId: "turn-1",
        kind: "assistant_message",
        markdown:
          "Wave 0 foundation is ready:\n\n- **Surface gate**: Apple 26+ Liquid Glass / legacy frosted fallback vs crisp 1px flat surfaces on Windows, Linux, Android, and Web.\n- **Theme bus**: Hot-swaps Ait Quiet Default, 24 ELY palettes, and custom `shadcn`/`tweakcn` JSON.\n- **Frozen contracts**: Ready for parallel Shards A–F.",
        streaming: false,
        elapsedMs: 1840,
        completedAt: NOW - 30_000,
        createdAt: NOW - 40_000,
      },
    ],
    head: [],
  },
};

const SEED_SLASH_COMMANDS: readonly SlashCommandItem[] = [
  { id: "cmd-btw", name: "btw", description: "Ask a side question without blocking the turn", argumentHint: "<question>", source: "builtin" },
  { id: "cmd-clear", name: "clear", description: "Clear the draft composer", source: "builtin" },
  { id: "cmd-exit", name: "exit", description: "Close the current tab", source: "builtin" },
];

const SEED_USAGE: Record<string, readonly UsageReport[]> = {
  [DEFAULT_HOST_ID]: [
    {
      serverId: DEFAULT_HOST_ID,
      providerId: "google",
      providerName: "Google Gemini",
      planBadge: "Pro",
      updatedAt: NOW,
      windows: [
        {
          id: "win-5h",
          label: "5h Window",
          used: 32,
          limit: 100,
          unit: "percent",
          resetsAt: NOW + 3 * 3600 * 1000,
          pinned: true,
        },
      ],
      history: [
        { date: "2026-12-29", providerId: "google", modelId: "gemini-2.5-pro", inputTokens: 120_000, outputTokens: 28_000 },
        { date: "2026-12-30", providerId: "google", modelId: "gemini-2.5-pro", inputTokens: 185_000, outputTokens: 41_000 },
        { date: "2026-12-31", providerId: "google", modelId: "gemini-2.5-pro", inputTokens: 96_000, outputTokens: 19_000 },
      ],
    },
  ],
};

// ============================================================================
// Reactive Mock Store Factory
// ============================================================================

export function createMockAitStore(): AitStorePort {
  const hostsSig = signal<readonly HostProfile[]>(SEED_HOSTS);
  const snapshotsSig = signal<Record<string, HostRuntimeSnapshot>>(SEED_SNAPSHOTS);
  // The Host the user picked; it counts only while no workspace is open.
  const chosenServerIdSig = signal<string | null>(SEED_HOSTS[0]?.id ?? null);

  const projectsSig = signal<readonly ProjectDescriptor[]>(SEED_PROJECTS);
  const labelsByHostSig = signal<Record<string, readonly WorkspaceLabel[]>>(SEED_LABELS);
  const workspacesSig = signal<readonly WorkspaceDescriptor[]>(SEED_WORKSPACES);
  const activeWorkspaceIdSig = signal<string | null>(SEED_WORKSPACES[0]?.id ?? null);
  // The open workspace's Host, which is the one in use.
  const workspaceServerIdSig = signal<string | null>(SEED_WORKSPACES[0]?.serverId ?? null);
  const activeServerIdSig = computed(
    () => (activeWorkspaceIdSig() ? workspaceServerIdSig() : null) ?? chosenServerIdSig(),
  );
  const sidebarPrefsSig = signal<SidebarDisplayPrefs>(DEFAULT_SIDEBAR_PREFS);

  const providersSig = signal<Record<string, readonly ProviderDescriptor[]>>(SEED_PROVIDERS);
  const profilesByHostSig = signal<Record<string, readonly AgentProfile[]>>(SEED_AGENT_PROFILES);
  const presetsByHostSig = signal<Record<string, readonly ModelPreset[]>>(SEED_MODEL_PRESETS);

  const agentsSig = signal<readonly Agent[]>(SEED_AGENTS);
  const streamsSig = signal<Record<string, AgentStreamState>>(SEED_STREAMS);
  const permissionsSig = signal<Record<string, readonly PermissionRequest[]>>({});
  const btwSig = signal<Record<string, readonly BtwSession[]>>({});
  const queuedSig = signal<Record<string, readonly QueuedMessageItem[]>>({});
  const attachmentsSig = signal<Record<string, readonly ComposerAttachment[]>>({});
  const draftConfigSig = signal<Record<string, DraftAgentConfig>>({});
  const dictationSig = signal<VoiceDictationState>({
    active: false,
    elapsedMs: 0,
    level: 0,
    transcript: "",
  });
  const realtimeVoiceSig = signal<RealtimeVoiceState>({
    active: false,
    muted: false,
    speaking: "idle",
    level: 0,
  });

  const openPanelsSig = signal<Record<string, readonly OpenWorkspacePanel[]>>({
    [hostScopedKey(DEFAULT_HOST_ID, "wks-foundation")]: [
      {
        panelId: "panel-agent-foundation",
        serverId: DEFAULT_HOST_ID,
        workspaceId: "wks-foundation",
        zone: "center",
        target: { kind: "agent", agentId: "agent-foundation" },
        title: "UI Foundation Bootstrap",
      },
    ],
  });
  const activePanelByWksSig = signal<Record<string, string | null>>({
    [hostScopedKey(DEFAULT_HOST_ID, "wks-foundation")]: "panel-agent-foundation",
  });
  const sheetStackSig = signal<readonly SheetStackEntry[]>([]);
  const settingsRouteSig = signal<SettingsRoute | null>(null);

  const reviewDraftsSig = signal<Record<string, readonly ReviewCommentDraft[]>>({});
  const scriptsSig = signal<Record<string, readonly WorkspaceScriptDescriptor[]>>({});
  const terminalProfilesSig = signal<Record<string, readonly TerminalProfile[]>>({
    [DEFAULT_HOST_ID]: [{ id: "term-default", name: "Default Shell" }],
  });
  const usageSig = signal<Record<string, readonly UsageReport[]>>(SEED_USAGE);
  const schedulesSig = signal<readonly ScheduleEntry[]>([]);
  const settingsSig = signal<AppSettings>(DEFAULT_APP_SETTINGS);

  let labelSeq = 1;

  const currentServerId = (explicit?: string): string =>
    explicit ?? activeServerIdSig() ?? hostsSig()[0]?.id ?? DEFAULT_HOST_ID;

  const findWorkspace = (workspaceId: string, serverId?: string): WorkspaceDescriptor | undefined => {
    const list = workspacesSig();
    if (serverId) return list.find((w) => w.serverId === serverId && w.id === workspaceId);
    const active = activeServerIdSig();
    return (
      (active ? list.find((w) => w.serverId === active && w.id === workspaceId) : undefined) ??
      list.find((w) => w.id === workspaceId)
    );
  };

  const findAgent = (agentId: string, serverId?: string): Agent | undefined => {
    const list = agentsSig();
    if (serverId) return list.find((a) => a.serverId === serverId && a.id === agentId);
    const active = activeServerIdSig();
    return (
      (active ? list.find((a) => a.serverId === active && a.id === agentId) : undefined) ??
      list.find((a) => a.id === agentId)
    );
  };

  const workspaceKey = (workspaceId: string, serverId?: string): string => {
    if (workspaceId === APP_SCOPE) return APP_SCOPE;
    const sid = serverId ?? findWorkspace(workspaceId)?.serverId ?? currentServerId();
    return hostScopedKey(sid, workspaceId);
  };

  const agentKey = (agentOrDraftId: string, serverId?: string): string => {
    const sid = serverId ?? findAgent(agentOrDraftId)?.serverId ?? currentServerId();
    return hostScopedKey(sid, agentOrDraftId);
  };

  const activeWorkspace = computed(() => {
    const id = activeWorkspaceIdSig();
    if (!id) return undefined;
    return findWorkspace(id, activeServerIdSig() ?? undefined);
  });

  const emptyStream: AgentStreamState = { tail: [], head: [], hasOlder: false };

  return {
    hosts: () => hostsSig(),
    hostSnapshot: (serverId) => snapshotsSig()[serverId],
    activeServerId: () => activeServerIdSig(),
    upsertHost(host, snapshot) {
      batch(() => {
        hostsSig.update((list) => [...list.filter((h) => h.id !== host.id), host]);
        if (snapshot) {
          snapshotsSig.update((map) => ({ ...map, [host.id]: snapshot }));
        }
      });
    },
    async addHost(host) {
      this.upsertHost(host);
      return host.id;
    },
    removeHost(serverId) {
      batch(() => {
        hostsSig.update((list) => list.filter((h) => h.id !== serverId));
        if (activeWorkspaceIdSig() && workspaceServerIdSig() === serverId) activeWorkspaceIdSig.set(null);
        if (chosenServerIdSig() === serverId) {
          chosenServerIdSig.set(hostsSig().find((h) => h.id !== serverId)?.id ?? null);
        }
      });
    },

    projects: (serverId) => {
      const list = projectsSig();
      return serverId ? list.filter((p) => p.serverId === serverId) : list;
    },
    dropProject(serverId, projectId) {
      projectsSig.update((list) => list.filter((p) => p.serverId !== serverId || p.id !== projectId));
    },
    upsertProject(project) {
      projectsSig.update((list) => [
        ...list.filter((p) => !(p.serverId === project.serverId && p.id === project.id)),
        project,
      ]);
    },

    labels: (serverId) => labelsByHostSig()[currentServerId(serverId)] ?? [],
    createLabel(label, serverId) {
      const sid = currentServerId(serverId);
      const created: WorkspaceLabel = {
        ...label,
        id: `lbl-${Date.now().toString(36)}-${labelSeq++}`,
      };
      labelsByHostSig.update((map) => ({
        ...map,
        [sid]: [...(map[sid] ?? []), created],
      }));
      return created;
    },
    updateLabel(labelId, patch, serverId) {
      const sid = currentServerId(serverId);
      labelsByHostSig.update((map) => ({
        ...map,
        [sid]: (map[sid] ?? []).map((item) =>
          item.id === labelId ? { ...item, ...patch } : item,
        ),
      }));
    },
    deleteLabel(labelId, serverId) {
      const sid = currentServerId(serverId);
      batch(() => {
        labelsByHostSig.update((map) => ({
          ...map,
          [sid]: (map[sid] ?? []).filter((item) => item.id !== labelId),
        }));
        workspacesSig.update((list) =>
          list.map((w) =>
            w.serverId === sid && w.labelIds.includes(labelId)
              ? { ...w, labelIds: w.labelIds.filter((id) => id !== labelId) }
              : w,
          ),
        );
      });
    },
    setWorkspaceLabel(workspaceId, labelId, assigned, serverId) {
      const sid = serverId ?? findWorkspace(workspaceId)?.serverId ?? currentServerId();
      workspacesSig.update((list) =>
        list.map((w) => {
          if (w.serverId !== sid || w.id !== workspaceId) return w;
          const nextIds = assigned
            ? w.labelIds.includes(labelId)
              ? w.labelIds
              : [...w.labelIds, labelId]
            : w.labelIds.filter((id) => id !== labelId);
          return { ...w, labelIds: nextIds };
        }),
      );
    },

    workspaces: () => workspacesSig(),
    workspaceById: (workspaceId, serverId) => findWorkspace(workspaceId, serverId),
    activeWorkspaceId: () => activeWorkspaceIdSig(),
    activeWorkspace: () => activeWorkspace(),
    sidebarPrefs: () => sidebarPrefsSig(),
    selectWorkspace(serverId, workspaceId) {
      batch(() => {
        chosenServerIdSig.set(serverId);
        workspaceServerIdSig.set(serverId);
        activeWorkspaceIdSig.set(workspaceId);
        openPanelsSig.update((map) => ({ ...map, [APP_SCOPE]: [] }));
        workspacesSig.update((list) =>
          list.map((w) =>
            w.serverId === serverId && w.id === workspaceId && w.unread
              ? { ...w, unread: false }
              : w,
          ),
        );
      });
    },
    updateSidebarPrefs(patch) {
      sidebarPrefsSig.update((prev) => ({ ...prev, ...patch }));
    },
    toggleWorkspacePin(workspaceId, serverId) {
      const sid = serverId ?? findWorkspace(workspaceId)?.serverId ?? currentServerId();
      workspacesSig.update((list) =>
        list.map((w) => (w.serverId === sid && w.id === workspaceId ? { ...w, pinned: !w.pinned } : w)),
      );
    },
    markWorkspaceRead(workspaceId, unread, serverId) {
      const sid = serverId ?? findWorkspace(workspaceId)?.serverId ?? currentServerId();
      workspacesSig.update((list) =>
        list.map((w) => (w.serverId === sid && w.id === workspaceId ? { ...w, unread } : w)),
      );
    },
    renameWorkspace(workspaceId, title, serverId) {
      const sid = serverId ?? findWorkspace(workspaceId)?.serverId ?? currentServerId();
      workspacesSig.update((list) =>
        list.map((w) => (w.serverId === sid && w.id === workspaceId ? { ...w, title } : w)),
      );
    },
    archiveWorkspace(workspaceId, serverId) {
      const sid = serverId ?? findWorkspace(workspaceId)?.serverId ?? currentServerId();
      workspacesSig.update((list) =>
        list.map((w) => (w.serverId === sid && w.id === workspaceId ? { ...w, archived: true } : w)),
      );
    },
    restoreWorkspace(workspaceId, serverId) {
      const sid = serverId ?? findWorkspace(workspaceId)?.serverId ?? currentServerId();
      workspacesSig.update((list) =>
        list.map((w) => (w.serverId === sid && w.id === workspaceId ? { ...w, archived: false } : w)),
      );
    },

    providers: (serverId) => providersSig()[serverId] ?? [],
    agentModes: () => DEFAULT_AGENT_MODES,
    agentProfiles: (serverId) => profilesByHostSig()[currentServerId(serverId)] ?? [],
    upsertAgentProfile(profile, serverId) {
      const sid = currentServerId(serverId);
      profilesByHostSig.update((map) => ({
        ...map,
        [sid]: [...(map[sid] ?? []).filter((p) => p.id !== profile.id), profile],
      }));
    },
    removeAgentProfile(profileId, serverId) {
      const sid = currentServerId(serverId);
      profilesByHostSig.update((map) => ({
        ...map,
        [sid]: (map[sid] ?? []).filter((p) => p.id !== profileId),
      }));
    },
    modelPresets: (serverId, providerId) => {
      const list = presetsByHostSig()[currentServerId(serverId)] ?? [];
      return providerId ? list.filter((p) => p.providerId === providerId) : list;
    },
    upsertModelPreset(preset, serverId) {
      const sid = currentServerId(serverId);
      presetsByHostSig.update((map) => ({
        ...map,
        [sid]: [...(map[sid] ?? []).filter((p) => p.id !== preset.id), preset],
      }));
    },
    removeModelPreset(presetId, serverId) {
      const sid = currentServerId(serverId);
      presetsByHostSig.update((map) => ({
        ...map,
        [sid]: (map[sid] ?? []).filter((p) => p.id !== presetId),
      }));
    },

    agentsForWorkspace: (workspaceId, serverId) => {
      const sid = serverId ?? findWorkspace(workspaceId)?.serverId;
      return agentsSig().filter(
        (a) =>
          a.workspaceId === workspaceId &&
          (sid ? a.serverId === sid : true) &&
          a.status !== "archived",
      );
    },
    agentById: (agentId, serverId) => findAgent(agentId, serverId),
    upsertAgent(agent) {
      agentsSig.update((list) => [
        ...list.filter((a) => !(a.serverId === agent.serverId && a.id === agent.id)),
        agent,
      ]);
    },
    streamForAgent: (agentId, serverId) =>
      streamsSig()[agentKey(agentId, serverId)] ?? emptyStream,
    pendingPermissions: (agentId, serverId) =>
      permissionsSig()[agentKey(agentId, serverId)] ?? [],
    btwSessions: (agentId, serverId) => btwSig()[agentKey(agentId, serverId)] ?? [],
    slashCommands: () => SEED_SLASH_COMMANDS,

    draftConfig: (draftId) => draftConfigSig()[draftId] ?? {},
    updateDraftConfig(draftId, patch) {
      draftConfigSig.update((map) => ({
        ...map,
        [draftId]: { ...(map[draftId] ?? {}), ...patch },
      }));
    },
    clearDraftConfig(draftId) {
      draftConfigSig.update((map) => {
        if (!(draftId in map)) return map;
        const next = { ...map };
        delete next[draftId];
        return next;
      });
    },

    queuedMessages: (agentId, serverId) => queuedSig()[agentKey(agentId, serverId)] ?? [],
    composerAttachments: (agentOrDraftId, serverId) =>
      attachmentsSig()[agentKey(agentOrDraftId, serverId)] ?? [],
    addComposerAttachment(agentOrDraftId, attachment, serverId) {
      const key = agentKey(agentOrDraftId, serverId);
      attachmentsSig.update((map) => ({
        ...map,
        [key]: [...(map[key] ?? []), attachment],
      }));
    },
    removeComposerAttachment(agentOrDraftId, attachmentId, serverId) {
      const key = agentKey(agentOrDraftId, serverId);
      attachmentsSig.update((map) => ({
        ...map,
        [key]: (map[key] ?? []).filter((a) => a.id !== attachmentId),
      }));
    },
    clearComposerAttachments(agentOrDraftId, serverId) {
      const key = agentKey(agentOrDraftId, serverId);
      attachmentsSig.update((map) => ({ ...map, [key]: [] }));
    },
    moveComposerAttachments(fromId, toId, serverId) {
      const fromKey = agentKey(fromId, serverId);
      const toKey = agentKey(toId, serverId);
      if (fromKey === toKey) return;
      attachmentsSig.update((map) => {
        const items = map[fromKey] ?? [];
        if (items.length === 0) return map;
        return {
          ...map,
          [fromKey]: [],
          [toKey]: [...(map[toKey] ?? []), ...items],
        };
      });
    },
    dictationState: () => dictationSig(),
    realtimeVoiceState: () => realtimeVoiceSig(),

    openPanels: (workspaceId, serverId) =>
      openPanelsSig()[workspaceKey(workspaceId, serverId)] ?? [],
    activePanelId: (workspaceId, serverId) =>
      activePanelByWksSig()[workspaceKey(workspaceId, serverId)] ?? null,
    sheetStack: () => sheetStackSig(),
    openWorkspaceTarget(target, zone = "center", at) {
      if (target.kind === "settings" && horizontalSizeClass() !== "compact") {
        settingsRouteSig.set({ section: target.section, serverId: target.serverId });
        return;
      }
      if (!at?.background) settingsRouteSig.set(null);
      const workspaceId = at?.workspaceId ?? activeWorkspaceIdSig();
      const serverId = at?.serverId ?? activeServerIdSig();
      const app = (!workspaceId || !serverId) && isAppTarget(target);
      if (!app && (!workspaceId || !serverId)) return;
      const scope = app
        ? { serverId: "", workspaceId: APP_SCOPE }
        : { serverId: serverId!, workspaceId: workspaceId! };
      const wKey = app ? APP_SCOPE : hostScopedKey(scope.serverId, scope.workspaceId);
      const key = workspaceTabTargetKey(target);
      const panelId = `panel-${key}`;
      batch(() => {
        openPanelsSig.update((map) => {
          const existing = map[wKey] ?? [];
          const found = existing.find((p) => p.panelId === panelId);
          if (found && !app) return map;
          const added = found ?? { panelId, ...scope, zone, target };
          return { ...map, [wKey]: app ? [added] : [...existing, added] };
        });
        if (!at?.background) activePanelByWksSig.update((map) => ({ ...map, [wKey]: panelId }));
      });
    },
    replaceWorkspacePanel(workspaceId, panelId, target, serverId) {
      const wKey = workspaceKey(workspaceId, serverId);
      const next = `panel-${workspaceTabTargetKey(target)}`;
      batch(() => {
        openPanelsSig.update((map) => ({
          ...map,
          [wKey]: (map[wKey] ?? [])
            .filter((p) => p.panelId === panelId || p.panelId !== next)
            .map((p) => {
              if (p.panelId !== panelId) return p;
              const prevChain =
                p.replacedFromPanelIds ?? (p.replacedFromPanelId ? [p.replacedFromPanelId] : []);
              const chain = prevChain.includes(panelId) ? prevChain : [...prevChain, panelId];
              return {
                ...p,
                panelId: next,
                target,
                replacedFromPanelId: panelId,
                replacedFromPanelIds: chain,
              };
            }),
        }));
        if (activePanelByWksSig()[wKey] === panelId) {
          activePanelByWksSig.update((map) => ({ ...map, [wKey]: next }));
        }
      });
    },
    closeWorkspacePanel(workspaceId, panelId, serverId) {
      const wKey = workspaceKey(workspaceId, serverId);
      batch(() => {
        openPanelsSig.update((map) => ({
          ...map,
          [wKey]: (map[wKey] ?? []).filter((p) => p.panelId !== panelId),
        }));
        const remaining = openPanelsSig()[wKey] ?? [];
        if (activePanelByWksSig()[wKey] === panelId) {
          activePanelByWksSig.update((map) => ({
            ...map,
            [wKey]: remaining[remaining.length - 1]?.panelId ?? null,
          }));
        }
      });
    },
    selectWorkspacePanel(workspaceId, panelId, serverId) {
      settingsRouteSig.set(null);
      const wKey = workspaceKey(workspaceId, serverId);
      activePanelByWksSig.update((map) => ({ ...map, [wKey]: panelId }));
    },
    pushCompactSheet(entry) {
      sheetStackSig.update((stack) => [...stack, { ...entry, id: `sheet-${Date.now()}` }]);
    },
    popCompactSheet() {
      sheetStackSig.update((stack) => stack.slice(0, -1));
    },
    settingsRoute: () => settingsRouteSig(),
    closeSettings() {
      settingsRouteSig.set(null);
    },
    openSettings(section, serverId) {
      if (section === "sharing") {
        this.openWorkspaceTarget({ kind: "sharing" }, "center");
        return;
      }
      this.openWorkspaceTarget({ kind: "settings", section, serverId }, "center");
    },

    reviewCommentDrafts: (workspaceId, serverId) =>
      reviewDraftsSig()[workspaceKey(workspaceId, serverId)] ?? [],
    addReviewCommentDraft(workspaceId, draft, serverId) {
      const sid = serverId ?? findWorkspace(workspaceId)?.serverId ?? currentServerId();
      const wKey = hostScopedKey(sid, workspaceId);
      const stamped: ReviewCommentDraft = draft.serverId ? draft : { ...draft, serverId: sid };
      reviewDraftsSig.update((map) => ({
        ...map,
        [wKey]: [...(map[wKey] ?? []), stamped],
      }));
    },
    updateReviewCommentDraft(workspaceId, draftId, body, serverId) {
      const wKey = workspaceKey(workspaceId, serverId);
      reviewDraftsSig.update((map) => ({
        ...map,
        [wKey]: (map[wKey] ?? []).map((d) => (d.id === draftId ? { ...d, body } : d)),
      }));
    },
    removeReviewCommentDraft(workspaceId, draftId, serverId) {
      const wKey = workspaceKey(workspaceId, serverId);
      reviewDraftsSig.update((map) => ({
        ...map,
        [wKey]: (map[wKey] ?? []).filter((d) => d.id !== draftId),
      }));
    },
    clearReviewCommentDrafts(workspaceId, serverId) {
      const wKey = workspaceKey(workspaceId, serverId);
      reviewDraftsSig.update((map) => ({ ...map, [wKey]: [] }));
    },
    workspaceScripts: (workspaceId, serverId) =>
      scriptsSig()[workspaceKey(workspaceId, serverId)] ?? [],
    terminalProfiles: (serverId) => terminalProfilesSig()[serverId] ?? [],

    usageReports: (serverId) => usageSig()[serverId] ?? [],
    toggleUsageWindowPin(serverId, providerId, windowId) {
      usageSig.update((map) => ({
        ...map,
        [serverId]: (map[serverId] ?? []).map((report) =>
          report.providerId !== providerId
            ? report
            : {
                ...report,
                windows: report.windows.map((w) =>
                  w.id === windowId ? { ...w, pinned: !w.pinned } : w,
                ),
              },
        ),
      }));
    },
    schedules: (serverId) => {
      const list = schedulesSig();
      return serverId ? list.filter((s) => s.serverId === serverId) : list;
    },
    upsertSchedule(entry) {
      schedulesSig.update((list) => [...list.filter((s) => s.id !== entry.id), entry]);
    },
    removeSchedule(scheduleId) {
      schedulesSig.update((list) => list.filter((s) => s.id !== scheduleId));
    },
    settings: () => settingsSig(),
    updateSettings(patch) {
      settingsSig.update((prev) => {
        const merged = { ...prev, ...patch };
        const level = normalizeWorkDetailLevel(merged.toolDetailDensity);
        const appearance = normalizeAppearanceFields(merged as unknown as Record<string, unknown>);
        return {
          ...merged,
          toolDetailDensity: level,
          ...appearance,
        };
      });
    },
  };
}

// ============================================================================
// Mock Daemon Client, Command Registry & Panel Registry Factories
// ============================================================================

const MOCK_FORGE_ITEMS: readonly ForgeSearchItem[] = [
  {
    kind: "issue",
    forge: "github",
    number: 142,
    title: "Enforce ADR-005 remote localhost tunnel error state",
    url: "https://github.com/ait-app/ait-nsh/issues/142",
    state: "open",
    labels: ["security", "browser"],
    author: "kirisame",
  },
  {
    kind: "change_request",
    forge: "github",
    number: 158,
    title: "Wire Wave 2 UI panels and composer profiles",
    url: "https://github.com/ait-app/ait-nsh/pull/158",
    state: "open",
    labels: ["ui", "wave-2"],
    author: "kirisame",
    additions: 612,
    deletions: 84,
    changedFiles: 19,
  },
];

/** Terminals without a Host: a list that create and kill change, and sessions without output. */
function createStubTerminals(): (workspaceId: string) => WorkspaceTerminals {
  const lists = new Map<string, TerminalSummary[]>();
  const listeners = new Map<string, Set<(terminals: readonly TerminalSummary[]) => void>>();
  let sequence = 0;
  const changed = (workspaceId: string, next: TerminalSummary[]) => {
    lists.set(workspaceId, next);
    listeners.get(workspaceId)?.forEach((listener) => listener(next));
  };
  return (workspaceId) => ({
    watch(listener) {
      const all = listeners.get(workspaceId) ?? new Set();
      listeners.set(workspaceId, all.add(listener));
      listener(lists.get(workspaceId) ?? []);
      return () => void all.delete(listener);
    },
    async create(profile) {
      const id = `stub-terminal-${++sequence}`;
      changed(workspaceId, [...(lists.get(workspaceId) ?? []), { id, name: profile?.name ?? `Terminal ${sequence}` }]);
      return id;
    },
    async kill(terminalId) {
      changed(workspaceId, (lists.get(workspaceId) ?? []).filter((one) => one.id !== terminalId));
    },
    open(terminalId) {
      const view = {
        terminalId,
        feed: "",
        phase: "live",
        name: terminalId,
        title: null,
        cols: 80,
        rows: 24,
        ownsSize: true,
        readOnly: false,
        error: null,
      };
      const session = { view: () => view, onChange: () => () => {}, restore() {}, resize() {} };
      return session as unknown as TerminalSession;
    },
  });
}

function createBoundMockDaemonClient(serverId: string): DaemonClientPort {
  const terminals = createStubTerminals();

  return {
    forServer(nextServerId: string) {
      return createBoundMockDaemonClient(nextServerId);
    },
    async createAgent(workspaceId: string, opts?: CreateAgentOptions) {
      const providerId = opts?.providerId ?? "google";
      const features = SEED_PROVIDER_FEATURES[providerId];
      return {
        id: `agent-${Date.now().toString(36)}`,
        serverId,
        workspaceId,
        title: opts?.title ?? "New Agent",
        status: "idle",
        providerId,
        modelId: opts?.modelId ?? "gemini-2.5-pro",
        thinkingOptionId: opts?.thinkingOptionId,
        speedOptionId: opts?.speedOptionId ?? "normal",
        fastMode: opts?.speedOptionId === "fast",
        features,
        featureValues: opts?.featureValues,
        profileId: opts?.profileId,
        modeId: opts?.modeId ?? "acceptEdits",
        unread: false,
        subagents: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    },
    async forkAgent(agentId) {
      return {
        id: `${agentId}-fork-${Date.now().toString(36)}`,
        serverId,
        workspaceId: "wks-foundation",
        title: "Forked Agent",
        status: "idle",
        providerId: "google",
        modelId: "gemini-2.5-pro",
        modeId: "acceptEdits",
        unread: false,
        subagents: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    },
    async renameAgent() {},
    async archiveAgent() {},
    async reloadAgent() {},
    async sendPrompt(_agentId: string, _payload: SendPromptPayload) {},
    async cancelAgent() {},
    async rewindAgent() {},
    async loadOlderStream() {},
    async exportTimeline(agentId, options): Promise<TimelineExportResult> {
      const ext = options.format === "html" ? "html" : "md";
      const mimeType = options.format === "html" ? "text/html" : "text/markdown";
      const content =
        options.format === "html"
          ? `<!doctype html><html><body><h1>Agent ${agentId}</h1><p>Scope: ${options.scope}</p></body></html>`
          : `# Agent ${agentId}\n\n_Scope: ${options.scope}_\n`;
      return {
        format: options.format,
        scope: options.scope,
        fileName: `${agentId}-${options.scope}.${ext}`,
        mimeType,
        content,
        size: content.length,
        entries: 0,
      };
    },
    async cancelTimelineExport() {},
    async listAgentHistory() {
      return { entries: [], hasMore: false };
    },
    async editQueuedMessage() {},
    async steerQueuedMessage() {},
    async removeQueuedMessage() {},
    async respondPermission() {},
    async checkPermissionStatus(): Promise<PermissionStatusCheck> {
      return "resolved";
    },
    async setAgentMode() {},
    async setAgentModel() {},
    async setAgentSpeed() {},
    async setAgentFeature() {},
    async listProviderFeatures(draft: ProviderFeatureDraft): Promise<readonly AgentFeature[]> {
      const base = SEED_PROVIDER_FEATURES[draft.providerId] ?? [];
      if (!draft.featureValues) return base;
      return base.map((feature) => {
        const override = draft.featureValues?.[feature.id];
        if (feature.type === "toggle" && typeof override === "boolean") {
          return { ...feature, value: override };
        }
        if (feature.type === "select" && (typeof override === "string" || override === null)) {
          return { ...feature, value: override };
        }
        return feature;
      });
    },
    async startBtw() {
      return `btw-${Date.now().toString(36)}`;
    },
    async cancelBtw() {},
    async guideSubagent() {},
    async stopSubagent() {},
    async detachSubagent() {},
    async archiveSubagent() {},
    async addProject(rootPath, opts): Promise<ProjectDescriptor> {
      const clean = rootPath.replace(/\/+$/, "");
      const derivedName = clean.split("/").filter(Boolean).pop() ?? "Project";
      return {
        id: `proj-${Date.now().toString(36)}`,
        serverId,
        name: opts?.name?.trim() || derivedName,
        rootPath: clean || rootPath,
        defaultBranch: "main",
      };
    },
    async createWorkspace() {
      return { workspaceId: `wks-${Date.now().toString(36)}` };
    },
    async probeCheckout() {
      return { worktree: true, copies: false };
    },
    async removeProject() {},
    async editSuperMember() {},
    async inspectWorkspaceRecovery() {
      return { status: "unarchive" };
    },
    async listImportableSessions(opts): Promise<ImportableSessionList> {
      const query = opts?.query?.trim().toLowerCase() ?? "";
      const providers = opts?.providerIds;
      const samples = [
        {
          providerId: "anthropic",
          providerLabel: "Claude Code",
          providerHandleId: "claude-sess-01",
          sessionId: "claude-sess-01",
          cwd: opts?.cwd ?? "/workspace/ait-nsh",
          title: "Refactor dock persistence & tunnel errors",
          lastPrompt: "Make sure remote localhost errors never fall back locally",
          updatedAt: NOW - 15 * 60_000,
          messageCount: 14,
        },
        {
          providerId: "openai",
          providerLabel: "Codex",
          providerHandleId: "codex-sess-02",
          sessionId: "codex-sess-02",
          cwd: opts?.cwd ?? "/workspace/ait-nsh",
          title: "Implement ait-wire binary chunking",
          lastPrompt: "Verify 0x30 chunk reassembly roundtrips",
          updatedAt: NOW - 90 * 60_000,
          messageCount: 8,
        },
      ];
      const entries = samples.filter((entry) => {
        if (providers && providers.length > 0 && !providers.includes(entry.providerId)) {
          return false;
        }
        if (!query) return true;
        return `${entry.title} ${entry.lastPrompt ?? ""} ${entry.cwd}`
          .toLowerCase()
          .includes(query);
      });
      return { entries };
    },
    async importSession(request: ImportSessionRequest): Promise<Agent> {
      return {
        id: `agent-import-${Date.now().toString(36)}`,
        serverId,
        workspaceId: request.workspaceId ?? "wks-foundation",
        title: `Imported ${request.providerId} session`,
        status: "idle",
        providerId: request.providerId,
        modelId: request.providerId === "anthropic" ? "claude-sonnet-4-6" : "gemini-2.5-pro",
        modeId: "review",
        unread: false,
        subagents: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    },
    async getDiff() {
      return { patch: "", files: [] };
    },
    async getTurnDiff() {
      return { patch: "", files: [] };
    },
    async getCommitDiff() {
      return { patch: "", files: [] };
    },
    async discardChanges() {},
    async runGitAction() {},
    async searchForge(_workspaceId, query, opts) {
      const q = query.trim().toLowerCase();
      return MOCK_FORGE_ITEMS.filter((item) => {
        if (opts?.kinds && opts.kinds.length > 0 && !opts.kinds.includes(item.kind)) return false;
        if (!q) return true;
        return `#${item.number} ${item.title} ${item.labels.join(" ")}`
          .toLowerCase()
          .includes(q);
      }).slice(0, opts?.limit ?? 20);
    },
    async listDirectory() {
      return [];
    },
    async suggestPaths() {
      return [];
    },
    async readFile() {
      return { content: "", revision: "mock-rev-1", modifiedAt: Date.now() };
    },
    async writeFile() {
      return { revision: `mock-rev-${Date.now()}`, modifiedAt: Date.now() };
    },
    async createFileOrDir() {},
    async renamePath() {},
    async deletePath() {},
    async getWorkspaceNotepad(workspaceId) {
      return { directory: `/tmp/ait-notepads/${workspaceId}`, path: "notepad.md" };
    },
    terminals: (workspaceId) => terminals(workspaceId),
    async runWorkspaceScript() {},
    async refreshUsage() {},
    async saveSchedule(entry) {
      return entry;
    },
    async deleteSchedule() {},
    async runScheduleNow() {},
    async pauseSchedule() {
      return null;
    },
    async resumeSchedule() {
      return null;
    },
    async inspectSchedule() {
      return null;
    },
    async getScheduleLogs() {
      return [];
    },
  };
}

export function createMockDaemonClient(serverId = DEFAULT_HOST_ID): DaemonClientPort {
  return createBoundMockDaemonClient(serverId);
}

export function createCommandRegistry(): CommandRegistryPort {
  const commandsSig = signal<readonly CommandDescriptor[]>([]);
  const overridesSig = signal<Record<string, string>>({});

  return {
    register(command) {
      commandsSig.update((list) => [...list.filter((c) => c.id !== command.id), command]);
      return () => {
        commandsSig.update((list) => list.filter((c) => c.id !== command.id));
      };
    },
    list: () => commandsSig().filter((c) => (c.when ? c.when() : true)),
    search(query) {
      const q = query.trim().toLowerCase();
      const visible = this.list();
      if (!q) return visible;
      return visible.filter((c) => {
        const hay = [c.title, c.subtitle ?? "", c.category, ...(c.keywords ?? [])]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      });
    },
    async execute(commandId) {
      const cmd = commandsSig().find((c) => c.id === commandId);
      if (!cmd) return false;
      if (cmd.when && !cmd.when()) return false;
      await cmd.run();
      return true;
    },
    shortcutFor(commandId) {
      const override = overridesSig()[commandId];
      if (override !== undefined) return override || undefined;
      return commandsSig().find((c) => c.id === commandId)?.defaultShortcut;
    },
    setShortcutOverride(commandId, shortcut) {
      overridesSig.update((map) => {
        if (shortcut == null) {
          const next = { ...map };
          delete next[commandId];
          return next;
        }
        return { ...map, [commandId]: shortcut };
      });
    },
    resetShortcuts() {
      overridesSig.set({});
    },
  };
}

export function createPanelRegistry(): PanelRegistryPort {
  const map = new Map<WorkspaceTabKind, PanelRegistration>();
  return {
    register(registration) {
      map.set(registration.kind, registration as unknown as PanelRegistration);
    },
    get<K extends WorkspaceTabKind>(kind: K): PanelRegistration<K> | undefined {
      return map.get(kind) as PanelRegistration<K> | undefined;
    },
    list() {
      return Array.from(map.values());
    },
  };
}

// ============================================================================
// NSH Contexts (consumed by Shards A–F without prop-drilling)
// ============================================================================

export const AitStoreContext = context<AitStorePort>(createMockAitStore());
export const DaemonClientContext = context<DaemonClientPort>(createMockDaemonClient());
export const CommandRegistryContext = context<CommandRegistryPort>(createCommandRegistry());
export const PanelRegistryContext = context<PanelRegistryPort>(createPanelRegistry());
