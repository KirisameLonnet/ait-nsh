// Runtime lifecycle bridges for desktop notifications (with foreground suppression, click
// routing, and badge sync), `ait://` deep links, and CLI / file-manager open-project routing.

import { cleanup, effect, lifecycle, Notifications, UrlScheme } from "nsh";
import { Application, isAvailable as desktopAvailable, Window, windowState } from "nsh/desktop";

import type { AitStorePort } from "@/contracts";
import { resolveNotificationPrefs } from "@/settings/app-prefs";

import {
  DeepLinkInbox,
  dispatchDeepLinkRoute,
  parseDeepLink,
  parseDeepLinkFromArgv,
  type DeepLinkRoute,
  type ShareInvitationHandler,
} from "./deep-links";
import {
  attachNotificationPressHandler,
  countAttentionBadge,
  dispatchAgentNotification,
  NotificationDeduper,
  syncAppBadge,
  type DesktopNotificationClient,
  type ForegroundContext,
} from "./notifications";
import {
  parseOpenProjectPathFromArgs,
  parseOpenProjectPathFromFiles,
  PendingOpenProjectStore,
} from "./open-project";
import type { DesktopOpenerPort } from "./opener";

function readForegroundContext(store: AitStorePort): ForegroundContext {
  const visible = lifecycle() !== "background";
  const win = desktopAvailable ? windowState() : null;
  const focused = win ? win.focused : visible;
  const serverId = store.activeServerId();
  const workspaceId = store.activeWorkspaceId();
  const activePanelId = workspaceId ? store.activePanelId(workspaceId, serverId ?? undefined) : null;
  const panel = workspaceId
    ? store.openPanels(workspaceId, serverId ?? undefined).find((p) => p.panelId === activePanelId)
    : undefined;
  return {
    visible,
    focused,
    serverId,
    agentId: panel?.target.kind === "agent" ? panel.target.agentId : null,
  };
}

function focusMainWindow(): void {
  if (!desktopAvailable) return;
  try {
    Window.get("main")?.focus();
  } catch {
    // Ignore when no desktop window exists.
  }
}

function navigateToAgent(
  store: AitStorePort,
  serverId: string,
  agentId: string,
  workspaceIdHint?: string,
): void {
  const agent = store.agentById(agentId, serverId);
  const workspaceId = agent?.workspaceId ?? workspaceIdHint;
  if (workspaceId) {
    store.selectWorkspace(serverId, workspaceId);
    store.openWorkspaceTarget({ kind: "agent", agentId }, "center", {
      serverId,
      workspaceId,
    });
  } else {
    store.selectHost(serverId);
    store.openWorkspaceTarget({ kind: "agent", agentId }, "center", { serverId });
  }
  focusMainWindow();
}

interface AgentSnap {
  readonly status: string;
  readonly title: string;
  readonly pendingIds: ReadonlySet<string>;
}

interface ScheduleSnap {
  readonly name: string;
  readonly lastRunAt: number | undefined;
  readonly lastRunId: string | undefined;
  readonly lastRunStatus: string | undefined;
}

/**
 * Starts reactive OS notifications (distinguishing permission vs question, suppressing when
 * focused on that exact agent, deduplicating, syncing Dock/taskbar badge, and routing clicks).
 */
export function startDesktopNotifications(
  store: AitStorePort,
  client: DesktopNotificationClient = Notifications,
): void {
  const deduper = new NotificationDeduper();
  let initialized = false;
  const prevAgents = new Map<string, AgentSnap>();
  const prevSchedules = new Map<string, ScheduleSnap>();

  cleanup(
    attachNotificationPressHandler((target) => {
      navigateToAgent(store, target.serverId, target.agentId, target.workspaceId);
    }, client),
  );

  // Badge sync follows attention count across all workspaces.
  effect(() => {
    const count = countAttentionBadge(store);
    void syncAppBadge(count, client);
  });

  // Agent notification watcher.
  effect(() => {
    const prefs = resolveNotificationPrefs(store.settings());
    const foreground = readForegroundContext(store);
    const nextAgents = new Map<string, AgentSnap>();

    for (const workspace of store.workspaces()) {
      for (const agent of store.agentsForWorkspace(workspace.id, workspace.serverId)) {
        const permissions = store.pendingPermissions(agent.id, agent.serverId);
        const pendingIds = new Set(permissions.map((p) => p.id));
        const key = `${agent.serverId}:${agent.id}`;
        const current: AgentSnap = {
          status: agent.status,
          title: agent.title || "Agent",
          pendingIds,
        };
        nextAgents.set(key, current);
        if (!initialized) continue;

        const prev = prevAgents.get(key);
        const newPermissions = permissions.filter((p) => !prev?.pendingIds.has(p.id));
        if (newPermissions.length > 0) {
          for (const req of newPermissions) {
            void dispatchAgentNotification(
              {
                reason: req.kind === "question" ? "question" : "permission",
                serverId: agent.serverId,
                workspaceId: agent.workspaceId,
                agentId: agent.id,
                title: current.title,
                permissionId: req.id,
                permissionTitle: req.title,
                permissionDescription: req.reason,
              },
              { prefs, foreground, deduper, client },
            );
          }
          continue;
        }
        if (!prev) continue;

        if (agent.status === "waiting_permission" && prev.status !== "waiting_permission") {
          void dispatchAgentNotification(
            {
              reason: "permission",
              serverId: agent.serverId,
              workspaceId: agent.workspaceId,
              agentId: agent.id,
              title: current.title,
            },
            { prefs, foreground, deduper, client },
          );
        } else if (agent.status === "error" && prev.status !== "error") {
          void dispatchAgentNotification(
            {
              reason: "error",
              serverId: agent.serverId,
              workspaceId: agent.workspaceId,
              agentId: agent.id,
              title: current.title,
            },
            { prefs, foreground, deduper, client },
          );
        } else if (prev.status === "running" && agent.status === "idle") {
          void dispatchAgentNotification(
            {
              reason: "finished",
              serverId: agent.serverId,
              workspaceId: agent.workspaceId,
              agentId: agent.id,
              title: current.title,
            },
            { prefs, foreground, deduper, client },
          );
        }
      }
    }

    prevAgents.clear();
    for (const [k, v] of nextAgents) prevAgents.set(k, v);

    // Scheduled runs (preserves `scheduleDone` preference from app-prefs).
    const nextSchedules = new Map<string, ScheduleSnap>();
    for (const schedule of store.schedules()) {
      const latestRun = schedule.runs?.at(-1);
      const current: ScheduleSnap = {
        name: schedule.name || "Scheduled run",
        lastRunAt: schedule.lastRunAt,
        lastRunId: latestRun?.id,
        lastRunStatus: latestRun?.status,
      };
      nextSchedules.set(schedule.id, current);
      if (!initialized) continue;
      const prev = prevSchedules.get(schedule.id);
      if (!prev) continue;
      const runFinished =
        latestRun != null &&
        (latestRun.status === "succeeded" || latestRun.status === "failed") &&
        (latestRun.id !== prev.lastRunId || latestRun.status !== prev.lastRunStatus);
      const lastRunAdvanced =
        current.lastRunAt != null &&
        current.lastRunAt !== prev.lastRunAt &&
        latestRun?.status !== "running";
      if ((runFinished || lastRunAdvanced) && prefs.scheduleDone) {
        const failed = latestRun?.status === "failed";
        const key = `schedule:${schedule.id}:${latestRun?.id ?? current.lastRunAt ?? "done"}`;
        void client
          .permission()
          .then((perm) => {
            if (perm !== "granted" || !deduper.claim(key)) return;
            return client.show({
              id: key,
              title: failed ? `${current.name} failed` : `${current.name} finished`,
              body: latestRun?.error ?? undefined,
              silent: !prefs.sound,
            });
          })
          .catch(() => {});
      }
    }
    prevSchedules.clear();
    for (const [k, v] of nextSchedules) prevSchedules.set(k, v);
    initialized = true;
  });
}

export interface StartDeepLinkAndOpenProjectOptions {
  readonly store: AitStorePort;
  readonly opener: DesktopOpenerPort;
  readonly onAuthCallback: (url: string) => void;
  readonly onOpenProjectPath: (projectPath: string) => void;
  readonly onShareInvitation?: ShareInvitationHandler;
}

/**
 * Wires `UrlScheme.on("open")`, `Application.launch()`, `Application.on("secondInstance")`,
 * and `Application.on("openFiles")` through cold-start queues. Never logs secrets or tokens.
 */
export function startDeepLinkAndOpenProjectRouting(
  options: StartDeepLinkAndOpenProjectOptions,
): void {
  const inbox = new DeepLinkInbox();
  const pendingProjects = new PendingOpenProjectStore();
  let uiReady = false;

  const routeHandlers = {
    onAuthCallback: options.onAuthCallback,
    onAgent: (serverId: string, agentId: string) => {
      navigateToAgent(options.store, serverId, agentId);
    },
    onWorkspace: (serverId: string, workspaceId: string) => {
      options.store.selectWorkspace(serverId, workspaceId);
      focusMainWindow();
    },
    onUsage: () => {
      options.store.openSettings("usage", options.store.activeServerId() ?? undefined);
      focusMainWindow();
    },
    onShareInvitation: options.onShareInvitation,
  };

  const handleRoute = (route: DeepLinkRoute) => {
    const immediate = inbox.receive(route);
    if (immediate) dispatchDeepLinkRoute(immediate, routeHandlers);
  };

  const handleUrl = (url: string) => {
    const route = parseDeepLink(url);
    if (route) handleRoute(route);
  };

  const handleProjectPath = (projectPath: string | null) => {
    if (!projectPath) return;
    if (uiReady) {
      options.onOpenProjectPath(projectPath);
      focusMainWindow();
    } else {
      pendingProjects.set("main", projectPath);
    }
  };

  cleanup(UrlScheme.on("open", ({ url }) => handleUrl(url)));

  if (desktopAvailable) {
    const checkDir = (path: string) => options.opener.checkDirectory(path);
    try {
      const initial = Application.launch();
      const initialRoute = parseDeepLinkFromArgv(initial.args);
      if (initialRoute) handleRoute(initialRoute);
      handleProjectPath(parseOpenProjectPathFromArgs(initial.args, checkDir));
    } catch {
      // Launch info may be unavailable in non-standalone contexts.
    }

    cleanup(
      Application.on("secondInstance", ({ args }) => {
        const route = parseDeepLinkFromArgv(args);
        if (route) handleRoute(route);
        handleProjectPath(parseOpenProjectPathFromArgs(args, checkDir));
      }),
    );

    cleanup(
      Application.on("openFiles", ({ paths }) => {
        handleProjectPath(parseOpenProjectPathFromFiles(paths, checkDir));
      }),
    );
  }

  // Drain cold-start queued routes and project paths once the store finishes initial host load.
  effect(() => {
    const ready = options.store.hostsReady?.() !== false;
    if (!ready || uiReady) return;
    uiReady = true;
    for (const queued of inbox.markReady()) {
      dispatchDeepLinkRoute(queued, routeHandlers);
    }
    const pendingProject = pendingProjects.take("main");
    if (pendingProject) {
      options.onOpenProjectPath(pendingProject);
    }
  });
}
