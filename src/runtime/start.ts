// Assembles the real ports and starts the core. The only module the app entry needs.

import { Account, Core } from "ait-client-core";
import { cleanup, effect, lifecycle, signal, Storage } from "nsh";

import type { DaemonClientPort } from "../contracts/transport";
import {
  startDeepLinkAndOpenProjectRouting,
  placeWindowControls,
  startDesktopNotifications,
} from "./desktop-bridge";
import { createDesktopOpenerPort } from "../desktop/opener";
import { daemonPort, useLocalDaemon } from "../hosts/local-daemon";
import { hideSharedHosts, leaveHiddenHost, setActiveSharedAccount } from "../hosts/shared-prefs";
import { setNotificationAccountKey } from "../notifications";
import { syncBuiltIn } from "../settings/host-sync";
import { createAgentProfilesPort } from "./agent-profiles";
import { createAgentSkillsPort } from "./agent-skills";
import { createAgentStatisticsPort } from "./agent-statistics";
import { createAssistantImagePort } from "./assistant-image";
import { createBotPort } from "./bots";
import { createFileDownloadPort } from "./downloads";
import { createFileWatchPort } from "./file-watch";
import { createHostSettingsPort } from "./host-settings";
import { localProjectOpener } from "./open-local-project";
import { projectIconCache } from "./project-icon-cache";
import { createDaemonClient } from "./daemon";
import { createImportSessionPreviewPort } from "./import-preview";
import { createProvidersPort } from "./providers";
import { createDraftStorage } from "./client-state";
import { createGitPort } from "./git";
import { createInteraction } from "./interaction";
import { createPullRequestPort } from "./pr";
import { createProjectCreatePort } from "./project-create";
import { createProjectSettingsPort } from "./project-settings";
import { createWorkspaceSetupPort } from "./setup";
import { createSharingPort } from "./sharing";
import { createAitStore } from "./store";
import { createTerminalRenamePort } from "./terminal-rename";
import { createVoice } from "./voice";

const METRICS_EVERY_MS = 2_000;

export function createRuntime() {
  const voice = createVoice();
  const state = createAitStore({ core: Core, storage: Storage, voice });
  const daemon = createDaemonClient({
    core: Core,
    tree: state.tree,
    activeServerId: state.activeServerId,
  });
  const bots = createBotPort(Core);
  const hostSettings = createHostSettingsPort(Core, (serverId) => state.reload(serverId, "config"));
  const agentStatistics = createAgentStatisticsPort(Core);
  const agentSkills = createAgentSkillsPort(Core);
  const agentProfiles = createAgentProfilesPort(Core, state.reload);
  const providers = createProvidersPort(Core, state.reload);
  const git = createGitPort(Core);
  const pr = createPullRequestPort(Core);
  const projectCreate = createProjectCreatePort(Core);
  const projectSettings = createProjectSettingsPort(Core);
  const setup = createWorkspaceSetupPort(Core);
  const assistantImage = createAssistantImagePort(Core);
  const importPreview = createImportSessionPreviewPort(Core);
  const fileWatch = createFileWatchPort(Core);
  const terminalRename = createTerminalRenamePort(Core);
  const sharing = createSharingPort(Core, Account, {
    onAccountKey: (account) => {
      setActiveSharedAccount(account);
      setNotificationAccountKey(
        account.accountId ? `${account.centerUrl ?? ""}:${account.accountId}` : null,
      );
    },
  });
  const downloads = createFileDownloadPort(Core);
  const opener = createDesktopOpenerPort();

  /** Schedules and usage are lists the Host does not push: load them again after a change. */
  const after = <T>(action: Promise<T>, serverId: string, name: string): Promise<T> =>
    action.then((value) => {
      state.reload(serverId, name);
      return value;
    });
  const refreshing = (client: DaemonClientPort): DaemonClientPort => ({
    ...client,
    forServer: (serverId) => refreshing(client.forServer(serverId)),
    saveSchedule: (entry) => after(client.saveSchedule(entry), entry.serverId, "schedules"),
    deleteSchedule: (serverId, id) => after(client.deleteSchedule(serverId, id), serverId, "schedules"),
    runScheduleNow: (serverId, id) => after(client.runScheduleNow(serverId, id), serverId, "schedules"),
    pauseSchedule: (serverId, id) =>
      client.pauseSchedule
        ? after(client.pauseSchedule(serverId, id), serverId, "schedules")
        : Promise.resolve(null),
    resumeSchedule: (serverId, id) =>
      client.resumeSchedule
        ? after(client.resumeSchedule(serverId, id), serverId, "schedules")
        : Promise.resolve(null),
    refreshUsage: (serverId, provider) => after(client.refreshUsage(serverId, provider), serverId, "usage"),
    async runWorkspaceScript(workspaceId, scriptId, action) {
      await client.runWorkspaceScript(workspaceId, scriptId, action);
      if (workspaceId.includes("/")) {
        void state.store.reloadResource?.("scripts", workspaceId);
      } else {
        state.reload(state.activeServerId() ?? "", `scripts:${workspaceId}`);
      }
    },
  });

  let running = false;
  /** Call inside the app's root: its effects end with it. */
  function start(clientVersion: string): void {
    if (running) return;
    running = true;
    const starting = Core.start({ clientVersion });
    state.connect();
    void state.restore();
    void projectIconCache.restore();
    effect(() => {
      projectIconCache.setHosts(state.store.hosts().map((host) => host.id));
    });
    starting.then(state.started, (error: unknown) => {
      console.error(`The client core did not start: ${String(error)}`);
      state.started();
    });
    effect(() => {
      const settings = state.store.settings();
      Core.setPreferences({
        sendBehavior: settings.defaultSendBehavior,
        // Tool calls are grouped by the views.
        toolDetailLevel: "detailed",
        autoExpandReasoning: settings.autoExpandReasoning,
        terminalScrollback: settings.terminalScrollback,
      });
    });
    effect(state.presence);
    effect(() => leaveHiddenHost(state.store));
    placeWindowControls();
    startDesktopNotifications(state.store);
    startAccount();
    effect(() => {
      if (lifecycle() === "background") return;
      state.refreshMetrics();
      const timer = setInterval(state.refreshMetrics, METRICS_EVERY_MS);
      cleanup(() => clearInterval(timer));
    });
  }

  function startAccount(): void {
    // Route `ait://auth/callback`, agent/workspace/usage deep links, share invitations,
    // and CLI / file-manager open-project directories through cold-start queues.
    startDeepLinkAndOpenProjectRouting({
      store: state.store,
      opener,
      onAuthCallback: (url) => {
        void Account.completeLogin(url).catch(() => {});
      },
      onOpenProjectPath: localProjectOpener(state.store, daemon),
    });
    if (!daemonPort().isSupported()) return;
    // The built-in daemon is published to the account by default.
    const builtIn = useLocalDaemon();
    const account = signal(Account.view());
    cleanup(Account.onChange((view) => account.set(view)));
    let publishing = false;
    effect(() => {
      const serverId = builtIn.status()?.serverId;
      if (account().phase !== "online" || !serverId || publishing) return;
      if (state.store.hostSnapshot(serverId)?.status !== "online") return;
      const name = state.store.hosts().find((host) => host.id === serverId)?.name ?? serverId;
      publishing = true;
      void syncBuiltIn(
        Account,
        (id, method, params) => Core.host(id).request(method, params as never, undefined),
        serverId,
        name,
      )
        .catch((error: unknown) => console.warn(`Publishing this computer failed: ${String(error)}`))
        .finally(() => {
          publishing = false;
        });
    });
  }

  return {
    voice: voice.controls,
    store: hideSharedHosts(state.store),
    daemon: refreshing(daemon),
    bots,
    hostSettings,
    agentStatistics,
    agentSkills,
    agentProfiles,
    providers,
    git,
    pr,
    projectCreate,
    projectSettings,
    setup,
    assistantImage,
    importPreview,
    fileWatch,
    terminalRename,
    sharing,
    downloads,
    opener,
    interaction: createInteraction(Core, createDraftStorage(Storage)),
    start,
  };
}
