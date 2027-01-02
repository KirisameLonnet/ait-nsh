// Unit tests for src/notifications/: merge by id, active toast cap, foreground suppression,
// 200-item persistence, corrupt storage resilience, secret/message scrubbing, host/account cleanup,
// source registration, and 15s steady host disconnect/recovery watcher.

import { effect, signal, untracked } from "nsh";
import { describe, expect, test } from "nsh/test";

import type { LoadState, WorkspaceScriptDescriptor } from "@/contracts";
import { InfoIcon } from "@/ui";

import { formatNotificationTime, groupNotificationsByDay } from "./NotificationCenterPanel";
import { MAX_BODY_LENGTH, scrubNotificationText, stableNotificationHash } from "./sanitize";
import {
  getNotificationSource,
  registerNotificationSource,
  unregisterNotificationSource,
} from "./sources";
import {
  MAX_PERSISTED_NOTIFICATIONS,
  NOTIFICATIONS_STORAGE_KEY,
  parseNotifications,
  serializeNotifications,
  serializeNotificationState,
} from "./storage";
import {
  createNotificationStore,
  INFO_DURATION_MS,
  WARNING_DURATION_MS,
} from "./store";
import type {
  NotificationNavigateContext,
  NotificationRecord,
  NotificationStorageAdapter,
  NotificationToastSink,
} from "./types";
import {
  HostConnectionWatcher,
  isTargetCurrentlyVisible,
  WorkspaceScriptsWatcher,
} from "./watchers";

function createMemoryStorage(initial?: Record<string, string>): NotificationStorageAdapter & {
  readonly data: Map<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    data,
    async getItem(key: string) {
      return data.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      data.set(key, value);
    },
    async removeItem(key: string) {
      data.delete(key);
    },
  };
}

function createFakeSink() {
  const presented: NotificationRecord[] = [];
  const updated: NotificationRecord[] = [];
  const dismissed: (string | undefined)[] = [];
  const sink: NotificationToastSink = {
    present: (record) => presented.push(record),
    update: (record) => updated.push(record),
    dismiss: (id) => dismissed.push(id),
  };
  return { sink, presented, updated, dismissed };
}

describe("notification store core behaviors", () => {
  test("merges notifications with the same id instead of stacking duplicates", () => {
    const store = createNotificationStore({ persist: false, now: () => 1_000 });
    const fake = createFakeSink();
    store.setToastSink(fake.sink);

    const id1 = store.notify({
      id: "build-job",
      source: "script",
      level: "warning",
      title: "Build warning",
      body: "1 warning",
    });
    const id2 = store.notify({
      id: "build-job",
      source: "script",
      level: "error",
      title: "Build failed",
      body: "Exit code 1",
    });

    expect(id1).toBe("build-job");
    expect(id2).toBe("build-job");
    expect(store.records().length).toBe(1);
    expect(store.records()[0]!.title).toBe("Build failed");
    expect(store.records()[0]!.level).toBe("error");
    expect(store.records()[0]!.sticky).toBe(true);
    expect(store.activeToastIds()).toEqual(["build-job"]);
    expect(fake.presented.length).toBe(1);
    expect(fake.updated.length).toBe(1);

    // Explicit `update(id, patch)` updates in place without duplicating.
    expect(store.update("build-job", { progress: 0.75, body: "Retrying" })).toBe(true);
    expect(store.records()[0]!.progress).toBe(0.75);
    expect(store.records()[0]!.body).toBe("Retrying");
    expect(store.update("missing-id", { title: "Nope" })).toBe(false);
  });

  test("enforces max 3 simultaneous active cards while keeping all items in Notification Center", () => {
    let t = 1_000;
    const store = createNotificationStore({ persist: false, now: () => (t += 10) });
    const fake = createFakeSink();
    store.setToastSink(fake.sink);

    store.notify({ id: "n1", source: "agent", level: "info", title: "One" });
    store.notify({ id: "n2", source: "agent", level: "warning", title: "Two" });
    store.notify({ id: "n3", source: "agent", level: "info", title: "Three" });
    store.notify({ id: "n4", source: "git", level: "error", title: "Four" });

    expect(store.activeToastIds()).toEqual(["n2", "n3", "n4"]);
    expect(fake.dismissed).toContain("n1");
    expect(store.records().length).toBe(4);
    expect(store.unreadCount()).toBe(4);
  });

  test("assigns default durations (info 5s, warning 8s, error & attention sticky)", () => {
    const store = createNotificationStore({ persist: false });
    store.notify({ id: "i", source: "agent", level: "info", title: "Info" });
    store.notify({ id: "w", source: "host", level: "warning", title: "Warn" });
    store.notify({ id: "e", source: "git", level: "error", title: "Error" });
    store.notify({ id: "a", source: "approval", level: "attention", title: "Approve" });

    const byId = new Map(store.records().map((r) => [r.id, r]));
    expect(byId.get("i")!.durationMs).toBe(INFO_DURATION_MS);
    expect(byId.get("i")!.sticky).toBe(false);
    expect(byId.get("w")!.durationMs).toBe(WARNING_DURATION_MS);
    expect(byId.get("w")!.sticky).toBe(false);
    expect(byId.get("e")!.sticky).toBe(true);
    expect(byId.get("e")!.durationMs).toBe(Number.POSITIVE_INFINITY);
    expect(byId.get("a")!.sticky).toBe(true);
    expect(byId.get("a")!.durationMs).toBe(Number.POSITIVE_INFINITY);
  });

  test("suppresses floating card when target session is already visible in foreground, still enters center", () => {
    const store = createNotificationStore({ persist: false });
    const fake = createFakeSink();
    store.setToastSink(fake.sink);
    store.setVisibilityChecker((record) =>
      isTargetCurrentlyVisible(record, {
        appActive: true,
        windowFocused: true,
        settingsOpen: false,
        activeServerId: "srv-1",
        activeWorkspaceId: "ws-1",
        visiblePanels: [
          {
            panelId: "p-1",
            serverId: "srv-1",
            workspaceId: "ws-1",
            zone: "center",
            target: { kind: "agent", agentId: "agent-1" },
          },
        ],
      }),
    );

    // Same visible agent -> suppressed from toast stack, recorded in center.
    store.notify({
      id: "same-agent",
      source: "agent",
      level: "success",
      title: "Agent finished",
      scope: { serverId: "srv-1", workspaceId: "ws-1", agentId: "agent-1" },
    });
    expect(fake.presented.length).toBe(0);
    expect(store.activeToastIds()).toEqual([]);
    expect(store.records().length).toBe(1);

    // Different agent -> pops toast card.
    store.notify({
      id: "other-agent",
      source: "agent",
      level: "success",
      title: "Background agent finished",
      scope: { serverId: "srv-1", workspaceId: "ws-1", agentId: "agent-2" },
    });
    expect(fake.presented.length).toBe(1);
    expect(store.activeToastIds()).toEqual(["other-agent"]);
    expect(store.records().length).toBe(2);
  });

  test("does not suppress when window is unfocused, backgrounded, or covered by settings", () => {
    const sample: NotificationRecord = {
      id: "a1",
      source: "agent",
      level: "info",
      title: "Done",
      scope: { serverId: "s1", workspaceId: "w1", agentId: "ag1" },
      sticky: false,
      durationMs: 5_000,
      createdAt: 1,
      updatedAt: 1,
      read: false,
    };
    const panel = {
      panelId: "p1",
      serverId: "s1",
      workspaceId: "w1",
      zone: "center" as const,
      target: { kind: "agent" as const, agentId: "ag1" },
    };
    expect(
      isTargetCurrentlyVisible(sample, {
        appActive: true,
        windowFocused: false,
        settingsOpen: false,
        activeServerId: "s1",
        activeWorkspaceId: "w1",
        visiblePanels: [panel],
      }),
    ).toBe(false);
    expect(
      isTargetCurrentlyVisible(sample, {
        appActive: false,
        windowFocused: true,
        settingsOpen: false,
        activeServerId: "s1",
        activeWorkspaceId: "w1",
        visiblePanels: [panel],
      }),
    ).toBe(false);
    expect(
      isTargetCurrentlyVisible(sample, {
        appActive: true,
        windowFocused: true,
        settingsOpen: true,
        activeServerId: "s1",
        activeWorkspaceId: "w1",
        visiblePanels: [panel],
      }),
    ).toBe(false);
  });

  test("supports registering a custom source in one place with click navigation", () => {
    const jumps: string[] = [];
    registerNotificationSource({
      id: "custom-ci",
      label: "CI",
      icon: InfoIcon,
      defaultLevel: "warning",
      onOpen: (record, nav) => {
        jumps.push(record.id);
        nav.openSettings("general", record.scope?.serverId);
      },
    });
    try {
      expect(getNotificationSource("custom-ci")?.label).toBe("CI");
      const store = createNotificationStore({ persist: false });
      const openedSettings: string[] = [];
      store.setNavigator({
        store: {} as NotificationNavigateContext["store"],
        openTarget: () => {},
        selectWorkspace: () => {},
        openSettings: (section) => openedSettings.push(section ?? ""),
      });

      const id = store.notify({
        id: "ci-1",
        source: "custom-ci",
        title: "Pipeline slowed down",
        scope: { serverId: "srv-a" },
      });
      expect(store.records()[0]!.level).toBe("warning");
      expect(store.open(id)).toBe(true);
      expect(jumps).toEqual(["ci-1"]);
      expect(openedSettings).toEqual(["general"]);
      expect(store.records()[0]!.read).toBe(true);
    } finally {
      unregisterNotificationSource("custom-ci");
    }
  });
});

describe("persistence, scrubbing, and corrupt storage", () => {
  test("persists at most 200 items, strips secrets & full transcripts, and cleans up by host/account", async () => {
    const storage = createMemoryStorage();
    let t = 10_000;
    const store = createNotificationStore({ storage, now: () => (t += 1) });
    store.setAccountKey("center:acct-1");

    for (let i = 0; i < 215; i += 1) {
      store.notify({
        id: `item-${i}`,
        source: "agent",
        title: `Task ${i}`,
        body: `Bearer sk-secret123456789012345 token=abc123def ${"word ".repeat(60)}`,
        scope: { serverId: i % 2 === 0 ? "host-a" : "host-b" },
      });
    }

    expect(store.records().length).toBe(MAX_PERSISTED_NOTIFICATIONS);
    await Promise.resolve();
    const savedRaw = storage.data.get(NOTIFICATIONS_STORAGE_KEY)!;
    expect(savedRaw).toBeTruthy();
    expect(savedRaw).not.toContain("sk-secret123456789012345");
    expect(savedRaw).not.toContain("abc123def");

    // Restoring into a fresh store recovers the latest 200 items.
    const restored = createNotificationStore({ storage });
    await restored.restore();
    expect(restored.records().length).toBe(MAX_PERSISTED_NOTIFICATIONS);
    expect(restored.records()[0]!.id).toBe("item-214");
    expect(restored.records()[0]!.body!.length).toBeLessThanOrEqual(MAX_BODY_LENGTH);

    // Clear by host removes only that host's notifications.
    restored.clearForHost("host-a");
    expect(restored.records().every((r) => r.scope?.serverId !== "host-a")).toBe(true);
    expect(restored.records().length).toBeGreaterThan(0);

    // Clear by account (or switching account) wipes previous account's items.
    restored.clearForAccount("center:acct-1");
    expect(restored.records().length).toBe(0);
  });

  test("recovers gracefully from corrupt, wrong-version, or throwing storage", async () => {
    expect(parseNotifications("{not valid json")).toEqual([]);
    expect(parseNotifications(JSON.stringify({ version: 99, items: [] }))).toEqual([]);
    expect(parseNotifications(JSON.stringify({ version: 1, items: [null, 42, { id: "" }] }))).toEqual([]);

    const corruptStorage = createMemoryStorage({
      [NOTIFICATIONS_STORAGE_KEY]: "<<<corrupted>>>",
    });
    const store = createNotificationStore({ storage: corruptStorage });
    await store.restore();
    expect(store.records()).toEqual([]);

    const throwingStorage: NotificationStorageAdapter = {
      async getItem() {
        throw new Error("disk error");
      },
      async setItem() {
        throw new Error("quota exceeded");
      },
    };
    const resilient = createNotificationStore({ storage: throwingStorage });
    await resilient.restore();
    resilient.notify({ id: "safe", source: "system", title: "Still works" });
    expect(resilient.records().length).toBe(1);
  });

  test("scrubs URL creds, GitLab/GitHub/JWT tokens, *_TOKEN/*_SECRET/*_KEY/*_PASSWORD, JSON keys, and CLI flags", async () => {
    const fakeJwt = ["eyJ", "hbGciOiJIUzI1NiJ9", ".", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", ".", "demoSig1234567890"].join("");
    const fakeGh = ["gh", "p_", "demo00001111222233334444"].join("");
    const fakeGl = ["gl", "pat-", "demo000011112222"].join("");
    const fakeUrlPass = ["demo", "UrlPass99"].join("");
    const fakeGhEnv = ["demo", "GhEnvTok77"].join("");
    const fakeClientSec = ["demo", "ClientSec88"].join("");
    const fakeAppKey = ["demo", "AppKey66"].join("");
    const fakeDbPass = ["demo", "DbPass55"].join("");
    const fakeJsonPass = ["demo", "JsonPass44"].join("");
    const fakeCliTok = ["demo", "CliTok33"].join("");
    const fakeCliPass = ["demo", "CliPass22"].join("");

    const samples = [
      `https://alice:${fakeUrlPass}@git.example.com/org/repo.git`,
      `oauth2:${fakeGl}@gitlab.example.com/group/proj.git`,
      `Bearer ${fakeJwt} and ${fakeGh} and ${fakeGl}`,
      `GITHUB_TOKEN=${fakeGhEnv} client_secret=${fakeClientSec} MY_APP_KEY=${fakeAppKey} DB_PASSWORD=${fakeDbPass}`,
      `{"password": "${fakeJsonPass}", "client_secret": "${fakeClientSec}"}`,
      `ait login --token ${fakeCliTok} --password ${fakeCliPass}`,
    ];

    const secrets = [
      fakeJwt,
      fakeGh,
      fakeGl,
      fakeUrlPass,
      fakeGhEnv,
      fakeClientSec,
      fakeAppKey,
      fakeDbPass,
      fakeJsonPass,
      fakeCliTok,
      fakeCliPass,
    ];

    const storage = createMemoryStorage();
    const store = createNotificationStore({ storage });
    for (let i = 0; i < samples.length; i += 1) {
      const cleaned = scrubNotificationText(samples[i]!, 280);
      for (const secret of secrets) {
        expect(cleaned).not.toContain(secret);
      }
      expect(cleaned).toContain("[redacted]");
      store.notify({ id: `sec-${i}`, source: "system", title: "Error", body: samples[i]! });
    }
    await Promise.resolve();
    const persistedRaw = storage.data.get(NOTIFICATIONS_STORAGE_KEY) ?? "";
    for (const secret of secrets) {
      expect(persistedRaw).not.toContain(secret);
    }

    // Regular mailto links are not treated as credentials.
    expect(scrubNotificationText("Contact mailto:support@example.com for help", 200)).toContain(
      "mailto:support@example.com",
    );

    // Serialized payload never stores callbacks.
    const raw = serializeNotifications([
      {
        id: "x",
        source: "git",
        level: "error",
        title: "Push failed",
        actions: [{ label: "Retry", onPress: () => {} }],
        sticky: true,
        durationMs: Number.POSITIVE_INFINITY,
        createdAt: 100,
        updatedAt: 100,
        read: false,
      },
    ]);
    expect(raw).not.toContain("Retry");
  });

  test("clears untagged startup items on sign-out, filters stale account data across restart, and preserves pre-restore cleanup", async () => {
    // 1. Items created before account id resolves are cleared on sign-out.
    const s1 = createMemoryStorage();
    const live = createNotificationStore({ storage: s1 });
    live.notify({ id: "pre-auth", source: "agent", title: "Created before account resolved" });
    live.setAccountKey("center:acct-a");
    live.notify({ id: "acct-a-1", source: "agent", title: "Account A item" });
    live.setAccountKey(null);
    expect(live.records()).toEqual([]);

    // 2. App closed under Account A, reopened under Account B -> stale Account A items (including untagged) are dropped.
    const savedForA = serializeNotificationState(
      [
        {
          id: "old-a-tagged",
          source: "agent",
          level: "info",
          title: "Old A tagged",
          sticky: false,
          durationMs: 5_000,
          createdAt: 10,
          updatedAt: 10,
          read: false,
          accountKey: "center:acct-a",
        },
        {
          id: "old-a-untagged",
          source: "agent",
          level: "info",
          title: "Old A untagged",
          sticky: false,
          durationMs: 5_000,
          createdAt: 9,
          updatedAt: 9,
          read: false,
        },
      ],
      "center:acct-a",
    );
    const s2 = createMemoryStorage({ [NOTIFICATIONS_STORAGE_KEY]: savedForA });
    const reopened = createNotificationStore({ storage: s2 });
    await reopened.restore();
    expect(reopened.records().length).toBe(2);
    reopened.setAccountKey("center:acct-b");
    expect(reopened.records()).toEqual([]);

    // 3. Cleanup issued BEFORE slow restore resolves must not be overwritten when restore completes.
    let resolveLoad!: (val: string | null) => void;
    const slowStorage: NotificationStorageAdapter = {
      getItem: () => new Promise<string | null>((r) => { resolveLoad = r; }),
      setItem: async () => {},
    };
    const racing = createNotificationStore({ storage: slowStorage });
    const restoring = racing.restore();
    racing.clearForHost("host-removed");
    racing.setAccountKey("center:acct-b");
    resolveLoad(
      serializeNotificationState(
        [
          {
            id: "from-removed-host",
            source: "git",
            level: "error",
            title: "Stale host error",
            scope: { serverId: "host-removed" },
            sticky: true,
            durationMs: Number.POSITIVE_INFINITY,
            createdAt: 20,
            updatedAt: 20,
            read: false,
            accountKey: "center:acct-b",
          },
          {
            id: "from-other-acct",
            source: "agent",
            level: "info",
            title: "Other account",
            sticky: false,
            durationMs: 5_000,
            createdAt: 19,
            updatedAt: 19,
            read: false,
            accountKey: "center:acct-a",
          },
          {
            id: "valid-acct-b",
            source: "agent",
            level: "info",
            title: "Keep me",
            scope: { serverId: "host-keep" },
            sticky: false,
            durationMs: 5_000,
            createdAt: 18,
            updatedAt: 18,
            read: false,
            accountKey: "center:acct-b",
          },
        ],
        "center:acct-b",
      ),
    );
    await restoring;
    expect(racing.records().map((r) => r.id)).toEqual(["valid-acct-b"]);
  });
});

describe("reactive isolation, scripts baseline, and exact terminal visibility", () => {
  test("notify inside untracked actionError effect does not re-fire on focus or panel switches and preserves full body", () => {
    const store = createNotificationStore({ persist: false });
    const fake = createFakeSink();
    store.setToastSink(fake.sink);

    const activePanelSig = signal("panel-1");
    const focusedSig = signal(true);
    store.setVisibilityChecker(() => {
      activePanelSig();
      focusedSig();
      return false;
    });

    const actionErrorSig = signal<string | null>(null);
    let runs = 0;
    effect(() => {
      const message = actionErrorSig();
      if (!message) return;
      runs += 1;
      untracked(() => {
        store.notify({
          id: `action-error:${stableNotificationHash(message)}`,
          source: "system",
          level: "error",
          title: "Action failed",
          body: message,
        });
      });
    });

    const longError = "Failed to synchronize workspace branch because remote origin rejected the fast-forward update.";
    actionErrorSig.set(longError);
    expect(runs).toBe(1);
    expect(fake.presented.length).toBe(1);
    expect(store.records().length).toBe(1);
    expect(store.records()[0]!.title).toBe("Action failed");
    expect(store.records()[0]!.body).toBe(longError);

    // Switching panels or window focus must NOT re-trigger the actionError effect.
    activePanelSig.set("panel-2");
    focusedSig.set(false);
    focusedSig.set(true);
    expect(runs).toBe(1);
    expect(fake.presented.length).toBe(1);
    expect(store.records().length).toBe(1);
  });

  test("WorkspaceScriptsWatcher skips unloaded workspaces, establishes per-workspace ready baseline, and notifies only new failures", () => {
    const store = createNotificationStore({ persist: false });
    const watcher = new WorkspaceScriptsWatcher(store);
    const scriptFetches: string[] = [];

    const states = new Map<string, LoadState | undefined>();
    const scriptsByWs = new Map<string, WorkspaceScriptDescriptor[]>();
    let workspaces: { id: string; serverId: string; title: string }[] = [
      { id: "ws-1", serverId: "srv-1", title: "Workspace 1" },
    ];

    const reader = {
      workspaces: () => workspaces,
      resourceState: (_name: string, scopeId: string) => states.get(scopeId),
      workspaceScripts: (workspaceId: string) => {
        scriptFetches.push(workspaceId);
        return scriptsByWs.get(workspaceId) ?? [];
      },
    };

    // 1. Scripts not loaded yet / loading -> never calls workspaceScripts (zero extra fetches).
    watcher.sync(reader);
    states.set("ws-1", { status: "loading" });
    watcher.sync(reader);
    expect(scriptFetches).toEqual([]);
    expect(store.records().length).toBe(0);

    // 2. First ready snapshot contains an already-failed script -> baseline only, zero notifications.
    states.set("ws-1", { status: "ready" });
    scriptsByWs.set("ws-1", [
      { id: "api", name: "api", kind: "service", command: "npm start", status: "error", exitCode: 1 },
      { id: "web", name: "web", kind: "service", command: "npm run dev", status: "running" },
    ]);
    watcher.sync(reader);
    expect(store.records().length).toBe(0);

    // 3. A second workspace arrives later with an already-failed script -> per-workspace baseline, zero notifications.
    workspaces = [...workspaces, { id: "ws-2", serverId: "srv-1", title: "Workspace 2" }];
    states.set("ws-2", { status: "ready" });
    scriptsByWs.set("ws-2", [
      { id: "worker", name: "worker", kind: "service", command: "cargo run", status: "error", exitCode: 2 },
    ]);
    watcher.sync(reader);
    expect(store.records().length).toBe(0);

    // 4. Subsequent failure on ws-1 ("web" transitions running -> error) -> notifies once; recovery dismisses.
    scriptsByWs.set("ws-1", [
      { id: "api", name: "api", kind: "service", command: "npm start", status: "error", exitCode: 1 },
      { id: "web", name: "web", kind: "service", command: "npm run dev", status: "error", exitCode: 137 },
    ]);
    watcher.sync(reader);
    expect(store.records().length).toBe(1);
    expect(store.records()[0]!.title).toBe("web failed");
    expect(store.records()[0]!.body).toContain("137");
    expect(store.activeToastIds()).toEqual(["script-fail:srv-1:ws-1:web"]);

    scriptsByWs.set("ws-1", [
      { id: "api", name: "api", kind: "service", command: "npm start", status: "error", exitCode: 1 },
      { id: "web", name: "web", kind: "service", command: "npm run dev", status: "running" },
    ]);
    watcher.sync(reader);
    expect(store.activeToastIds()).toEqual([]);
  });

  test("suppresses terminal card only when the exact terminal and server are currently shown", () => {
    const mkTermRecord = (serverId: string, terminalId: string): NotificationRecord => ({
      id: `term-${serverId}-${terminalId}`,
      source: "terminal",
      level: "error",
      title: "Terminal exited abnormally",
      scope: { serverId, workspaceId: "ws-1", terminalId },
      sticky: true,
      durationMs: Number.POSITIVE_INFINITY,
      createdAt: 1,
      updatedAt: 1,
      read: false,
    });
    const mainDockPanel = {
      panelId: "p-main",
      serverId: "srv-1",
      workspaceId: "ws-1",
      zone: "bottom" as const,
      target: { kind: "terminal" as const, terminalId: "main" },
    };

    // Main dock showing term-1 on srv-1: suppresses term-1@srv-1, NOT term-2@srv-1, NOT term-1@srv-2.
    expect(
      isTargetCurrentlyVisible(mkTermRecord("srv-1", "term-1"), {
        appActive: true,
        windowFocused: true,
        settingsOpen: false,
        activeServerId: "srv-1",
        activeWorkspaceId: "ws-1",
        visiblePanels: [mainDockPanel],
        resolveShownTerminalId: () => "srv-1/term-1",
      }),
    ).toBe(true);
    expect(
      isTargetCurrentlyVisible(mkTermRecord("srv-1", "term-2"), {
        appActive: true,
        windowFocused: true,
        settingsOpen: false,
        activeServerId: "srv-1",
        activeWorkspaceId: "ws-1",
        visiblePanels: [mainDockPanel],
        resolveShownTerminalId: () => "srv-1/term-1",
      }),
    ).toBe(false);
    expect(
      isTargetCurrentlyVisible(mkTermRecord("srv-2", "term-1"), {
        appActive: true,
        windowFocused: true,
        settingsOpen: false,
        activeServerId: "srv-1",
        activeWorkspaceId: "ws-1",
        visiblePanels: [mainDockPanel],
        resolveShownTerminalId: () => "srv-1/term-1",
      }),
    ).toBe(false);
    // Without resolveShownTerminalId, the generic "main" dock never blindly suppresses every terminal.
    expect(
      isTargetCurrentlyVisible(mkTermRecord("srv-1", "term-1"), {
        appActive: true,
        windowFocused: true,
        settingsOpen: false,
        activeServerId: "srv-1",
        activeWorkspaceId: "ws-1",
        visiblePanels: [mainDockPanel],
      }),
    ).toBe(false);
  });
});

describe("host disconnect 15s steady grace and grouping helpers", () => {
  test("ignores brief host disconnect under 15s grace and reports sustained drop + recovery", () => {
    const store = createNotificationStore({ persist: false });
    const scheduled = new Map<number, { readonly fn: () => void; readonly ms: number }>();
    let nextId = 1;
    const watcher = new HostConnectionWatcher({
      store,
      schedule: (fn, ms) => {
        const id = nextId++;
        scheduled.set(id, { fn, ms });
        return id;
      },
      cancel: (handle) => {
        scheduled.delete(handle as number);
      },
    });
    try {
      watcher.update([{ id: "h1", name: "Build Box", status: "online" }]);
      // Brief drop followed by immediate recovery -> cancels timer, zero notifications.
      watcher.update([{ id: "h1", name: "Build Box", status: "offline" }]);
      expect(scheduled.size).toBe(1);
      expect([...scheduled.values()][0]!.ms).toBe(15_000);
      watcher.update([{ id: "h1", name: "Build Box", status: "online" }]);
      expect(scheduled.size).toBe(0);
      expect(store.records().length).toBe(0);

      // Sustained drop -> fires after 15s grace, then recovery merges into success.
      watcher.update([{ id: "h1", name: "Build Box", status: "offline", errorMessage: "Timeout" }]);
      expect(scheduled.size).toBe(1);
      const pending = [...scheduled.values()][0]!;
      scheduled.clear();
      pending.fn();

      expect(store.records().length).toBe(1);
      expect(store.records()[0]!.title).toBe("Build Box disconnected");
      expect(store.records()[0]!.sticky).toBe(true);

      watcher.update([{ id: "h1", name: "Build Box", status: "online" }]);
      expect(store.records().length).toBe(1);
      expect(store.records()[0]!.title).toBe("Build Box reconnected");
      expect(store.records()[0]!.level).toBe("success");
      expect(store.records()[0]!.sticky).toBe(false);

      // Removing the host clears its notifications.
      watcher.update([]);
      expect(store.records().length).toBe(0);
    } finally {
      watcher.dispose();
    }
  });

  test("groups notifications into Today and Earlier and formats timestamps", () => {
    const nowMs = new Date(2027, 0, 2, 14, 30, 0).getTime();
    const mk = (id: string, updatedAt: number): NotificationRecord => ({
      id,
      source: "agent",
      level: "info",
      title: id,
      sticky: false,
      durationMs: 5_000,
      createdAt: updatedAt,
      updatedAt,
      read: false,
    });
    const todayItem = mk("today", nowMs - 5 * 60_000);
    const yesterdayItem = mk("yesterday", new Date(2027, 0, 1, 18, 0, 0).getTime());
    const olderItem = mk("older", new Date(2026, 11, 28, 9, 0, 0).getTime());

    const grouped = groupNotificationsByDay([todayItem, yesterdayItem, olderItem], nowMs);
    expect(grouped.today.map((i) => i.id)).toEqual(["today"]);
    expect(grouped.earlier.map((i) => i.id)).toEqual(["yesterday", "older"]);

    expect(formatNotificationTime(nowMs - 10_000, nowMs)).toBe("Just now");
    expect(formatNotificationTime(nowMs - 5 * 60_000, nowMs)).toBe("5m ago");
    expect(formatNotificationTime(yesterdayItem.updatedAt, nowMs)).toBe("Yesterday");
    expect(formatNotificationTime(olderItem.updatedAt, nowMs)).toBe("Dec 28");
  });
});
