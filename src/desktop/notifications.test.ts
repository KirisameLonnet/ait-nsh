import { describe, expect, test } from "nsh/test";
import type { NotificationPress, ShowNotificationOptions } from "nsh";

import { createMockAitStore } from "@/contracts";
import {
  attachNotificationPressHandler,
  buildAgentNotificationPayload,
  countAttentionBadge,
  decodeAgentNotificationId,
  dispatchAgentNotification,
  encodeAgentNotificationId,
  NotificationDeduper,
  stripMarkdownToText,
  syncAppBadge,
} from "./notifications";

const allOn = {
  enabled: true,
  needsInput: true,
  completed: true,
  failed: true,
  scheduleDone: true,
  sound: true,
};

describe("desktop notifications", () => {
  test("encodes and decodes agent notification ids safely", () => {
    const target = {
      kind: "agent" as const,
      serverId: "srv/1:local",
      workspaceId: "ws:main",
      agentId: "ag-42",
    };
    const encoded = encodeAgentNotificationId(target);
    expect(decodeAgentNotificationId(encoded)).toEqual(target);
    expect(decodeAgentNotificationId("ait:test")).toBe(null);
    expect(decodeAgentNotificationId("ait:agent:only:two")).toBe(null);
    expect(decodeAgentNotificationId("ait:agent:%E0%A4%A:ws:ag")).toBe(null);
    expect(decodeAgentNotificationId("ait:agent::ws:ag")).toBe(null);
  });

  test("strips markdown and distinguishes permission vs question without action buttons", () => {
    expect(stripMarkdownToText("## Hello **world** [link](https://example.com) `code`")).toBe(
      "Hello world link code",
    );

    const perm = buildAgentNotificationPayload({
      reason: "permission",
      serverId: "s1",
      workspaceId: "w1",
      agentId: "a1",
      title: "Builder",
      permissionTitle: "Run command",
      permissionDescription: "git status",
    });
    expect(perm.title).toBe("Builder needs permission");
    expect(perm.body).toBe("Run command - git status");
    expect("actions" in perm).toBe(false);

    const question = buildAgentNotificationPayload({
      reason: "question",
      serverId: "s1",
      workspaceId: "w1",
      agentId: "a1",
      title: "Builder",
      permissionTitle: "Which branch?",
    });
    expect(question.title).toBe("Builder has a question");
    expect(question.body).toBe("Which branch?");
  });

  test("suppresses foreground active agent and does not consume dedup window", async () => {
    const shown: ShowNotificationOptions[] = [];
    const deduper = new NotificationDeduper();
    const client = {
      permission: async () => "granted" as const,
      show: async (opts: ShowNotificationOptions) => {
        shown.push(opts);
        return true;
      },
    };
    const input = {
      reason: "finished" as const,
      serverId: "s1",
      workspaceId: "w1",
      agentId: "a1",
      title: "Worker",
      assistantMessage: "Done!",
    };

    // Active focused window viewing same agent: suppressed, dedup NOT consumed.
    const suppressed = await dispatchAgentNotification(input, {
      prefs: allOn,
      foreground: { visible: true, focused: true, serverId: "s1", agentId: "a1" },
      deduper,
      client,
      nowMs: 1_000,
    });
    expect(suppressed).toBe(false);
    expect(shown).toHaveLength(0);

    // Same notification when user switched away: now delivered once.
    const delivered = await dispatchAgentNotification(input, {
      prefs: allOn,
      foreground: { visible: true, focused: true, serverId: "s1", agentId: "a2" },
      deduper,
      client,
      nowMs: 1_001,
    });
    expect(delivered).toBe(true);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.actions).toBeUndefined();
    expect(shown[0]?.silent).toBe(false);

    // Duplicate inside TTL window is dropped.
    const duplicate = await dispatchAgentNotification(input, {
      prefs: allOn,
      foreground: { visible: false, focused: false, serverId: null, agentId: null },
      deduper,
      client,
      nowMs: 2_000,
    });
    expect(duplicate).toBe(false);
    expect(shown).toHaveLength(1);
  });

  test("respects preference toggles without consuming dedup window", async () => {
    const shown: ShowNotificationOptions[] = [];
    const deduper = new NotificationDeduper();
    const client = {
      permission: async () => "granted" as const,
      show: async (opts: ShowNotificationOptions) => {
        shown.push(opts);
        return true;
      },
    };
    const input = {
      reason: "question" as const,
      serverId: "s1",
      workspaceId: "w1",
      agentId: "a1",
      title: "Helper",
    };

    const muted = await dispatchAgentNotification(input, {
      prefs: { ...allOn, needsInput: false },
      foreground: { visible: false, focused: false, serverId: null, agentId: null },
      deduper,
      client,
      nowMs: 1_000,
    });
    expect(muted).toBe(false);

    const enabledLater = await dispatchAgentNotification(input, {
      prefs: { ...allOn, sound: false },
      foreground: { visible: false, focused: false, serverId: null, agentId: null },
      deduper,
      client,
      nowMs: 1_001,
    });
    expect(enabledLater).toBe(true);
    expect(shown[0]?.silent).toBe(true);
  });

  test("routes notification clicks and counts attention badge", async () => {
    const listeners: ((press: NotificationPress) => void)[] = [];
    const navigated: string[] = [];
    const stop = attachNotificationPressHandler(
      (target) => navigated.push(`${target.serverId}/${target.workspaceId}/${target.agentId}`),
      {
        on: (_event, cb) => {
          listeners.push(cb);
          return () => {
            listeners.length = 0;
          };
        },
      },
    );

    const id = encodeAgentNotificationId({
      kind: "agent",
      serverId: "s1",
      workspaceId: "w1",
      agentId: "a9",
    });
    listeners[0]?.({ id, action: null });
    listeners[0]?.({ id: "ait:test", action: null });
    stop();
    expect(navigated).toEqual(["s1/w1/a9"]);

    const store = createMockAitStore();
    expect(countAttentionBadge(store)).toBe(0);
    store.upsertAgent({
      id: "agent-attn",
      serverId: "host-local",
      workspaceId: "wks-foundation",
      title: "Needs help",
      status: "waiting_permission",
      providerId: "google",
      modelId: "gemini-2.5-pro",
      modeId: "default",
      unread: true,
      subagents: [],
      createdAt: 1,
      updatedAt: 2,
    });
    expect(countAttentionBadge(store)).toBe(1);

    const badges: number[] = [];
    await syncAppBadge(3.8, { setBadge: async (n) => void badges.push(n) });
    await syncAppBadge(-2, { setBadge: async (n) => void badges.push(n) });
    expect(badges).toEqual([3, 0]);
  });
});
