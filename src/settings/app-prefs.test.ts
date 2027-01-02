import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";

import {
  type Agent,
  type AppSettings,
  createMockAitStore,
  destinationToPanelZone,
  layoutSourceForTarget,
  type PermissionRequest,
  resolvePanelZone,
  resolvePreferredZone,
  type ScheduleEntry,
  type WorkspaceDescriptor,
} from "@/contracts";

import {
  BROWSER_SEARCH_ENGINES,
  checkClientUpdate,
  clearAllBrowserData,
  createNotificationWatcher,
  DEFAULT_NOTIFICATION_PREFS,
  dispatchClientNotification,
  formatClientVersionDescription,
  isBrowserSearchTemplate,
  isHostVersionAligned,
  openServiceUrl,
  readClientVersionInfo,
  resolveBrowserIncognito,
  resolveBrowserSearchEngine,
  resolveBrowserSearchTemplate,
  resolveBrowserShowAgentCursor,
  resolveNotificationPrefs,
  resolvePanelDestinations,
  resolveServiceUrlMode,
  sendTestClientNotification,
  updateNotificationPref,
  updatePanelDestination,
} from "./app-prefs";

describe("app-prefs notifications", () => {
  test("merges partial saved preferences with defaults", () => {
    expect(resolveNotificationPrefs({ notifications: { sound: false } })).toEqual({
      ...DEFAULT_NOTIFICATION_PREFS,
      sound: false,
    });
  });

  test("dispatches only when enabled and granted, respecting sound flag", async () => {
    const shown: Array<{ id: string; title: string; body?: string | null; silent?: boolean | null }> = [];
    const client = {
      permission: async () => "granted" as const,
      show: async (opts: { id: string; title: string; body?: string | null; silent?: boolean | null }) => {
        shown.push(opts);
        return true;
      },
    };

    const masterOff = await dispatchClientNotification(
      { id: "n0", kind: "completed", title: "Done" },
      { ...DEFAULT_NOTIFICATION_PREFS, enabled: false },
      client,
    );
    expect(masterOff).toBe(false);
    expect(shown.length).toBe(0);

    const disabled = await dispatchClientNotification(
      { id: "n1", kind: "scheduleDone", title: "Done" },
      { ...DEFAULT_NOTIFICATION_PREFS, scheduleDone: false },
      client,
    );
    expect(disabled).toBe(false);
    expect(shown.length).toBe(0);

    const silentSent = await dispatchClientNotification(
      { id: "n2", kind: "completed", title: "Agent finished", body: "Ready" },
      { ...DEFAULT_NOTIFICATION_PREFS, completed: true, sound: false },
      client,
    );
    expect(silentSent).toBe(true);
    expect(shown).toEqual([
      { id: "n2", title: "Agent finished", body: "Ready", silent: true },
    ]);

    const noisySent = await dispatchClientNotification(
      { id: "n3", kind: "failed", title: "Agent failed" },
      { ...DEFAULT_NOTIFICATION_PREFS, failed: true, sound: true },
      client,
    );
    expect(noisySent).toBe(true);
    expect(shown[1]?.silent).toBe(false);

    const denied = await dispatchClientNotification(
      { id: "n4", kind: "needsInput", title: "Approve" },
      DEFAULT_NOTIFICATION_PREFS,
      { permission: async () => "denied", show: client.show },
    );
    expect(denied).toBe(false);
    expect(shown.length).toBe(2);
  });

  test("sendTestClientNotification reports honest status for disabled, denied, unavailable, and errors", async () => {
    const masterOff = await sendTestClientNotification(
      { ...DEFAULT_NOTIFICATION_PREFS, enabled: false },
      {
        permission: async () => "granted",
        requestPermission: async () => "granted",
        show: async () => true,
      },
    );
    expect(masterOff.ok).toBe(false);
    expect(masterOff.message).toContain("Turn notifications on before testing");

    const allOff = {
      enabled: true,
      needsInput: false,
      completed: false,
      failed: false,
      scheduleDone: false,
      sound: true,
    };
    const disabledRes = await sendTestClientNotification(allOff, {
      permission: async () => "granted",
      requestPermission: async () => "granted",
      show: async () => true,
    });
    expect(disabledRes.ok).toBe(false);

    const unavailableRes = await sendTestClientNotification(DEFAULT_NOTIFICATION_PREFS, {
      permission: async () => "unavailable",
      requestPermission: async () => "unavailable",
      show: async () => false,
    });
    expect(unavailableRes.ok).toBe(false);
    expect(unavailableRes.permission).toBe("unavailable");

    const errorRes = await sendTestClientNotification(DEFAULT_NOTIFICATION_PREFS, {
      permission: async () => "granted",
      requestPermission: async () => "granted",
      show: async () => {
        throw new Error("OS notification bus offline");
      },
    });
    expect(errorRes.ok).toBe(false);
    expect(errorRes.message).toContain("OS notification bus offline");

    const okRes = await sendTestClientNotification(DEFAULT_NOTIFICATION_PREFS, {
      permission: async () => "granted",
      requestPermission: async () => "granted",
      show: async () => true,
    });
    expect(okRes.ok).toBe(true);
  });

  test("watcher skips initial snapshot and emits on permission, completion, error, and schedule runs", () => {
    const workspace: WorkspaceDescriptor = {
      id: "ws-1",
      serverId: "srv-1",
      projectId: "proj-1",
      projectName: "Repo",
      title: "Main",
      path: "/repo",
      isolation: "local",
      status: "done",
      unread: false,
      pinned: false,
      updatedAt: 1,
      labelIds: [],
    };
    const baseAgent: Agent = {
      id: "ag-1",
      serverId: "srv-1",
      workspaceId: "ws-1",
      title: "Builder",
      status: "running",
      providerId: "claude",
      modelId: "sonnet",
      modeId: "review",
      unread: false,
      subagents: [],
      createdAt: 1,
      updatedAt: 1,
    };
    const perm: PermissionRequest = {
      id: "p-1",
      agentId: "ag-1",
      kind: "tool",
      title: "Run tests",
      createdAt: 2,
      options: [],
      phase: "open",
    };

    const agentSig = signal<Agent>(baseAgent);
    const permsSig = signal<readonly PermissionRequest[]>([]);
    const schedulesSig = signal<readonly ScheduleEntry[]>([
      {
        id: "sch-1",
        serverId: "srv-1",
        name: "Nightly",
        prompt: "run",
        status: "upcoming",
        cadence: { kind: "every", intervalMinutes: 60 },
        lastRunAt: 100,
        runs: [{ id: "r-1", scheduledFor: 100, startedAt: 100, status: "running" }],
      },
    ]);
    const events: string[] = [];

    const watcher = createNotificationWatcher(
      {
        workspaces: () => [workspace],
        agentsForWorkspace: () => [agentSig()],
        pendingPermissions: () => permsSig(),
        schedules: () => schedulesSig(),
        settings: () => createMockAitStore().settings(),
      },
      (event) => {
        events.push(`${event.kind}:${event.title}`);
      },
    );

    // Baseline snapshot must not spam notifications.
    watcher.check();
    expect(events).toEqual([]);

    // Permission prompt arrives.
    permsSig.set([perm]);
    watcher.check();
    expect(events).toEqual(["needsInput:Builder needs your input"]);

    // Agent finishes turn.
    permsSig.set([]);
    agentSig.set({ ...baseAgent, status: "idle" });
    watcher.check();
    expect(events).toEqual([
      "needsInput:Builder needs your input",
      "completed:Builder finished",
    ]);

    // Agent fails.
    agentSig.set({ ...baseAgent, status: "error" });
    watcher.check();
    expect(events.at(-1)).toBe("failed:Builder failed");

    // Schedule run finishes.
    schedulesSig.set([
      {
        id: "sch-1",
        serverId: "srv-1",
        name: "Nightly",
        prompt: "run",
        status: "upcoming",
        cadence: { kind: "every", intervalMinutes: 60 },
        lastRunAt: 200,
        runs: [{ id: "r-1", scheduledFor: 100, startedAt: 100, endedAt: 200, status: "succeeded" }],
      },
    ]);
    watcher.check();
    expect(events.at(-1)).toBe("scheduleDone:Nightly finished");
  });

  test("updateNotificationPref persists individual toggles into store settings", () => {
    const store = createMockAitStore();
    updateNotificationPref(store, { scheduleDone: true, sound: false });
    expect(resolveNotificationPrefs(store.settings())).toEqual({
      ...DEFAULT_NOTIFICATION_PREFS,
      scheduleDone: true,
      sound: false,
    });
  });
});

describe("app-prefs layout destinations", () => {
  test("maps targets and resolves preferred zone with registration constraints", () => {
    expect(layoutSourceForTarget({ kind: "file", path: "a.ts" })).toBe("explorerFiles");
    expect(layoutSourceForTarget({ kind: "working_diff" })).toBe("diffs");
    expect(layoutSourceForTarget({ kind: "provider_subagent", parentAgentId: "a", subagentId: "b" })).toBe("subagents");
    expect(layoutSourceForTarget({ kind: "pull_request" })).toBe("pullRequests");
    expect(layoutSourceForTarget({ kind: "browser", browserId: "b1" })).toBe(null);
    expect(layoutSourceForTarget({ kind: "terminal", terminalId: "t1" })).toBe(null);
    expect(layoutSourceForTarget({ kind: "settings" })).toBe(null);

    expect(destinationToPanelZone("main")).toBe("center");
    expect(destinationToPanelZone("side")).toBe("right");
    expect(destinationToPanelZone("explorer")).toBe("right");

    const store = createMockAitStore();
    updatePanelDestination(store, "explorerFiles", "side");
    updatePanelDestination(store, "diffFiles", "side");
    updatePanelDestination(store, "pullRequests", "main");
    expect(resolvePanelDestinations(store.settings()).explorerFiles).toBe("side");
    expect(resolvePanelDestinations(store.settings()).diffFiles).toBe("side");
    expect(resolvePanelDestinations(store.settings()).pullRequests).toBe("main");
    const preferred = resolvePreferredZone(store.settings(), { kind: "file", path: "a.ts" });
    expect(preferred).toBe("right");
    expect(resolvePreferredZone(store.settings(), { kind: "file", path: "a.ts" }, "chatFiles")).toBe("center");
    expect(resolvePreferredZone(store.settings(), { kind: "file", path: "a.ts" }, "diffFiles")).toBe("right");
    expect(resolvePanelZone({ allowedZones: ["center", "right"] }, undefined, preferred)).toBe("right");
    expect(resolvePanelZone({ allowedZones: ["center", "right"] }, "center", preferred)).toBe("center");
    expect(resolvePanelZone({ allowedZones: ["center"] }, undefined, preferred)).toBe("center");
  });
});

describe("app-prefs service urls & browser", () => {
  test("routes service URLs according to persisted preference", async () => {
    const openedInApp: string[] = [];
    const openedExternal: string[] = [];

    const inApp = await openServiceUrl("http://localhost:3000", {
      settings: { serviceUrlMode: "in-app" },
      openInApp: (url) => openedInApp.push(url),
      openExternal: async (url) => {
        openedExternal.push(url);
        return { opened: true };
      },
    });
    expect(inApp).toBe("in-app");
    expect(openedInApp).toEqual(["http://localhost:3000"]);
    expect(openedExternal).toEqual([]);

    const system = await openServiceUrl("http://localhost:4000", {
      settings: { serviceUrlMode: "system" },
      openInApp: (url) => openedInApp.push(url),
      openExternal: async (url) => {
        openedExternal.push(url);
        return { opened: true };
      },
    });
    expect(system).toBe("system");
    expect(openedExternal).toEqual(["http://localhost:4000"]);

    expect(resolveServiceUrlMode({} as Pick<AppSettings, "serviceUrlMode">)).toBe("in-app");
    expect(resolveBrowserIncognito({ browserIncognito: true })).toBe(true);
    expect(resolveBrowserIncognito({} as Pick<AppSettings, "browserIncognito">)).toBe(false);
  });

  test("validates custom search URL templates and resolves search engines", () => {
    expect(BROWSER_SEARCH_ENGINES).toEqual(["Bing", "Google", "Baidu", "Custom"]);
    expect(isBrowserSearchTemplate("https://duckduckgo.com/?q=%s")).toBe(true);
    expect(isBrowserSearchTemplate("http://localhost:8080/search?q=%s")).toBe(true);
    expect(isBrowserSearchTemplate("https://duckduckgo.com/")).toBe(false);
    expect(isBrowserSearchTemplate("javascript:alert(%s)")).toBe(false);
    expect(isBrowserSearchTemplate("not a url %s")).toBe(false);

    expect(resolveBrowserSearchEngine({})).toBe("Bing");
    expect(resolveBrowserSearchTemplate({ browserSearchEngine: "Google" })).toBe(
      "https://www.google.com/search?q=%s",
    );
    expect(
      resolveBrowserSearchTemplate({
        browserSearchEngine: "Custom",
        browserCustomSearchUrl: "https://kagi.com/search?q=%s",
      }),
    ).toBe("https://kagi.com/search?q=%s");
    expect(
      resolveBrowserSearchTemplate({
        browserSearchEngine: "Custom",
        browserCustomSearchUrl: "invalid",
      }),
    ).toBe("https://www.bing.com/search?q=%s");
    expect(resolveBrowserShowAgentCursor({})).toBe(true);
    expect(resolveBrowserShowAgentCursor({ browserShowAgentCursor: false })).toBe(false);
  });

  test("clearAllBrowserData reports honest results without fake cache-cleared copy", () => {
    const empty = clearAllBrowserData(() => ({ clearedTabs: 0, failedTabs: 0 }));
    expect(empty.ok).toBe(true);
    expect(empty.message).toContain("No open browser tabs");
    expect(empty.message).toContain("cannot be cleared");

    const cleared = clearAllBrowserData(() => ({ clearedTabs: 2, failedTabs: 0 }));
    expect(cleared.ok).toBe(true);
    expect(cleared.message).toContain("2 open browser tab(s)");

    const failed = clearAllBrowserData(() => ({ clearedTabs: 1, failedTabs: 1 }));
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain("1 tab(s) could not be cleared");
  });
});

describe("app-prefs about & updates", () => {
  test("reads truthful version info and compares host daemon against app version", () => {
    const info = readClientVersionInfo({
      shellInfo: () => ({ version: null, build: null, nshVersion: "0.12.0" }),
      appInfo: () => ({ version: "0.4.3", build: 12, development: true }),
    });
    expect(info.version).toBe("0.4.3");
    expect(info.nshVersion).toBe("0.12.0");
    expect(formatClientVersionDescription(info, "linux")).toBe("v0.4.3 (dev) · NSH 0.12.0 · linux");

    // Must compare against app version (0.4.3), NOT nshVersion (0.12.0).
    expect(isHostVersionAligned("0.4.3", "0.4.3")).toBe(true);
    expect(isHostVersionAligned("0.4.3", "0.12.0")).toBe(false);
    expect(isHostVersionAligned(null, "0.4.3")).toBe(null);
    expect(isHostVersionAligned("0.4.3", undefined)).toBe(null);

    const unknown = readClientVersionInfo({
      shellInfo: () => {
        throw new Error("no shell");
      },
      appInfo: () => {
        throw new Error("no app");
      },
    });
    expect(unknown.version).toBe(null);
    expect(unknown.nshVersion).toBe(null);
    expect(formatClientVersionDescription(unknown, "linux")).toBe("Version unavailable · linux");
  });

  test("checkClientUpdate distinguishes available, up-to-date, dev-unavailable, and real errors", async () => {
    const available = await checkClientUpdate("beta", {
      checkForUpdate: async () => ({
        version: "0.5.0",
        url: "https://example.com/ait.tar.gz",
        canInstall: true,
        shell: false,
      }),
    });
    expect(available.status).toBe("available");
    expect(available.message).toContain("0.5.0");

    const upToDate = await checkClientUpdate("stable", {
      development: false,
      checkForUpdate: async () => null,
    });
    expect(upToDate.status).toBe("up-to-date");

    const dev = await checkClientUpdate("stable", {
      development: true,
      checkForUpdate: async () => null,
    });
    expect(dev.status).toBe("unavailable");

    const failed = await checkClientUpdate("stable", {
      development: true,
      checkForUpdate: async () => {
        throw new Error("signature verification failed");
      },
    });
    expect(failed.status).toBe("error");
    expect(failed.message).toContain("signature verification failed");
  });
});
