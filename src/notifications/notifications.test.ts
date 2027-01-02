// Unit tests for src/notifications/: merge by id, active toast cap, foreground suppression,
// 200-item persistence, corrupt storage resilience, secret/message scrubbing, host/account cleanup,
// source registration, and 15s steady host disconnect/recovery watcher.

import { describe, expect, test } from "nsh/test";

import { InfoIcon } from "@/ui";

import { formatNotificationTime, groupNotificationsByDay } from "./NotificationCenterPanel";
import { scrubNotificationText } from "./sanitize";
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
import { HostConnectionWatcher, isTargetCurrentlyVisible } from "./watchers";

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
    expect(restored.records()[0]!.body!.length).toBeLessThanOrEqual(160);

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

  test("scrubs JWTs, GitHub tokens, Bearer headers, and query params", () => {
    const dirty =
      "Failed with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890 and ghp_abcdefghijklmnopqrstuvwxyz1234 and api_key=mysecretvalue";
    const cleaned = scrubNotificationText(dirty, 200);
    expect(cleaned).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(cleaned).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz1234");
    expect(cleaned).not.toContain("mysecretvalue");
    expect(cleaned).toContain("[redacted]");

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
