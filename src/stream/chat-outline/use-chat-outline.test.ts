import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";

import type { StreamItem } from "@/contracts";

import type { ChatOutlinePromptIndex } from "./model";
import { createChatOutline } from "./use-chat-outline";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function userItem(seq: number, text = `prompt ${seq}`): StreamItem {
  return {
    id: `u-${seq}`,
    turnId: `t-${seq}`,
    createdAt: seq * 1000,
    seq,
    kind: "user_message",
    text,
  };
}

function assistantItem(seq: number, text = "chunk"): StreamItem {
  return {
    id: `a-${seq}`,
    turnId: `t-${seq}`,
    createdAt: seq * 1000,
    seq,
    kind: "assistant_message",
    markdown: text,
    streaming: true,
  };
}

describe("createChatOutline", () => {
  test("does not query before a timeline epoch exists and discards stale epoch responses", async () => {
    const first = deferred<ChatOutlinePromptIndex>();
    const second = deferred<ChatOutlinePromptIndex>();
    let calls = 0;
    const queue = [first.promise, second.promise];

    const epochSig = signal<string | null>(null);
    const enabledSig = signal(true);
    const outline = createChatOutline({
      agentId: () => "a1",
      serverId: () => "s1",
      timelineEpoch: () => epochSig(),
      tail: () => [],
      head: () => [],
      enabled: () => enabledSig(),
      supportsPromptIndex: () => true,
      listPrompts: () => {
        calls += 1;
        return queue[calls - 1]!;
      },
      scrollToRow: () => false,
      onJumpError: () => {},
    });

    try {
      await flushMicrotasks();
      expect(calls).toBe(0);

      epochSig.set("epoch-1");
      await flushMicrotasks();
      expect(calls).toBe(1);

      epochSig.set("epoch-2");
      await flushMicrotasks();
      expect(calls).toBe(2);

      // Late epoch-1 response must be discarded.
      first.resolve({
        epoch: "epoch-1",
        prompts: [{ seq: 1, timestamp: "2026-01-01T00:00:00Z", preview: "stale" }],
      });
      await flushMicrotasks();
      expect(outline.prompts()).toEqual([]);

      second.resolve({
        epoch: "epoch-2",
        prompts: [{ seq: 2, timestamp: "2026-01-01T00:00:02Z", preview: "current" }],
      });
      await flushMicrotasks();
      expect(outline.prompts().map((p) => p.seq)).toEqual([2]);
    } finally {
      enabledSig.set(false);
    }
  });

  test("refreshes on new prompt and backward paging, ignores out-of-order responses and assistant deltas", async () => {
    const olderResp = deferred<ChatOutlinePromptIndex>();
    const newerResp = deferred<ChatOutlinePromptIndex>();
    let calls = 0;
    const responses: Array<Promise<ChatOutlinePromptIndex>> = [
      Promise.resolve({ epoch: "epoch-1", prompts: [] }),
      olderResp.promise,
      newerResp.promise,
      Promise.resolve({
        epoch: "epoch-1",
        prompts: [1, 2, 3].map((seq) => ({ seq, timestamp: "", preview: `p${seq}` })),
      }),
    ];

    const tailSig = signal<readonly StreamItem[]>([]);
    const headSig = signal<readonly StreamItem[]>([]);
    const enabledSig = signal(true);
    const outline = createChatOutline({
      agentId: () => "a1",
      serverId: () => "s1",
      timelineEpoch: () => "epoch-1",
      tail: () => tailSig(),
      head: () => headSig(),
      enabled: () => enabledSig(),
      supportsPromptIndex: () => true,
      listPrompts: () => responses[calls++]!,
      scrollToRow: () => false,
      onJumpError: () => {},
    });

    try {
      await flushMicrotasks();
      expect(calls).toBe(1);

      // Assistant streaming delta must NOT trigger a prompt-index refresh.
      headSig.set([assistantItem(10, "streaming...")]);
      await flushMicrotasks();
      expect(calls).toBe(1);

      // Two prompts arrive back-to-back; newer resolves before older.
      tailSig.set([userItem(2)]);
      await flushMicrotasks();
      expect(calls).toBe(2);

      tailSig.set([userItem(2), userItem(3)]);
      await flushMicrotasks();
      expect(calls).toBe(3);

      newerResp.resolve({
        epoch: "epoch-1",
        prompts: [{ seq: 3, timestamp: "", preview: "newer" }],
      });
      await flushMicrotasks();
      expect(outline.prompts().map((p) => p.seq)).toEqual([3]);

      // Older request arrives late -> must NOT overwrite newer.
      olderResp.resolve({
        epoch: "epoch-1",
        prompts: [{ seq: 2, timestamp: "", preview: "older" }],
      });
      await flushMicrotasks();
      expect(outline.prompts().map((p) => p.seq)).toEqual([3]);

      // Paging backward adds an earlier prompt -> refreshes again.
      tailSig.set([userItem(1), userItem(2), userItem(3)]);
      await flushMicrotasks();
      expect(calls).toBe(4);
      expect(outline.prompts().map((p) => p.seq)).toEqual([1, 2, 3]);
    } finally {
      enabledSig.set(false);
    }
  });

  test("falls back to loaded user messages on hosts without prompt index support", async () => {
    const tailSig = signal<readonly StreamItem[]>([userItem(1, "First"), assistantItem(2), userItem(3, "Second")]);
    const enabledSig = signal(true);
    const outline = createChatOutline({
      agentId: () => "a1",
      serverId: () => "s1",
      timelineEpoch: () => null,
      tail: () => tailSig(),
      head: () => [],
      enabled: () => enabledSig(),
      supportsPromptIndex: () => false,
      scrollToRow: () => true,
      onJumpError: () => {},
    });

    try {
      expect(outline.prompts().map((p) => ({ seq: p.seq, preview: p.preview }))).toEqual([
        { seq: 1, preview: "First" },
        { seq: 3, preview: "Second" },
      ]);
    } finally {
      enabledSig.set(false);
    }
  });

  test("loads unloaded window on jump, reports errors, and lets the last click win", async () => {
    const firstJump = deferred<string | null>();
    const secondJump = deferred<string | null>();
    const failingJump = deferred<string | null>();
    const jumps: Array<{ epoch: string; seq: number }> = [];
    const scrolled: string[] = [];
    let errors = 0;

    const tailSig = signal<readonly StreamItem[]>([userItem(100, "Latest")]);
    const enabledSig = signal(true);
    const jumpQueue = [firstJump.promise, secondJump.promise, failingJump.promise];
    let jumpCall = 0;

    const outline = createChatOutline({
      agentId: () => "a1",
      serverId: () => "s1",
      timelineEpoch: () => "epoch-1",
      tail: () => tailSig(),
      head: () => [],
      enabled: () => enabledSig(),
      supportsPromptIndex: () => true,
      listPrompts: async () => ({
        epoch: "epoch-1",
        prompts: [
          { seq: 10, timestamp: "", preview: "Ten" },
          { seq: 50, timestamp: "", preview: "Fifty" },
          { seq: 100, timestamp: "", preview: "Latest" },
        ],
      }),
      loadPromptWindow: (target) => {
        jumps.push(target);
        return jumpQueue[jumpCall++]!;
      },
      scrollToRow: (rowId) => {
        if (tailSig().some((item) => item.id === rowId)) {
          scrolled.push(rowId);
          return true;
        }
        return false;
      },
      onJumpError: () => {
        errors += 1;
      },
    });

    try {
      await flushMicrotasks();
      expect(outline.prompts().map((p) => p.seq)).toEqual([10, 50, 100]);

      // Loaded prompt scrolls directly without fetching.
      outline.jumpToPrompt(100);
      expect(scrolled).toEqual(["u-100"]);
      expect(jumps).toEqual([]);

      // Unloaded jump 1 followed immediately by unloaded jump 2 -> last click wins.
      outline.jumpToPrompt(10);
      outline.jumpToPrompt(50);
      expect(jumps).toEqual([
        { epoch: "epoch-1", seq: 10 },
        { epoch: "epoch-1", seq: 50 },
      ]);

      // First jump fails late -> superseded, must NOT trigger error toast.
      firstJump.reject(new Error("cancelled"));
      await flushMicrotasks();
      expect(errors).toBe(0);

      // Second jump resolves and its row arrives in tail -> scrolls to u-50.
      secondJump.resolve("u-50");
      await flushMicrotasks();
      expect(scrolled).toEqual(["u-100"]);
      tailSig.set([userItem(50, "Fifty")]);
      await flushMicrotasks();
      expect(scrolled).toEqual(["u-100", "u-50"]);

      // A failing jump with no newer click invokes onJumpError.
      outline.jumpToPrompt(10);
      failingJump.reject(new Error("network down"));
      await flushMicrotasks();
      expect(errors).toBe(1);
    } finally {
      enabledSig.set(false);
    }
  });
});
