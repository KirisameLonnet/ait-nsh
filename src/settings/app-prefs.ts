// Pure preferences, client notification dispatch/watching, browser data cleanup,
// service URL routing, and version/update helpers for App Settings.

import {
  appInfo,
  effect,
  Notifications,
  type NotificationPermission,
  openUrl,
  type ShowNotificationOptions,
} from "nsh";
import { type AppUpdate, checkForUpdate, shellInfo } from "nsh/updater";

import {
  type AitStorePort,
  type AppSettings,
  type BrowserSearchEngine,
  DEFAULT_PANEL_DESTINATIONS,
  type LayoutDestinationSource,
  type NotificationPrefs,
  type PanelDestination,
  type ServiceUrlMode,
} from "@/contracts";
import { hasConfiguredUpdater } from "@/desktop/updates";
import { clearAllBrowserSessions } from "@/panels/browser";

// ============================================================================
// 1. Notifications
// ============================================================================

export type NotificationKind = "needsInput" | "completed" | "failed" | "scheduleDone";

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  enabled: true,
  needsInput: true,
  completed: true,
  failed: true,
  scheduleDone: false,
  sound: true,
};

export interface NotificationsClient {
  permission(): Promise<NotificationPermission>;
  requestPermission(): Promise<NotificationPermission>;
  show(options: ShowNotificationOptions): Promise<boolean>;
}

export interface ClientNotificationEvent {
  readonly id: string;
  readonly kind: NotificationKind;
  readonly title: string;
  readonly body?: string;
}

export function resolveNotificationPrefs(
  settings: Pick<AppSettings, "notifications">,
): NotificationPrefs {
  return {
    ...DEFAULT_NOTIFICATION_PREFS,
    ...settings.notifications,
  };
}

export function updateNotificationPref(
  store: Pick<AitStorePort, "settings" | "updateSettings">,
  patch: Partial<NotificationPrefs>,
): void {
  const next: NotificationPrefs = {
    ...resolveNotificationPrefs(store.settings()),
    ...patch,
  };
  store.updateSettings({ notifications: next });
}

export function shouldSendNotification(
  kind: NotificationKind,
  prefs: NotificationPrefs,
): boolean {
  if (!prefs.enabled) return false;
  return prefs[kind];
}

export function hasAnyNotificationEnabled(prefs: NotificationPrefs): boolean {
  if (!prefs.enabled) return false;
  return prefs.needsInput || prefs.completed || prefs.failed || prefs.scheduleDone;
}

export async function readNotificationPermission(
  client: Pick<NotificationsClient, "permission"> = Notifications,
): Promise<NotificationPermission> {
  try {
    return await client.permission();
  } catch {
    return "unavailable";
  }
}

export async function requestNotificationAccess(
  client: Pick<NotificationsClient, "requestPermission"> = Notifications,
): Promise<{ readonly permission: NotificationPermission; readonly error: string | null }> {
  try {
    const permission = await client.requestPermission();
    return { permission, error: null };
  } catch (err) {
    return {
      permission: "unavailable",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function dispatchClientNotification(
  event: ClientNotificationEvent,
  prefs: NotificationPrefs,
  client: Pick<NotificationsClient, "permission" | "show"> = Notifications,
): Promise<boolean> {
  if (!shouldSendNotification(event.kind, prefs)) return false;
  const permission = await readNotificationPermission(client);
  if (permission !== "granted") return false;
  try {
    return await client.show({
      id: event.id,
      title: event.title,
      body: event.body,
      silent: !prefs.sound,
    });
  } catch {
    return false;
  }
}

export interface TestNotificationResult {
  readonly ok: boolean;
  readonly permission: NotificationPermission;
  readonly message: string;
}

export async function sendTestClientNotification(
  prefs: NotificationPrefs,
  client: NotificationsClient = Notifications,
): Promise<TestNotificationResult> {
  if (!prefs.enabled) {
    return {
      ok: false,
      permission: await readNotificationPermission(client),
      message: "Turn notifications on before testing.",
    };
  }
  if (!hasAnyNotificationEnabled(prefs)) {
    return {
      ok: false,
      permission: await readNotificationPermission(client),
      message: "Turn at least one notification alert on before testing.",
    };
  }
  const permission = await readNotificationPermission(client);
  if (permission === "unavailable") {
    return {
      ok: false,
      permission,
      message: "System notifications are unavailable on this build or platform.",
    };
  }
  if (permission !== "granted") {
    return {
      ok: false,
      permission,
      message: "Allow notification access before testing.",
    };
  }
  try {
    const accepted = await client.show({
      id: "ait:test",
      title: "Test notification",
      body: "Notifications are enabled using your current settings.",
      silent: !prefs.sound,
    });
    if (!accepted) {
      return {
        ok: false,
        permission,
        message: "The system did not display the test notification.",
      };
    }
    return {
      ok: true,
      permission,
      message: "Ait handed the notification to the operating system.",
    };
  } catch (err) {
    return {
      ok: false,
      permission,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

interface AgentSnapshotEntry {
  readonly status: string;
  readonly title: string;
  readonly pendingCount: number;
}

interface ScheduleSnapshotEntry {
  readonly name: string;
  readonly lastRunAt: number | undefined;
  readonly lastRunId: string | undefined;
  readonly lastRunStatus: string | undefined;
}

export interface NotificationWatcher {
  check(): void;
}

/**
 * Diffs reactive store snapshots and dispatches real OS notifications according to
 * `store.settings().notifications`. Skips the first snapshot so startup never spams alerts.
 */
export function createNotificationWatcher(
  store: Pick<
    AitStorePort,
    "workspaces" | "agentsForWorkspace" | "pendingPermissions" | "schedules" | "settings"
  >,
  emit: (event: ClientNotificationEvent, prefs: NotificationPrefs) => void | Promise<unknown>,
): NotificationWatcher {
  let initialized = false;
  const prevAgents = new Map<string, AgentSnapshotEntry>();
  const prevSchedules = new Map<string, ScheduleSnapshotEntry>();

  function check(): void {
    const prefs = resolveNotificationPrefs(store.settings());
    const nextAgents = new Map<string, AgentSnapshotEntry>();
    const nextSchedules = new Map<string, ScheduleSnapshotEntry>();

    for (const workspace of store.workspaces()) {
      const agents = store.agentsForWorkspace(workspace.id, workspace.serverId);
      for (const agent of agents) {
        const pendingCount = store.pendingPermissions(agent.id, agent.serverId).length;
        const current: AgentSnapshotEntry = {
          status: agent.status,
          title: agent.title || "Agent",
          pendingCount,
        };
        nextAgents.set(agent.id, current);

        if (!initialized) continue;
        const prev = prevAgents.get(agent.id);
        if (!prev) {
          if (pendingCount > 0 || agent.status === "waiting_permission") {
            void emit(
              {
                id: `agent:${agent.id}:input`,
                kind: "needsInput",
                title: `${current.title} needs your input`,
                body: pendingCount > 0 ? "Approval or question waiting." : undefined,
              },
              prefs,
            );
          }
          continue;
        }

        const newlyNeedsInput =
          pendingCount > prev.pendingCount ||
          (agent.status === "waiting_permission" && prev.status !== "waiting_permission");
        if (newlyNeedsInput) {
          void emit(
            {
              id: `agent:${agent.id}:input`,
              kind: "needsInput",
              title: `${current.title} needs your input`,
              body: pendingCount > 0 ? "Approval or question waiting." : undefined,
            },
            prefs,
          );
        } else if (agent.status === "error" && prev.status !== "error") {
          void emit(
            {
              id: `agent:${agent.id}:failed`,
              kind: "failed",
              title: `${current.title} failed`,
            },
            prefs,
          );
        } else if (prev.status === "running" && agent.status === "idle") {
          void emit(
            {
              id: `agent:${agent.id}:completed`,
              kind: "completed",
              title: `${current.title} finished`,
            },
            prefs,
          );
        }
      }
    }

    for (const schedule of store.schedules()) {
      const latestRun = schedule.runs?.at(-1);
      const current: ScheduleSnapshotEntry = {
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

      if (runFinished || lastRunAdvanced) {
        const failed = latestRun?.status === "failed";
        void emit(
          {
            id: `schedule:${schedule.id}:${latestRun?.id ?? current.lastRunAt ?? "done"}`,
            kind: "scheduleDone",
            title: failed ? `${current.name} failed` : `${current.name} finished`,
            body: latestRun?.error,
          },
          prefs,
        );
      }
    }

    prevAgents.clear();
    for (const [id, entry] of nextAgents) prevAgents.set(id, entry);
    prevSchedules.clear();
    for (const [id, entry] of nextSchedules) prevSchedules.set(id, entry);
    initialized = true;
  }

  return { check };
}

/** Call inside the app root owner so the watcher disposes automatically on unmount. */
export function startNotificationWatcher(
  store: Pick<
    AitStorePort,
    "workspaces" | "agentsForWorkspace" | "pendingPermissions" | "schedules" | "settings"
  >,
  client: Pick<NotificationsClient, "permission" | "show"> = Notifications,
): void {
  const watcher = createNotificationWatcher(store, (event, prefs) =>
    dispatchClientNotification(event, prefs, client),
  );
  effect(() => {
    watcher.check();
  });
}

// ============================================================================
// 2. Layout Panel Destinations
// ============================================================================

export function resolvePanelDestinations(
  settings: Pick<AppSettings, "panelDestinations">,
): Record<LayoutDestinationSource, PanelDestination> {
  return {
    ...DEFAULT_PANEL_DESTINATIONS,
    ...settings.panelDestinations,
  };
}

export function updatePanelDestination(
  store: Pick<AitStorePort, "settings" | "updateSettings">,
  source: LayoutDestinationSource,
  destination: PanelDestination,
): void {
  const next = {
    ...resolvePanelDestinations(store.settings()),
    [source]: destination,
  };
  store.updateSettings({ panelDestinations: next });
}

// ============================================================================
// 3. Service URLs & Browser Preferences
// ============================================================================

export const BROWSER_SEARCH_ENGINES: readonly BrowserSearchEngine[] = [
  "Bing",
  "Google",
  "Baidu",
  "Custom",
];

const BROWSER_SEARCH_TEMPLATES: Record<Exclude<BrowserSearchEngine, "Custom">, string> = {
  Bing: "https://www.bing.com/search?q=%s",
  Google: "https://www.google.com/search?q=%s",
  Baidu: "https://www.baidu.com/s?wd=%s",
};

/** A search template is an http(s) URL containing `%s` for the query (matches upstream). */
export function isBrowserSearchTemplate(value: string): boolean {
  const template = value.trim();
  if (!template.includes("%s")) return false;
  try {
    const { protocol } = new URL(template.replaceAll("%s", "query"));
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function resolveBrowserSearchEngine(
  settings: Pick<AppSettings, "browserSearchEngine">,
): BrowserSearchEngine {
  const value = settings.browserSearchEngine;
  return value && BROWSER_SEARCH_ENGINES.includes(value) ? value : "Bing";
}

export function resolveBrowserSearchTemplate(
  settings: Pick<AppSettings, "browserSearchEngine" | "browserCustomSearchUrl">,
): string {
  const engine = resolveBrowserSearchEngine(settings);
  if (engine !== "Custom") return BROWSER_SEARCH_TEMPLATES[engine];
  const custom = settings.browserCustomSearchUrl ?? "";
  return isBrowserSearchTemplate(custom) ? custom.trim() : BROWSER_SEARCH_TEMPLATES.Bing;
}

export function resolveBrowserShowAgentCursor(
  settings: Pick<AppSettings, "browserShowAgentCursor">,
): boolean {
  return settings.browserShowAgentCursor !== false;
}

export function resolveServiceUrlMode(settings: Pick<AppSettings, "serviceUrlMode">): ServiceUrlMode {
  return settings.serviceUrlMode === "system" ? "system" : "in-app";
}

export function resolveBrowserIncognito(settings: Pick<AppSettings, "browserIncognito">): boolean {
  return settings.browserIncognito === true;
}

export interface OpenServiceUrlDeps {
  readonly settings: Pick<AppSettings, "serviceUrlMode">;
  readonly openInApp: (url: string) => void;
  readonly openExternal?: (url: string) => Promise<{ readonly opened: boolean }>;
}

export async function openServiceUrl(
  url: string,
  deps: OpenServiceUrlDeps,
): Promise<ServiceUrlMode> {
  const mode = resolveServiceUrlMode(deps.settings);
  if (mode === "system") {
    const opener = deps.openExternal ?? openUrl;
    const result = await opener(url);
    if (!result.opened) {
      throw new Error("No system browser is available to open this URL.");
    }
    return "system";
  }
  deps.openInApp(url);
  return "in-app";
}

export interface ClearBrowserDataResult {
  readonly ok: boolean;
  readonly clearedTabs: number;
  readonly failedTabs: number;
  readonly message: string;
}

export function clearAllBrowserData(
  clearSessions: () => { clearedTabs: number; failedTabs: number } = clearAllBrowserSessions,
): ClearBrowserDataResult {
  const { clearedTabs, failedTabs } = clearSessions();
  if (failedTabs > 0) {
    return {
      ok: false,
      clearedTabs,
      failedTabs,
      message: `Cleared session storage for ${clearedTabs} tab(s); ${failedTabs} tab(s) could not be cleared. Persistent cookies and HTTP cache cannot be cleared by this runtime.`,
    };
  }
  if (clearedTabs > 0) {
    return {
      ok: true,
      clearedTabs,
      failedTabs,
      message: `Cleared active session storage for ${clearedTabs} open browser tab(s). Persistent cookies and HTTP cache cannot be cleared by this runtime.`,
    };
  }
  return {
    ok: true,
    clearedTabs,
    failedTabs,
    message:
      "No open browser tabs to clear. Persistent cookies and HTTP cache cannot be cleared by this runtime.",
  };
}

// ============================================================================
// 4. About / Version & Updates
// ============================================================================

export interface ClientVersionInfo {
  readonly version: string | null;
  readonly build: number | null;
  readonly nshVersion: string | null;
  readonly development: boolean;
}

export function readClientVersionInfo(deps?: {
  readonly shellInfo?: () => { version?: string | null; build?: number | null; nshVersion: string };
  readonly appInfo?: () => { version: string | null; build: number | null; development: boolean };
}): ClientVersionInfo {
  let shell: { version?: string | null; build?: number | null; nshVersion: string } | null = null;
  let app: { version: string | null; build: number | null; development: boolean } | null = null;
  try {
    shell = (deps?.shellInfo ?? shellInfo)();
  } catch {
    shell = null;
  }
  try {
    app = (deps?.appInfo ?? appInfo)();
  } catch {
    app = null;
  }
  return {
    version: app?.version ?? shell?.version ?? null,
    build: app?.build ?? shell?.build ?? null,
    nshVersion: shell?.nshVersion ?? null,
    development: app?.development ?? false,
  };
}

export function formatClientVersionDescription(info: ClientVersionInfo, os: string): string {
  const parts: string[] = [];
  if (info.version) {
    parts.push(info.development ? `v${info.version} (dev)` : `v${info.version}`);
  } else {
    parts.push(info.development ? "Development build" : "Version unavailable");
  }
  if (info.nshVersion) parts.push(`NSH ${info.nshVersion}`);
  if (os) parts.push(os);
  return parts.join(" · ");
}

/**
 * Compares a host daemon version against the client's app version (never `nshVersion`).
 * Returns `null` when either version is unavailable so callers do not report false alignment.
 */
export function isHostVersionAligned(
  clientVersion: string | null,
  daemonVersion: string | undefined,
): boolean | null {
  if (!clientVersion || !daemonVersion) return null;
  return daemonVersion === clientVersion;
}

export type UpdateCheckResult =
  | { readonly status: "available"; readonly version: string; readonly message: string; readonly update: AppUpdate }
  | { readonly status: "up-to-date"; readonly message: string }
  | { readonly status: "unconfigured"; readonly message: string }
  | { readonly status: "unavailable"; readonly message: string }
  | { readonly status: "error"; readonly message: string };

export async function checkClientUpdate(
  channel: "stable" | "beta",
  deps?: {
    readonly checkForUpdate?: (options: { channel: "stable" | "beta" }) => Promise<AppUpdate | null>;
    readonly shellInfo?: () => { readonly version?: string | null };
    readonly development?: boolean;
  },
): Promise<UpdateCheckResult> {
  // When using the real updater (or an explicit shellInfo reader), report unconfigured honestly
  // rather than claiming the client is on the latest version.
  if (!deps?.checkForUpdate || deps.shellInfo) {
    const readInfo = deps?.shellInfo ?? shellInfo;
    if (!deps?.development && !hasConfiguredUpdater(readInfo)) {
      return {
        status: "unconfigured",
        message: "No update source is configured for this build.",
      };
    }
  }
  const checker = deps?.checkForUpdate ?? checkForUpdate;
  try {
    const update = await checker({ channel });
    if (update) {
      return {
        status: "available",
        version: update.version,
        message: update.canInstall
          ? `Update v${update.version} is available.`
          : `Update v${update.version} is available for manual download.`,
        update,
      };
    }
    if (deps?.development) {
      return {
        status: "unavailable",
        message: "Update checks are unavailable in development builds.",
      };
    }
    return {
      status: "up-to-date",
      message: "You are on the latest version.",
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
