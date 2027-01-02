// Runtime lifecycle bridges for desktop notifications (with foreground suppression, click
// routing, and badge sync), `ait://` deep links, and CLI / file-manager open-project routing.

import { DesktopHost } from "ait-desktop-host";
import {
  cleanup,
  effect,
  lifecycle,
  Notifications,
  platform,
  signal,
  untracked,
  UrlScheme,
} from "nsh";
import { Application, isAvailable as desktopAvailable, Window, windowState } from "nsh/desktop";

import type { AitStorePort } from "@/contracts";
import { attentionEvents, type AgentAttentionSnap } from "../desktop/attention";
import { resolveNotificationPrefs } from "@/settings/app-prefs";
import { activeThemePreset, windowBackdropOpaqueColor } from "@/theme";
import { toast } from "@/ui";

import { navigate, type NavigationTarget } from "./desktop-navigation";

import {
  DeepLinkInbox,
  dispatchDeepLinkRoute,
  parseDeepLink,
  parseDeepLinkFromArgv,
  type DeepLinkRoute,
  type ShareInvitationHandler,
} from "../desktop/deep-links";
import {
  attachNotificationPressHandler,
  countAttentionBadge,
  dispatchAgentNotification,
  NotificationDeduper,
  syncAppBadge,
  type DesktopNotificationClient,
  type ForegroundContext,
} from "../desktop/notifications";
import {
  parseOpenProjectPathFromArgs,
  parseOpenProjectPathFromFiles,
  PendingOpenProjectStore,
} from "../desktop/open-project";
import type { DesktopOpenerPort } from "../desktop/opener";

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

/**
 * `nsh.json` sets macOS's traffic lights as far from the window's left edge as from its top. The
 * same key would inset Windows' caption buttons, which belong in the corner, so it is undone there.
 */
export function placeWindowControls(): void {
  if (!desktopAvailable || platform.os !== "windows") return;
  // The window opens after the runtime starts.
  effect(() => {
    const window = Window.get("main");
    untracked(() =>
      window?.set({ titleBar: { style: "hidden", height: 44, controlsOffset: null } }),
    );
  });
}

/**
 * Keeps macOS's full-screen slide-down title bar colored to the active theme's opaque window
 * backdrop when the menu bar auto-hides, and restores the system bar on cleanup.
 */
export function syncFullScreenBarColor(): void {
  if (!desktopAvailable || platform.os !== "macos") return;
  const host = DesktopHost as unknown as {
    setFullScreenBarColor?: (color: string | null) => void;
  };
  if (typeof host.setFullScreenBarColor !== "function") return;
  effect(() => {
    activeThemePreset();
    host.setFullScreenBarColor?.(windowBackdropOpaqueColor());
  });
  cleanup(() => {
    host.setFullScreenBarColor?.(null);
  });
}

function focusMainWindow(): void {
  if (!desktopAvailable) return;
  try {
    Window.get("main")?.focus();
  } catch {
    // Ignore when no desktop window exists.
  }
}

/**
 * Navigates now, or once the store has loaded the target. The newest request wins. Call from a
 * component body or a root.
 */
function createNavigator(store: AitStorePort): (target: NavigationTarget) => void {
  const pending = signal<NavigationTarget | null>(null);
  effect(() => {
    const target = pending();
    if (!target || store.hostsReady?.() === false) return;
    const outcome = navigate(store, target);
    if (outcome === "loading") return;
    untracked(() => pending.set(null));
    if (outcome === "unknown_host") toast.info("That link is for a Host that is not added here.");
    else focusMainWindow();
  });
  return (target) => pending.set(target);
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
  const prevAgents = new Map<string, AgentAttentionSnap>();
  const prevSchedules = new Map<string, ScheduleSnap>();

  const go = createNavigator(store);
  cleanup(
    attachNotificationPressHandler((target) => {
      go({ kind: "agent", serverId: target.serverId, id: target.agentId });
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
    const nextAgents = new Map<string, AgentAttentionSnap>();

    for (const workspace of store.workspaces()) {
      for (const agent of store.agentsForWorkspace(workspace.id, workspace.serverId)) {
        const key = `${agent.serverId}:${agent.id}`;
        const current: AgentAttentionSnap = {
          status: agent.status,
          updatedAt: agent.updatedAt,
          permissions: store.pendingPermissions(agent.id, agent.serverId),
        };
        nextAgents.set(key, current);
        if (!initialized) continue;
        for (const event of attentionEvents(key, prevAgents.get(key), current)) {
          void dispatchAgentNotification(
            {
              ...event,
              serverId: agent.serverId,
              workspaceId: agent.workspaceId,
              agentId: agent.id,
              title: agent.title || "Agent",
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
      if ((runFinished || lastRunAdvanced) && prefs.enabled && prefs.scheduleDone) {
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

  const go = createNavigator(options.store);
  const routeHandlers = {
    onAuthCallback: options.onAuthCallback,
    onAgent: (serverId: string, agentId: string) => {
      go({ kind: "agent", serverId, id: agentId });
    },
    onWorkspace: (serverId: string, workspaceId: string) => {
      go({ kind: "workspace", serverId, id: workspaceId });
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
