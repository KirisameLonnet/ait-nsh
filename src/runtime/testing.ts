// A core that records instead of connecting, and a drive over every action that sends a request.
// The tests read the recorded parameters; `scripts/check-wire.mjs` holds them to the protocol's
// schemas. Nothing here may import a module of the app at run time: the script loads it in Node.

import type { TreeSnapshot } from "ait-client-core";

import type { ScheduleEntry } from "../contracts/models";
import type { AitStorePort } from "../contracts/stores";
import type { DaemonClientPort } from "../contracts/transport";
import type { BotPort } from "../panels/bots/port";
import type { HostSettingsPort } from "../contracts/host-settings";
import type { AgentProfilesPort } from "../settings/agent-profiles-port";
import type { AgentSkillsPort } from "../settings/agent-skills-port";
import type { ProvidersPort } from "../settings/providers-port";
import type { AgentStatisticsPort } from "../usage/agent-statistics-port";
import type { GitPort } from "../panels/diff/git-port";
import type { PullRequestPort } from "../panels/diff/pr-port";
import type { WorkspaceSetupPort } from "../panels/setup/port";
import type { ProjectSettingsPort } from "../settings/project-port";
import type { ProjectCreatePort } from "../sidebar/project-create-port";
import type { ImportSessionPreviewPort } from "../sidebar/import-preview-port";
import type { FileDownloadPort } from "../desktop/downloads";
import type { FileWatchPort } from "../panels/files/watch-port";
import type { TerminalRenamePort } from "../panels/terminal/rename-port";
import type { SharingPort } from "../sharing/port";
import type { CorePort } from "./host";

export interface Sent {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

const workspaceView = {
  key: "s1/w1",
  serverId: "s1",
  workspaceId: "w1",
  projectId: "p1",
  projectName: "demo",
  name: "main",
  title: null,
  directory: "/repo",
  kind: "local_checkout" as const,
  status: "done" as const,
  labels: ["urgent"],
  pinned: false,
  archiving: false,
  readOnly: false,
  additions: null,
  deletions: null,
  activityAtMs: 1,
  wire: {},
};

export const agentView = {
  key: "s1/a1",
  serverId: "s1",
  agentId: "a1",
  workspaceId: "w1",
  parentAgentId: null,
  provider: "codex",
  model: "m1",
  modeId: "auto",
  thinkingOptionId: null,
  cwd: "/repo",
  title: "Agent",
  status: "idle" as const,
  turnStartedAtMs: null,
  pendingPermissions: 0,
  queued: 0,
  requiresAttention: false,
  archived: false,
  usage: null,
  lastError: null,
  updatedAtMs: 1,
  wire: {},
};

export const sampleTree: TreeSnapshot = {
  revision: 1,
  projects: [{ key: "s1/p1", serverId: "s1", projectId: "p1", name: "demo", rootPath: "/repo", wire: {} }],
  workspaces: [workspaceView],
  agents: [agentView],
  listed: [],
};

const ANSWERS: Record<string, unknown> = {
  "provider.snapshot.get.request": { entries: [{ provider: "codex", status: "ready" }] },
  "workspace.create.request": { workspace: { id: "w2", workspaceDirectory: "/repo-w2" } },
  "terminal.create.request": { terminal: { id: "term-1" } },
  "terminal.rename.request": { success: true, error: null },
  "provider.sessions.preview.get.request": {
    providerId: "claude-code",
    providerHandleId: "h1",
    cwd: "/repo",
    title: "Preview",
    lastActivityAt: "2026-01-01T00:00:00.000Z",
    active: false,
    entries: [],
    olderCursor: null,
    hasOlder: false,
  },
  "agent.fork_context.request": {
    attachment: { type: "text", mimeType: "text/plain", text: "history" },
  },
  "agent.side_question.ask.request": { receipt: "accepted", recordId: "r1" },
  "project.add.request": { project: { projectId: "p2", projectDisplayName: "other", projectRootPath: "/other" } },
  "checkout.status.get.request": { isGit: true, branchStatus: { headSha: "abc" } },
  "checkout.commits.list.request": { commits: [{ sha: "abc", shortSha: "a", files: [{ path: "a.txt" }] }] },
  "fs.file.write.request": { result: { status: "written", modifiedAt: "2026-01-01T00:00:00.000Z" } },
  "bot.get.request": {
    bot: { workspaceId: "w1", execution: { provider: "codex" }, state: { kind: "active" }, builtinChannelId: "c" },
  },
  "bot.setup.request": { bot: { workspaceId: "w1", execution: {}, state: { kind: "active" } } },
  "bot.update.request": { bot: { workspaceId: "w1", execution: {}, state: { kind: "active" } } },
  "bot.pause.request": { bot: { workspaceId: "w1", execution: {}, state: { kind: "paused" } } },
  "bot.resume.request": { bot: { workspaceId: "w1", execution: {}, state: { kind: "active" } } },
  "bot.conversation.open.request": { conversation: { id: "0b9c2f3e-9f57-4a53-9d5e-3b9a1c6f2a10" } },
  "bot.channel.list.request": {
    channels: [
      {
        id: "7d9c2f3e-9f57-4a53-9d5e-3b9a1c6f2a10",
        enabled: true,
        config: {
          kind: "github",
          appId: "1",
          privateKeyRef: "k",
          webhookSecretRef: "s",
          installationId: "2",
          mention: "ait",
          repositories: [{ fullName: "o/r", projectId: "p1", allowedSenders: [] }],
        },
      },
    ],
  },
  "workspace.label.list.request": { labels: [{ name: "urgent", color: "red" }] },
  "daemon.config.get.request": {
    config: {
      agentProfiles: [{ id: "one", name: "One", provider: "codex" }],
      providers: { codex: { modelPresets: [{ name: "fast", model: "m1" }] } },
    },
  },
  "agent.timeline.export.request": {
    agentId: "a1",
    format: "markdown",
    scope: "conversation",
    source: "persisted_timeline",
    token: "tok-exp",
    fileName: "a1.md",
    mimeType: "text/markdown",
    size: 12,
    entries: 2,
    expiresAt: "2030-01-01T00:00:00.000Z",
  },
  "agent.timeline.list_prompts.request": {
    agentId: "a1",
    epoch: "epoch-1",
    prompts: [{ seq: 1, timestamp: "2026-01-01T00:00:00.000Z", preview: "hi" }],
    error: null,
  },
  "agent.history.get.request": {
    entries: [],
    pageInfo: { hasMore: false, nextCursor: null, prevCursor: null },
  },
  "project.rename.request": { projectId: "p1", accepted: true, customName: "Renamed", error: null },
  "project.icon.get.request": { projectId: "p1", icon: { data: "AA==", mimeType: "image/png" }, error: null },
  "project.icon.set.request": { projectId: "p1", accepted: true, error: null },
  "project.config.read.request": { repoRoot: "/repo", ok: true, config: {}, revision: { mtimeMs: 1, size: 2 } },
  "project.config.write.request": { repoRoot: "/repo", ok: true, config: {}, revision: { mtimeMs: 2, size: 2 } },
  "checkout.branch.suggestions.request": { branches: ["main", "feat/a"], error: null },
  "checkout.branch.validate.request": { exists: true, resolvedRef: "refs/heads/main", isRemote: false, error: null },
  "checkout.branch.switch.request": { cwd: "/repo", success: true, branch: "feat/a", source: "local", error: null },
  "checkout.set_base.request": { cwd: "/repo", success: true, error: null },
  "checkout.rename_branch.request": { cwd: "/repo", success: true, currentBranch: "feat/b", error: null },
  "checkout.stash.list.request": { cwd: "/repo", entries: [], error: null },
  "checkout.stash.save.request": { cwd: "/repo", success: true, error: null },
  "checkout.stash.pop.request": { cwd: "/repo", success: true, error: null },
  "checkout.merge_from_base.request": { cwd: "/repo", success: true, error: null },
  "checkout.refresh.request": { cwd: "/repo", success: true, error: null },
  "workspace.github.search_repositories.request": {
    status: "success",
    repositories: [],
    available: true,
    error: null,
  },
  "project.github.clone.request": {
    repo: "owner/repo",
    checkoutPath: "/repos/repo",
    project: { projectId: "p3", projectDisplayName: "repo", projectRootPath: "/repos/repo" },
    error: null,
  },
  "project.create_directory.request": {
    directoryPath: "/repos/newdir",
    project: { projectId: "p4", projectDisplayName: "newdir", projectRootPath: "/repos/newdir" },
    error: null,
    errorCode: null,
  },
  "checkout.pr.status.request": {
    cwd: "/repo",
    status: {
      forge: "github",
      number: 42,
      url: "https://github.com/example/repo/pull/42",
      title: "Add feature",
      state: "open",
      baseRefName: "main",
      headRefName: "feat/add",
      isMerged: false,
      isDraft: false,
      mergeable: "MERGEABLE",
      checks: [],
      repoOwner: "example",
      repoName: "repo",
    },
    githubFeaturesEnabled: true,
    error: null,
  },
  "checkout.pr.timeline.request": {
    cwd: "/repo",
    prNumber: 42,
    items: [],
    truncated: false,
    error: null,
  },
  "checkout.forge.get_check_details.request": {
    cwd: "/repo",
    success: true,
    details: { checkRunId: 101, name: "ci", status: "completed", conclusion: "success" },
    error: null,
  },
  "checkout.pr.update.request": { cwd: "/repo", success: true, error: null },
  "checkout.github.set_auto_merge.request": { cwd: "/repo", success: true, error: null },
  "checkout.forge.set_auto_merge.request": { cwd: "/repo", success: true, error: null },
  "workspace.setup.status.request": { workspaceId: "w1", snapshot: null },
  "workspace.setup.summary.request": { workspaceId: "w1", summary: null },
  "workspace.setup.run.request": { workspaceId: "w1", started: true, error: null },
  "workspace.worktree.list.request": { worktrees: [], error: null },
  "workspace.worktree.create.request": {
    workspace: { id: "w3", workspaceDirectory: "/repo-wt" },
    error: null,
    setupTerminalId: null,
  },
  "workspace.worktree.archive.request": { success: true, error: null },
  "share.list.request": { shares: [], groups: [], verifiedClients: true, timelineVisits: [], recentDevices: [] },
  "share.groups.list.request": { groups: [] },
  "share.set.request": {
    share: {
      settingId: "00000000-0000-4000-8000-000000000010",
      shareId: "00000000-0000-4000-8000-000000000011",
      resourceKind: "workspace",
      resourceKey: "w1",
      permission: "viewer",
      audience: "people",
      recipients: [],
      state: "accepted",
      missingRecipients: [],
    },
  },
  "share.remove.request": {
    resourceKind: "workspace",
    resourceKey: "w1",
    removed: true,
  },
  "share.task.list.request": { tasks: [] },
  "share.task.submit.request": { id: "task-1" },
  "agent.config.apply.request": { accepted: true },
  "agent.model_preset.context.request": {
    agentId: "a1",
    provider: "codex",
    presets: [{ name: "fast", model: "m1", source: "ait", editable: true }],
    selectedModelPreset: { name: "fast", source: "ait" },
    selectedAvailable: true,
    error: null,
  },
  "agent.model_preset.select.request": { accepted: true },
  "provider.presets.list.request": {
    provider: "codex",
    presets: [{ name: "fast", model: "m1", source: "ait", editable: true }],
    error: null,
  },
  "provider.presets.save.request": { provider: "codex", saved: "fast", error: null },
};

/** A core whose Host answers from a table and keeps every request. */
export function recordingCore() {
  const sent: Sent[] = [];
  const calls: string[] = [];
  const record = async (method: string, params: unknown) => {
    sent.push({ method, params: params as Record<string, unknown> });
    return ANSWERS[method] ?? {};
  };
  const note = (name: string) => () => {
    calls.push(name);
    return Promise.resolve();
  };
  const session = {
    timeline: () => ({
      revision: 1,
      epoch: "epoch-1",
      phase: "ready" as const,
      hasOlder: false,
      loadingOlder: false,
      hasNewer: false,
      error: null,
      rows: [
        {
          id: "row1",
          lane: "tail" as const,
          turnId: "t1",
          seq: 1,
          atMs: 1,
          body: { kind: "user_message" as const, text: "hi", messageId: "msg1" },
        },
      ],
    }),
    onTimeline: () => () => {},
    revealPrompt: (epoch: string, seq: number) => {
      calls.push(`revealPrompt:${epoch}:${seq}`);
      return Promise.resolve("row1");
    },
    screen: () => ({
      agent: null,
      queue: { owner: "host" as const, items: [], error: null },
      permissions: [{ requestId: "perm", actions: [{ id: "yes", behavior: "allow" }] }],
    }),
    onScreen: () => () => {},
    question: () => ({ view: () => ({ questions: [{ name: "q", options: [{}, {}] }] }) }),
    composer: () => ({
      attach: () => "att",
      detach: () => {},
      setText: (text: string) => calls.push(`setText:${text}`),
      submit: (behavior?: string) => note(`submit:${behavior}`)(),
    }),
    stop: note("stop"),
    rewind: (messageId: string, mode: string) => note(`rewind:${messageId}:${mode}`)(),
    beginQueueEdit: note("beginQueueEdit"),
    setQueueEdit: note("setQueueEdit"),
    endQueueEdit: note("endQueueEdit"),
    steerQueued: note("steerQueued"),
    withdrawQueued: note("withdrawQueued"),
    answerPermission: (id: string, action: string) => note(`answerPermission:${id}:${action}`)(),
    dismissQuestion: (id: string) => note(`dismissQuestion:${id}`)(),
    answerQuestion: (_id: string, answers: unknown) => note(`answerQuestion:${JSON.stringify(answers)}`)(),
    checkPermission: note("checkPermission"),
    dispose: () => {},
  };
  const host = {
    request: record,
    createAgent: async (params: unknown) => {
      await record("agent.create.request", params);
      return { ...agentView, key: "s1/a2", agentId: "a2" };
    },
    readFile: async (params: unknown) => {
      await record("fs.explorer.request", params);
      return {
        mime: "text/plain",
        size: 1,
        encoding: "utf-8" as const,
        revision: "r1",
        modifiedAt: "2026-01-01T00:00:00.000Z",
        fileName: null,
        bytes: new TextEncoder().encode("hello"),
      };
    },
    upload: async () => ({ file: { type: "uploaded_file" } }),
    downloadArtifact: async () => ({ path: "/tmp/export.md", size: 12 }),
    cancelDownload: () => {},
    supports: () => true,
    implements: () => true,
    subscribe: (method: string, params: unknown) => {
      void record(method, params);
      return () => {};
    },
    onEvent: () => () => {},
    agent: () => session,
    terminal: () => ({ onText: () => () => {}, onChange: () => () => {}, resize: () => {}, write: () => {} }),
  };
  const core = {
    start: async () => {},
    fileTarget: (cwd: string, path: string) => ({ cwd, path }),
    hosts: () => [
      { serverId: "s1", label: "one", status: "online", connections: [], features: [], isLocal: true, error: null },
    ],
    onHosts: () => () => {},
    addHost: async () => ({ serverId: "s1" }),
    renameHost: async () => {},
    removeHost: async () => {},
    host: () => host,
    tree: () => sampleTree,
    onTree: () => () => {},
    setPreferences: () => {},
    setPresence: () => {},
  } as unknown as CorePort;
  return { core, sent, calls };
}

const schedule: ScheduleEntry = {
  id: "new",
  serverId: "s1",
  workspaceId: "s1/w1",
  name: "Nightly",
  prompt: "Run the tests",
  status: "upcoming",
  cadence: { kind: "every", intervalMinutes: 60 },
  providerId: "codex",
};

/** Calls every method of the port; returns the names it called. */
export async function exerciseDaemon(client: DaemonClientPort): Promise<Set<string>> {
  const used = new Set<string>();
  const port = new Proxy(client, {
    get(target, name) {
      used.add(String(name));
      return Reflect.get(target, name) as unknown;
    },
  });
  const w = "s1/w1";
  const a = "s1/a1";
  port.forServer("s1");
  await port.createAgent(w, {
    modelId: "m1",
    modeId: "auto",
    speedOptionId: "fast",
    title: "T",
    modelPreset: {
      name: "fast",
      source: "ait",
      baseFeatureValues: {},
      baseThinkingOptionId: null,
    },
  });
  await port.forkAgent(a, { turnId: "t1" });
  await port.forkAgent(a, { newWorkspace: true });
  await port.renameAgent(a, "Name");
  await port.archiveAgent(a);
  await port.reloadAgent(a);
  await port.sendPrompt(a, {
    text: "hi",
    mode: "queue",
    attachments: [{ id: "q", kind: "quote", sourceLabel: "Agent", text: "quoted" }],
  });
  await port.cancelAgent(a, { keepQueue: true });
  await port.rewindAgent(a, "t1", "both");
  await port.loadOlderStream(a);
  await port.listAgentTimelinePrompts?.(a);
  await port.jumpToTimelinePrompt?.(a, { epoch: "epoch-1", seq: 1 });
  await port.exportTimeline(a, { format: "markdown", scope: "conversation" });
  await port.cancelTimelineExport?.(a, "tok-exp", "dl-1");
  await port.listAgentHistory?.({ serverId: "s1", search: "hi", limit: 20 });
  await port.editQueuedMessage(a, "m", "text");
  await port.steerQueuedMessage(a, "m");
  await port.removeQueuedMessage(a, "m");
  await port.respondPermission(a, "perm", { actionId: "yes" });
  await port.respondPermission(a, "perm", { decision: "allow", answers: {}, dismissedEmpty: true });
  await port.respondPermission(a, "perm", { decision: "allow", answers: { "0": ["1", "else"] } });
  await port.respondPermission(a, "perm", { decision: "allow" });
  await port.checkPermissionStatus(a, "perm");
  await port.setAgentMode(a, "auto");
  await port.setAgentModel(a, "codex", "m2", "high");
  await port.setAgentSpeed(a, "fast");
  await port.setAgentFeature(a, "plan", true);
  await port.applyAgentConfig?.(a, { modelId: "m2", thinkingOptionId: null });
  await port.getAgentModelPresetContext?.(a);
  await port.selectAgentModelPreset?.(a, { name: "fast", source: "ait" });
  await port.listProviderPresets?.("s1", "codex", "/repo");
  await port.saveProviderPreset?.("s1", "codex", { name: "fast", model: "m1", thinkingOptionId: "high" }, { cwd: "/repo" });
  await port.listProviderFeatures({ providerId: "codex", cwd: "/repo" });
  await port.startBtw(a, "why?");
  await port.cancelBtw(a, "r1");
  await port.guideSubagent(a, "s1/a2", "go on");
  await port.stopSubagent(a, "s1/a2");
  await port.detachSubagent(a, "s1/a2");
  await port.archiveSubagent(a, "s1/a2");
  await port.addProject("/other");
  await port.createWorkspace({ serverId: "s1", projectId: "s1/p1", isolation: "local", title: "T" });
  await port.createWorkspace({ serverId: "s1", projectId: "s1/p1", isolation: "sandboxed-worktree", baseBranch: "main" });
  await port.createWorkspace({ serverId: "s1", projectId: "s1/p1", isolation: "readonly", initialPrompt: "go" });
  await port.createWorkspace({ serverId: "s1", projectId: "s1/p1", isolation: "super-workspace", superProjectIds: ["s1/p1"] });
  await port.probeCheckout("s1", "/repo");
  await port.removeProject("s1", "s1/p1");
  await port.editSuperMember(w, "add", "s1/p1");
  await port.editSuperMember(w, "remove", "s1/p1");
  await port.inspectWorkspaceRecovery(w);
  await port.listImportableSessions({ cwd: "/repo", providerIds: ["codex"], limit: 5 });
  await port.importSession({ providerId: "codex", providerHandleId: "h", workspaceId: w });
  await port.getDiff(w, "base", { baseRef: "main", ignoreWhitespace: true });
  const stop = port.watchDiff?.(w, () => {});
  await settle();
  stop?.();
  await port.getTurnDiff(w, "t1", undefined, a);
  await port.getCommitDiff(w, "abc");
  await port.discardChanges(w, ["a.txt"]);
  for (const action of ["commit", "pull", "push", "rebase", "create_pr", "merge_pr", "auto_merge_pr"] as const) {
    await port.runGitAction(w, action);
  }
  await port.runGitAction(w, "merge_branch", { strategy: "squash", baseRef: "main" });
  await port.runGitAction(w, "reset_workspace", { initialBranch: "main" });
  await port.searchForge(w, "bug", { kinds: ["issue"], state: "open", limit: 5 });
  await port.searchForgeByCwd?.("s1", "/repo", "bug", { kinds: ["change_request"], state: "open", limit: 5 });
  await port.suggestBranches?.("s1", "/repo", "ma", 5);
  await port.suggestHostDirectories?.("s1", "/re", 5);
  await port.listDirectory(w, "");
  await port.suggestPaths(w, "a");
  await port.readFile(w, "a.txt");
  await port.writeFile(w, "a.txt", "new", "r1");
  await port.createFileOrDir(w, "dir/new.txt", false);
  await port.renamePath(w, "dir/new.txt", "dir/other.txt");
  await port.deletePath(w, "dir/other.txt");
  await port.getWorkspaceNotepad(w);
  await port.terminals(w).create();
  await port.runWorkspaceScript(w, "dev", "restart");
  await port.refreshUsage("s1", "codex");
  await port.refreshProvider?.("s1", "codex");
  await port.saveSchedule(schedule);
  await port.saveSchedule({
    ...schedule,
    id: "s1/sch1",
    status: "paused",
    cadence: { kind: "cron", expression: "0 1 * * *", timezone: "UTC" },
    archiveOnFinish: true,
    thinkingOptionId: "high",
    modeId: "auto",
    maxRuns: 5,
    startAt: "2030-01-01T09:00:00Z",
    expiresAt: "2030-12-31T09:00:00Z",
  });
  await port.saveSchedule({
    ...schedule,
    cadence: { kind: "once", at: "2030-01-02T09:00:00Z" },
    targetType: "new-agent",
    archiveOnFinish: false,
    thinkingOptionId: "medium",
    modeId: "review",
    quotaFailureId: "22222222-2222-4222-8222-222222222222",
  });
  await port.deleteSchedule("s1", "s1/sch1");
  await port.runScheduleNow("s1", "s1/sch1");
  await port.pauseSchedule?.("s1", "s1/sch1");
  await port.resumeSchedule?.("s1", "s1/sch1");
  await port.inspectSchedule?.("s1", "s1/sch1");
  await port.getScheduleLogs?.("s1", "s1/sch1");
  return used;
}

/** Waits for what reads started: loads run in microtasks. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 50; round += 1) await Promise.resolve();
}

/** Every store member that asks or changes a Host. */
export async function exerciseStore(store: AitStorePort): Promise<void> {
  const w = "s1/w1";
  const a = "s1/a1";
  const read = () => {
    store.providers("s1");
    store.labels("s1");
    store.agentProfiles("s1");
    store.modelPresets("s1");
    store.terminalProfiles("s1");
    store.usageReports("s1");
    store.schedules("s1");
    store.slashCommands(a);
    store.workspaceScripts(w);
  };
  read();
  await settle();
  store.toggleWorkspacePin(w);
  store.markWorkspaceRead(w, true);
  store.markWorkspaceRead(w, false);
  store.renameWorkspace(w, "Renamed");
  store.archiveWorkspace(w);
  store.restoreWorkspace(w);
  const label = store.createLabel({ name: "new", colorToken: "info" }, "s1");
  store.setWorkspaceLabel(w, label.id, true);
  store.updateLabel("s1/urgent", { name: "soon", colorToken: "warning" });
  store.deleteLabel("s1/urgent");
  store.upsertAgentProfile({ id: "two", name: "Two", providerId: "codex" }, "s1");
  store.removeAgentProfile("one", "s1");
  store.upsertModelPreset({ id: "codex:slow", name: "slow", providerId: "codex", modelId: "m2" }, "s1");
  store.removeModelPreset("codex:fast", "s1");
  await settle();
}

/** Calls every member of the host settings port once; returns the members called. */
export async function exerciseHostSettings(port: HostSettingsPort): Promise<Set<string>> {
  const used = new Set<string>();
  const id = "00000000-0000-4000-8000-000000000001";
  const calls: { [K in keyof HostSettingsPort]: () => unknown } = {
    host: () => port.host("s1"),
    supports: () => port.supports("s1", "rules.list.request"),
    config: () => port.config("s1"),
    patchConfig: () =>
      port.patchConfig("s1", {
        mcp: { injectIntoAgents: false, acceptPeers: true },
        browserTools: { enabled: true },
        metadataGeneration: { providers: [{ provider: "codex", model: "m1" }] },
        autoArchiveAfterMerge: true,
        gitWorktreeSubcommand: "layerfs",
        backgroundAgentNotifications: false,
        promptSuggestions: true,
        appendSystemPrompt: "Be brief.",
        terminalProfiles: [{ id: "one", name: "One", command: "sh", args: ["-l"], icon: "claude" }],
      }),
    onConfigChanged: () => port.onConfigChanged("s1", () => {}),
    accessRules: () => port.accessRules("s1"),
    setAccessRules: () =>
      port.setAccessRules("s1", [
        { subject: { user: id }, operation: "write", shareId: id, when: "night", allow: false },
        { subject: "everyone", operation: "read", shareId: null, when: "always", allow: true },
      ]),
    shares: () => port.shares("s1"),
    storage: () => port.storage("s1"),
    scanStorage: () => port.scanStorage("s1"),
    compactStorage: () => port.compactStorage("s1"),
    doctorStorage: () => port.doctorStorage("s1"),
    workspaces: () => port.workspaces("s1"),
    archiveWorkspace: () => port.archiveWorkspace("s1", "w1"),
    restartDaemon: () => port.restartDaemon("s1"),
  };
  for (const [name, call] of Object.entries(calls)) {
    await call();
    used.add(name);
  }
  return used;
}

/** Calls every member of the Bot port once, for the protocol check; returns the members called. */
export async function exerciseBots(port: BotPort): Promise<Set<string>> {
  const used = new Set<string>();
  const ws = "s1/w1";
  const id = "00000000-0000-4000-8000-000000000001";
  const execution = { provider: "codex", model: "m1", modeId: null, thinking: null };
  const permissions = { groups: ["observe" as const], modes: {}, manageScope: "bot" as const, agentConfigs: [] };
  const telegram = { kind: "telegram" as const, tokenRef: "env:AIT_SERVER_CREDENTIAL_T", allowedSenders: [], allowGroups: false };
  const repositories = [{ fullName: "o/r", projectId: "p1", allowedSenders: ["alice"] }];
  const github = {
    kind: "github" as const,
    appId: "1",
    privateKeyRef: "env:AIT_SERVER_CREDENTIAL_KEY",
    webhookSecretRef: "env:AIT_SERVER_CREDENTIAL_SECRET",
    installationId: "2",
    mention: "ait",
    repositories,
  };
  const app = { channelId: id, appId: "a", appSecret: "s", allowGroups: false };
  const calls: { [K in keyof BotPort]: () => unknown } = {
    host: () => port.host("s1"),
    onProviders: () => port.onProviders("s1", () => {}),
    providers: () => port.providers(ws, "/w"),
    providerFeatures: () => port.providerFeatures(ws, { provider: "codex", cwd: "/w", model: "m1", modeId: "auto" }),
    get: () => port.get(ws),
    setup: () => port.setup(ws, { execution, permissions, wakeScope: "own", clearMemory: true }),
    update: () => port.update(ws, { execution, wakeScope: "all" }),
    setPermissions: () => port.setPermissions(ws, permissions),
    pause: () => port.pause(ws),
    resume: () => port.resume(ws),
    remove: () => port.remove(ws),
    memory: () => port.memory(ws),
    saveMemory: () => port.saveMemory(ws, "new", "r1"),
    notifications: () => port.notifications(ws, 10),
    conversations: () => port.conversations(ws),
    openConversation: () => port.openConversation(ws),
    resetConversation: () => port.resetConversation(ws, id),
    resetContext: () => port.resetContext(ws),
    send: () => port.send(ws, { conversationId: id, messageId: "m", text: "hi", images: [{ data: "AA==", mimeType: "image/png" }] }),
    picture: () => port.picture(ws, "/home/u/.ait/pictures/a.png"),
    history: () => port.history(ws, id, 0),
    turn: () => port.turn(ws, id),
    cancelTurn: () => port.cancelTurn(ws, id),
    tickets: async () => {
      await port.tickets(ws, false);
      await port.tickets(ws, true);
    },
    ticket: () => port.ticket(ws, id),
    updateTicket: () => port.updateTicket(ws, id, "done", "fine"),
    answerTicket: () => port.answerTicket(ws, id, "a1", "yes"),
    channels: () => port.channels(ws),
    channelTypes: () => port.channelTypes(ws),
    channelStatus: () => port.channelStatus(ws, id),
    createChannel: () => port.createChannel(ws, id, telegram, false),
    updateChannel: () => port.updateChannel(ws, id, { enabled: true, access: "chat", config: github }),
    deleteChannel: () => port.deleteChannel(ws, id),
    chats: () => port.chats(ws),
    updateChat: () => port.updateChat(ws, { channelId: id, peer: "p", enabled: true, listenAllMessages: false }),
    scanStart: async () => {
      for (const kind of ["feishu", "weixin", "qq"] as const) await port.scanStart(ws, kind, true);
    },
    scanStatus: async () => {
      for (const kind of ["feishu", "weixin", "qq"] as const) await port.scanStatus(ws, kind, id);
    },
    scanCancel: async () => {
      for (const kind of ["feishu", "weixin", "qq"] as const) await port.scanCancel(ws, kind, id);
    },
    telegramPairStart: () => port.telegramPairStart(ws, "t", false),
    imessagePairStart: () => port.imessagePairStart(ws, { projectId: "p", apiKey: "k", handle: "+14155550123" }),
    pairStatus: async () => {
      for (const kind of ["telegram", "imessage"] as const) await port.pairStatus(ws, kind, id);
    },
    pairCancel: async () => {
      for (const kind of ["telegram", "imessage"] as const) await port.pairCancel(ws, kind, id);
    },
    connectApp: async () => {
      for (const kind of ["feishu", "lark", "qq"] as const) await port.connectApp(ws, kind, app);
    },
    webhookCreate: () => port.webhookCreate(ws),
    webhookRotate: () => port.webhookRotate(ws, id),
    githubCreate: () => port.githubCreate(ws, id, github, true),
    githubConfigure: () =>
      port.githubConfigure(ws, { channelId: id, clientId: "Iv1.a", privateKey: "pem", mention: "ait", repositories, statusLanguage: "en", editing: false, enabled: true }),
  };
  for (const [name, run] of Object.entries(calls)) {
    await run();
    used.add(name);
  }
  return used;
}

/** Calls every member of the providers port once, for the protocol check; returns the members called. */
export async function exerciseProviders(port: ProvidersPort): Promise<Set<string>> {
  const used = new Set<string>();
  const serverId = "s1";
  const providerId = "ait-agent";
  const input = {
    name: "main",
    api: "openai-completions" as const,
    baseUrl: "https://models.example/v1",
    apiKey: "key-1",
    model: "m1",
    additionalModels: ["m2"],
  };
  const calls: { [K in keyof ProvidersPort]: () => unknown } = {
    supports: () => port.supports(serverId, "providerPresets"),
    config: () => port.config(serverId),
    patchProvider: () =>
      port.patchProvider(serverId, providerId, {
        enabled: true,
        shownModels: ["m1"],
        additionalModels: [{ id: "m2", label: "Second" }],
      }),
    removeProvider: () => port.removeProvider(serverId, "my-acp"),
    addCatalogProvider: () =>
      port.addCatalogProvider(serverId, {
        id: "amp-acp",
        title: "Amp",
        description: "ACP wrapper for Amp",
        version: "0.7.0",
        installLink: "https://example.test",
        command: ["amp-acp"],
      }),
    diagnostic: () => port.diagnostic(serverId, providerId),
    reloadProviders: () => port.reloadProviders(serverId),
    refresh: () => port.refresh(serverId, providerId),
    presetStore: () => port.presetStore(serverId, providerId),
    savePreset: () => port.savePreset(serverId, providerId, { name: "Fast", model: "m1", thinkingOptionId: "high" }, "Old"),
    deletePreset: () => port.deletePreset(serverId, providerId, "Fast"),
    connections: () => port.connections(serverId, providerId),
    saveConnection: () => port.saveConnection(serverId, providerId, input, "c1"),
    testConnection: () => port.testConnection(serverId, providerId, input),
    refreshConnection: () => port.refreshConnection(serverId, providerId, "c1"),
    deleteConnection: () => port.deleteConnection(serverId, providerId, "c1"),
  };
  for (const name of Object.keys(calls) as (keyof ProvidersPort)[]) {
    await calls[name]();
    used.add(name);
  }
  return used;
}

export async function exerciseProjectSettings(port: ProjectSettingsPort): Promise<Set<string>> {
  const used = new Set<string>();
  const calls: { [K in keyof ProjectSettingsPort]: () => unknown } = {
    host: () => port.host("s1"),
    meta: () => port.meta("s1", "s1/p1"),
    rename: async () => {
      await port.rename("s1", "s1/p1", "Renamed");
      await port.rename("s1", "s1/p1", null);
    },
    getIcon: () => port.getIcon("s1", "s1/p1"),
    setIcon: async () => {
      await port.setIcon("s1", "s1/p1", { type: "upload", data: "AA==" });
      await port.setIcon("s1", "s1/p1", { type: "automatic" });
    },
    readConfig: () => port.readConfig("s1", "/repo"),
    writeConfig: () =>
      port.writeConfig(
        "s1",
        "/repo",
        {
          worktree: { setup: "npm install", teardown: ["echo bye"] },
          scripts: { dev: { command: "npm run dev", type: "service", port: 3000 } },
          metadataGeneration: { branchName: { instructions: "Use feat/" } },
        },
        { mtimeMs: 1, size: 2 },
      ),
  };
  for (const [name, run] of Object.entries(calls)) {
    await run();
    used.add(name);
  }
  return used;
}

/** Calls every member of the agent statistics port once, for the protocol check. */
export async function exerciseAgentStatistics(port: AgentStatisticsPort): Promise<Set<string>> {
  const used = new Set<string>();
  const calls: { [K in keyof AgentStatisticsPort]: () => unknown } = {
    supports: () => port.supports("s1", "agentStatistics"),
    get: () => port.get("s1", "s1/a1"),
  };
  for (const name of Object.keys(calls) as (keyof AgentStatisticsPort)[]) {
    await calls[name]();
    used.add(name);
  }
  return used;
}

export async function exerciseGit(port: GitPort): Promise<Set<string>> {
  const used = new Set<string>();
  const ws = "s1/w1";
  const calls: { [K in keyof GitPort]: () => unknown } = {
    host: () => port.host("s1"),
    listCommits: () => port.listCommits(ws),
    branchSuggestions: () => port.branchSuggestions(ws, "feat", 30),
    validateBranch: () => port.validateBranch(ws, "feat/a"),
    switchBranch: () => port.switchBranch(ws, "feat/a"),
    setBase: () => port.setBase(ws, "main"),
    renameBranch: () => port.renameBranch(ws, "feat/b"),
    stashList: () => port.stashList(ws, true),
    stashSave: () => port.stashSave(ws, "main"),
    stashPop: () => port.stashPop(ws, 0),
    mergeFromBase: () => port.mergeFromBase(ws, "main", true),
    refresh: () => port.refresh(ws),
  };
  for (const [name, run] of Object.entries(calls)) {
    await run();
    used.add(name);
  }
  return used;
}

/** Calls every member of the agent skills port once, for the protocol check. */
export async function exerciseAgentSkills(port: AgentSkillsPort): Promise<Set<string>> {
  const used = new Set<string>();
  const calls: { [K in keyof AgentSkillsPort]: () => unknown } = {
    supports: () => port.supports("s1", "skillManagement"),
    getStatus: () => port.getStatus("s1"),
    reconcile: () => port.reconcile("s1"),
    uninstall: () => port.uninstall("s1"),
    saveSelection: () => port.saveSelection("s1", { mode: "custom", skills: ["alpha"] }, ["beta"]),
  };
  for (const name of Object.keys(calls) as (keyof AgentSkillsPort)[]) {
    await calls[name]();
    used.add(name);
  }
  return used;
}

export async function exerciseProjectCreate(port: ProjectCreatePort): Promise<Set<string>> {
  const used = new Set<string>();
  const calls: { [K in keyof ProjectCreatePort]: () => unknown } = {
    host: () => port.host("s1"),
    searchGithubRepos: () => port.searchGithubRepos("s1", "ait", 10),
    cloneGithubRepo: () =>
      port.cloneGithubRepo("s1", {
        repo: "owner/repo",
        targetDirectory: "/repos",
        cloneProtocol: "https",
        onProgress: () => {},
      }),
    createDirectory: () => port.createDirectory("s1", "/repos", "newdir"),
  };
  for (const [name, run] of Object.entries(calls)) {
    await run();
    used.add(name);
  }
  return used;
}

export async function exercisePullRequest(port: PullRequestPort): Promise<Set<string>> {
  const used = new Set<string>();
  const ws = "s1/w1";
  const calls: { [K in keyof PullRequestPort]: () => unknown } = {
    host: () => port.host("s1"),
    getPrStatus: () => port.getPrStatus(ws, false),
    getPrTimeline: () => port.getPrTimeline(ws, { prNumber: 42, repoOwner: "example", repoName: "repo" }),
    getCheckDetails: () =>
      port.getCheckDetails(ws, { repoOwner: "example", repoName: "repo", checkRunId: 101 }),
    updatePr: () => port.updatePr(ws, "https://github.com/example/repo/pull/42", "ready"),
    setAutoMerge: () => port.setAutoMerge(ws, true, "squash"),
  };
  for (const [name, run] of Object.entries(calls)) {
    await run();
    used.add(name);
  }
  return used;
}

export async function exerciseSetup(port: WorkspaceSetupPort): Promise<Set<string>> {
  const used = new Set<string>();
  const ws = "s1/w1";
  const calls: { [K in keyof WorkspaceSetupPort]: () => unknown } = {
    host: () => port.host("s1"),
    setupStatus: () => port.setupStatus(ws),
    setupSummary: () => port.setupSummary(ws),
    setupSubscribe: () => port.setupSubscribe(ws, () => {})(),
    setupRun: () => port.setupRun(ws),
    listWorktrees: () => port.listWorktrees("s1", { cwd: "/repo" }),
    createWorktree: () =>
      port.createWorktree("s1", { cwd: "/repo", projectId: "s1/p1", worktreeSlug: "wt-a", action: "branch-off" }),
    archiveWorktree: () =>
      port.archiveWorktree("s1", { worktreePath: "/repo-wt", branchName: "feat/a", scope: "worktree" }),
    getWorkspacesConfig: () => port.getWorkspacesConfig("s1"),
    patchWorkspacesConfig: () =>
      port.patchWorkspacesConfig("s1", { autoArchiveAfterMerge: true, gitWorktreeSubcommand: "worktree" }),
  };
  for (const [name, run] of Object.entries(calls)) {
    await run();
    used.add(name);
  }
  return used;
}

/** Calls every member of the agent profiles port once, for the protocol check. */
export async function exerciseAgentProfiles(port: AgentProfilesPort): Promise<Set<string>> {
  const used = new Set<string>();
  const calls: { [K in keyof AgentProfilesPort]: () => unknown } = {
    supports: () => port.supports("s1", "agentProfiles"),
    list: () => port.list("s1"),
    saveAll: () => port.saveAll("s1", [{ id: "one", name: "One", provider: "codex", futureField: 1 }]),
  };
  for (const name of Object.keys(calls) as (keyof AgentProfilesPort)[]) {
    await calls[name]();
    used.add(name);
  }
  return used;
}

/** Calls every member of the import session preview port once, for the protocol check. */
export async function exerciseImportSessionPreview(
  port: ImportSessionPreviewPort,
): Promise<Set<string>> {
  const used = new Set<string>();
  port.canPreview("s1");
  used.add("canPreview");
  await port.loadPreview({
    serverId: "s1",
    providerId: "claude-code",
    providerHandleId: "h1",
    cwd: "/repo",
    limit: 20,
  });
  used.add("loadPreview");
  return used;
}

/** Calls every member of the file watch port once, for the protocol check. */
export async function exerciseFileWatch(port: FileWatchPort): Promise<Set<string>> {
  const used = new Set<string>();
  port.watchFile("s1", "/repo", "src/index.ts", () => {})();
  used.add("watchFile");
  return used;
}

/** Calls every member of the file download port once, for the protocol check. */
export async function exerciseDownloads(port: FileDownloadPort): Promise<Set<string>> {
  const used = new Set<string>();
  port.downloads();
  used.add("downloads");
  const entry = await port.downloadFile({
    serverId: "s1",
    cwd: "/repo",
    path: "hello.txt",
    fileName: "hello.txt",
  });
  used.add("downloadFile");
  port.cancelDownload(entry.id);
  used.add("cancelDownload");
  port.dismissDownload(entry.id);
  used.add("dismissDownload");
  return used;
}

/** Calls every member of the terminal rename port once, for the protocol check. */
export async function exerciseTerminalRename(port: TerminalRenamePort): Promise<Set<string>> {
  const used = new Set<string>();
  await port.rename("s1", "s1/term-1", "Dev shell");
  used.add("rename");
  return used;
}

/** Calls every Host RPC member of the sharing port once, for the protocol check. */
export async function exerciseSharing(port: SharingPort): Promise<Set<string>> {
  const used = new Set<string>();
  const calls: Record<string, () => unknown> = {
    host: () => port.host("s1"),
    account: () => port.account(),
    listShares: () => port.listShares("s1"),
    listGroups: () => port.listGroups("s1"),
    setShare: () =>
      port.setShare("s1", {
        resourceKind: "workspace",
        resourceKey: "w1",
        audience: "people",
        permission: "viewer",
        recipients: [],
        displayName: "Main",
        projectName: "demo",
      }),
    removeShare: () =>
      port.removeShare("s1", {
        resourceKind: "workspace",
        resourceKey: "w1",
      }),
    listTasks: () => port.listTasks("s1"),
    sharedTimeline: () => port.sharedTimeline("s1", "agent-1"),
    sendShared: () => port.sendShared("s1", "agent-1", "Hi", "33333333-3333-4333-8333-333333333333"),
    submitTask: () =>
      port.submitTask("s1", {
        prompt: "Review the diff",
        provider: "codex",
        workspaceId: "w1",
      }),
  };
  for (const name of Object.keys(calls)) {
    await calls[name]!();
    used.add(name);
  }
  return used;
}
