import { batch, computed, context, signal } from "nsh";
import type { TerminalConnect, TerminalLink, TerminalSession } from "tyray-nsh-ui";

import type { CommandDescriptor, CommandRegistryPort } from "./commands";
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
import {
  type OpenWorkspacePanel,
  type PanelHostZone,
  type PanelRegistration,
  type PanelRegistryPort,
  type SheetStackEntry,
  type WorkspaceTabKind,
  type WorkspaceTabTarget,
  workspaceTabTargetKey,
} from "./panels";
import type { AgentStreamState, AitStorePort } from "./stores";
import type { DaemonClientPort, SendPromptPayload } from "./transport";

// ============================================================================
// Default Seed Data (in-memory demo fixtures for Wave 0/1 independent checks)
// ============================================================================

const NOW = Date.now();

const DEFAULT_SIDEBAR_PREFS: SidebarDisplayPrefs = {
  groupMode: "project",
  titleSource: "title",
  showBranch: true,
  showProject: false,
  showHost: false,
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
  toolDetailDensity: "overview",
  autoExpandReasoning: false,
  uiFontSize: 13,
  bodyFontSize: 14,
  codeFontSize: 13,
  readingMaxWidth: 820,
  terminalScrollback: 5000,
  experimentalFeatures: true,
  updateChannel: "stable",
  focusMode: false,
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
    id: "host-local",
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
  "host-local": {
    serverId: "host-local",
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
    },
  },
};

const SEED_PROJECTS: readonly ProjectDescriptor[] = [
  {
    id: "proj-ait-nsh",
    serverId: "host-local",
    name: "ait-nsh",
    rootPath: "/workspace/ait-nsh",
    pinned: true,
    defaultBranch: "ait-nsh",
  },
];

const SEED_LABELS: readonly WorkspaceLabel[] = [
  { id: "lbl-ui", name: "ui-foundation", colorToken: "chart-1" },
  { id: "lbl-native", name: "nsh-0.12", colorToken: "chart-2" },
];

const SEED_WORKSPACES: readonly WorkspaceDescriptor[] = [
  {
    id: "wks-foundation",
    serverId: "host-local",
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

const SEED_PROVIDERS: Record<string, readonly ProviderDescriptor[]> = {
  "host-local": [
    {
      id: "anthropic",
      name: "Anthropic",
      status: "available",
      enabled: true,
      authState: "authenticated",
      models: [
        {
          id: "claude-sonnet-4-6",
          providerId: "anthropic",
          label: "Claude Sonnet 4.6",
          contextWindow: 200_000,
          supportsVision: true,
          curated: true,
          thinkingOptions: [
            { id: "off", label: "Off" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
      ],
    },
    {
      id: "google",
      name: "Google Gemini",
      status: "available",
      enabled: true,
      authState: "authenticated",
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
        },
      ],
    },
  ],
};

const SEED_AGENTS: readonly Agent[] = [
  {
    id: "agent-foundation",
    serverId: "host-local",
    workspaceId: "wks-foundation",
    title: "UI Foundation Bootstrap",
    status: "idle",
    providerId: "google",
    modelId: "gemini-2.5-pro",
    thinkingOptionId: "high",
    modeId: "acceptEdits",
    unread: false,
    contextUsage: { usedTokens: 24_800, maxTokens: 1_000_000, percent: 2.5 },
    subagents: [],
    createdAt: NOW - 60_000,
    updatedAt: NOW,
  },
];

const SEED_STREAMS: Record<string, AgentStreamState> = {
  "agent-foundation": {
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
  "host-local": [
    {
      serverId: "host-local",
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
  const activeServerIdSig = signal<string | null>(SEED_HOSTS[0]?.id ?? null);

  const projectsSig = signal<readonly ProjectDescriptor[]>(SEED_PROJECTS);
  const labelsSig = signal<readonly WorkspaceLabel[]>(SEED_LABELS);
  const workspacesSig = signal<readonly WorkspaceDescriptor[]>(SEED_WORKSPACES);
  const activeWorkspaceIdSig = signal<string | null>(SEED_WORKSPACES[0]?.id ?? null);
  const sidebarPrefsSig = signal<SidebarDisplayPrefs>(DEFAULT_SIDEBAR_PREFS);

  const providersSig = signal<Record<string, readonly ProviderDescriptor[]>>(SEED_PROVIDERS);
  const agentsSig = signal<readonly Agent[]>(SEED_AGENTS);
  const streamsSig = signal<Record<string, AgentStreamState>>(SEED_STREAMS);
  const permissionsSig = signal<Record<string, readonly PermissionRequest[]>>({});
  const btwSig = signal<Record<string, readonly BtwSession[]>>({});
  const queuedSig = signal<Record<string, readonly QueuedMessageItem[]>>({});
  const attachmentsSig = signal<Record<string, readonly ComposerAttachment[]>>({});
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
    "wks-foundation": [
      {
        panelId: "panel-agent-foundation",
        serverId: "host-local",
        workspaceId: "wks-foundation",
        zone: "center",
        target: { kind: "agent", agentId: "agent-foundation" },
        title: "UI Foundation Bootstrap",
      },
    ],
  });
  const activePanelByWksSig = signal<Record<string, string | null>>({
    "wks-foundation": "panel-agent-foundation",
  });
  const sheetStackSig = signal<readonly SheetStackEntry[]>([]);

  const reviewDraftsSig = signal<Record<string, readonly ReviewCommentDraft[]>>({});
  const scriptsSig = signal<Record<string, readonly WorkspaceScriptDescriptor[]>>({});
  const terminalProfilesSig = signal<Record<string, readonly TerminalProfile[]>>({
    "host-local": [{ id: "term-default", name: "Default Shell" }],
  });
  const usageSig = signal<Record<string, readonly UsageReport[]>>(SEED_USAGE);
  const schedulesSig = signal<readonly ScheduleEntry[]>([]);
  const settingsSig = signal<AppSettings>(DEFAULT_APP_SETTINGS);

  const activeWorkspace = computed(() => {
    const id = activeWorkspaceIdSig();
    return workspacesSig().find((w) => w.id === id);
  });

  const emptyStream: AgentStreamState = { tail: [], head: [], hasOlder: false };

  return {
    hosts: () => hostsSig(),
    hostSnapshot: (serverId) => snapshotsSig()[serverId],
    activeServerId: () => activeServerIdSig(),
    selectHost(serverId) {
      activeServerIdSig.set(serverId);
    },
    upsertHost(host, snapshot) {
      batch(() => {
        hostsSig.update((list) => [...list.filter((h) => h.id !== host.id), host]);
        if (snapshot) {
          snapshotsSig.update((map) => ({ ...map, [host.id]: snapshot }));
        }
      });
    },
    removeHost(serverId) {
      batch(() => {
        hostsSig.update((list) => list.filter((h) => h.id !== serverId));
        if (activeServerIdSig() === serverId) {
          activeServerIdSig.set(hostsSig()[0]?.id ?? null);
        }
      });
    },

    projects: (serverId) => {
      const list = projectsSig();
      return serverId ? list.filter((p) => p.serverId === serverId) : list;
    },
    labels: () => labelsSig(),
    workspaces: () => workspacesSig(),
    activeWorkspaceId: () => activeWorkspaceIdSig(),
    activeWorkspace: () => activeWorkspace(),
    sidebarPrefs: () => sidebarPrefsSig(),
    selectWorkspace(serverId, workspaceId) {
      batch(() => {
        activeServerIdSig.set(serverId);
        activeWorkspaceIdSig.set(workspaceId);
        workspacesSig.update((list) =>
          list.map((w) => (w.id === workspaceId && w.unread ? { ...w, unread: false } : w)),
        );
      });
    },
    updateSidebarPrefs(patch) {
      sidebarPrefsSig.update((prev) => ({ ...prev, ...patch }));
    },
    toggleWorkspacePin(workspaceId) {
      workspacesSig.update((list) =>
        list.map((w) => (w.id === workspaceId ? { ...w, pinned: !w.pinned } : w)),
      );
    },
    markWorkspaceRead(workspaceId, unread) {
      workspacesSig.update((list) =>
        list.map((w) => (w.id === workspaceId ? { ...w, unread } : w)),
      );
    },
    renameWorkspace(workspaceId, title) {
      workspacesSig.update((list) =>
        list.map((w) => (w.id === workspaceId ? { ...w, title } : w)),
      );
    },
    archiveWorkspace(workspaceId) {
      workspacesSig.update((list) =>
        list.map((w) => (w.id === workspaceId ? { ...w, archived: true } : w)),
      );
    },
    restoreWorkspace(workspaceId) {
      workspacesSig.update((list) =>
        list.map((w) => (w.id === workspaceId ? { ...w, archived: false } : w)),
      );
    },

    providers: (serverId) => providersSig()[serverId] ?? [],
    agentModes: () => DEFAULT_AGENT_MODES,

    agentsForWorkspace: (workspaceId) =>
      agentsSig().filter((a) => a.workspaceId === workspaceId && a.status !== "archived"),
    agentById: (agentId) => agentsSig().find((a) => a.id === agentId),
    streamForAgent: (agentId) => streamsSig()[agentId] ?? emptyStream,
    pendingPermissions: (agentId) => permissionsSig()[agentId] ?? [],
    btwSessions: (agentId) => btwSig()[agentId] ?? [],
    slashCommands: () => SEED_SLASH_COMMANDS,

    queuedMessages: (agentId) => queuedSig()[agentId] ?? [],
    composerAttachments: (agentOrDraftId) => attachmentsSig()[agentOrDraftId] ?? [],
    addComposerAttachment(agentOrDraftId, attachment) {
      attachmentsSig.update((map) => ({
        ...map,
        [agentOrDraftId]: [...(map[agentOrDraftId] ?? []), attachment],
      }));
    },
    removeComposerAttachment(agentOrDraftId, attachmentId) {
      attachmentsSig.update((map) => ({
        ...map,
        [agentOrDraftId]: (map[agentOrDraftId] ?? []).filter((a) => a.id !== attachmentId),
      }));
    },
    clearComposerAttachments(agentOrDraftId) {
      attachmentsSig.update((map) => ({ ...map, [agentOrDraftId]: [] }));
    },
    dictationState: () => dictationSig(),
    realtimeVoiceState: () => realtimeVoiceSig(),

    openPanels: (workspaceId) => openPanelsSig()[workspaceId] ?? [],
    activePanelId: (workspaceId) => activePanelByWksSig()[workspaceId] ?? null,
    sheetStack: () => sheetStackSig(),
    openWorkspaceTarget(target, zone = "center") {
      const workspaceId = activeWorkspaceIdSig();
      const serverId = activeServerIdSig();
      if (!workspaceId || !serverId) return;
      const key = workspaceTabTargetKey(target);
      const panelId = `panel-${key}`;
      batch(() => {
        openPanelsSig.update((map) => {
          const existing = map[workspaceId] ?? [];
          if (existing.some((p) => p.panelId === panelId)) return map;
          return {
            ...map,
            [workspaceId]: [...existing, { panelId, serverId, workspaceId, zone, target }],
          };
        });
        activePanelByWksSig.update((map) => ({ ...map, [workspaceId]: panelId }));
      });
    },
    closeWorkspacePanel(workspaceId, panelId) {
      batch(() => {
        openPanelsSig.update((map) => ({
          ...map,
          [workspaceId]: (map[workspaceId] ?? []).filter((p) => p.panelId !== panelId),
        }));
        const remaining = openPanelsSig()[workspaceId] ?? [];
        if (activePanelByWksSig()[workspaceId] === panelId) {
          activePanelByWksSig.update((map) => ({
            ...map,
            [workspaceId]: remaining[remaining.length - 1]?.panelId ?? null,
          }));
        }
      });
    },
    selectWorkspacePanel(workspaceId, panelId) {
      activePanelByWksSig.update((map) => ({ ...map, [workspaceId]: panelId }));
    },
    pushCompactSheet(entry) {
      sheetStackSig.update((stack) => [...stack, { ...entry, id: `sheet-${Date.now()}` }]);
    },
    popCompactSheet() {
      sheetStackSig.update((stack) => stack.slice(0, -1));
    },
    openSettings(section, serverId) {
      this.openWorkspaceTarget({ kind: "settings", section, serverId }, "center");
    },

    reviewCommentDrafts: (workspaceId) => reviewDraftsSig()[workspaceId] ?? [],
    addReviewCommentDraft(workspaceId, draft) {
      reviewDraftsSig.update((map) => ({
        ...map,
        [workspaceId]: [...(map[workspaceId] ?? []), draft],
      }));
    },
    removeReviewCommentDraft(workspaceId, draftId) {
      reviewDraftsSig.update((map) => ({
        ...map,
        [workspaceId]: (map[workspaceId] ?? []).filter((d) => d.id !== draftId),
      }));
    },
    clearReviewCommentDrafts(workspaceId) {
      reviewDraftsSig.update((map) => ({ ...map, [workspaceId]: [] }));
    },
    workspaceScripts: (workspaceId) => scriptsSig()[workspaceId] ?? [],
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
      settingsSig.update((prev) => ({ ...prev, ...patch }));
    },
  };
}

// ============================================================================
// Mock Daemon Client, Command Registry & Panel Registry Factories
// ============================================================================

export function createMockDaemonClient(): DaemonClientPort {
  const createStubConnect = (workspaceId: string, terminalId: string): TerminalConnect => {
    return (link: TerminalLink): TerminalSession => {
      link.write(`\r\n[Ait NSH mock terminal ${terminalId} @ ${workspaceId}]\r\n$ `);
      return {
        write(data: string) {
          link.write(data === "\r" ? "\r\n$ " : data);
        },
        resize() {},
        close() {
          link.exit();
        },
      };
    };
  };

  return {
    async createAgent(workspaceId, opts) {
      return {
        id: `agent-${Date.now()}`,
        serverId: "host-local",
        workspaceId,
        title: opts?.title ?? "New Agent",
        status: "idle",
        providerId: opts?.providerId ?? "google",
        modelId: opts?.modelId ?? "gemini-2.5-pro",
        modeId: "acceptEdits",
        unread: false,
        subagents: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    },
    async forkAgent(agentId) {
      return {
        id: `${agentId}-fork-${Date.now()}`,
        serverId: "host-local",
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
    async editQueuedMessage() {},
    async steerQueuedMessage() {},
    async removeQueuedMessage() {},
    async respondPermission() {},
    async setAgentMode() {},
    async setAgentModel() {},
    async startBtw() {
      return `btw-${Date.now()}`;
    },
    async cancelBtw() {},
    async guideSubagent() {},
    async stopSubagent() {},
    async detachSubagent() {},
    async archiveSubagent() {},
    async createWorkspace() {
      return { workspaceId: `wks-${Date.now()}` };
    },
    async inspectWorkspaceRecovery() {
      return { status: "unarchive" };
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
    createTerminalConnect(workspaceId, terminalId) {
      return createStubConnect(workspaceId, terminalId);
    },
    async runWorkspaceScript() {},
    async refreshUsage() {},
    async saveSchedule(entry) {
      return entry;
    },
    async deleteSchedule() {},
    async runScheduleNow() {},
  };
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
