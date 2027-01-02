import { describe, expect, test } from "nsh/test";

import type { StreamItem } from "@/contracts";

import {
  type ChatOutlinePrompt,
  computePreviewTop,
  createActivePromptPublisher,
  fallbackPromptsFromItems,
  OUTLINE_MAGNIFY_RADIUS,
  planTimelinePromptJump,
  promptTickMagnification,
  resolveActivePromptSeq,
  shouldAcceptPromptIndexEpoch,
} from "./model";
import { createRailVisualStore } from "./rail";

function prompt(seq: number): ChatOutlinePrompt {
  return { seq, timestamp: new Date(seq).toISOString(), preview: `prompt ${seq}` };
}

describe("chat outline model", () => {
  test("accepts only the authoritative timeline epoch", () => {
    expect(shouldAcceptPromptIndexEpoch("epoch-2", "epoch-2")).toBe(true);
    expect(shouldAcceptPromptIndexEpoch("epoch-2", "epoch-1")).toBe(false);
    expect(shouldAcceptPromptIndexEpoch(null, "epoch-1")).toBe(true);
  });

  test("magnification peaks under pointer and decays symmetrically to zero at radius", () => {
    expect(promptTickMagnification(0)).toBe(1);
    expect(promptTickMagnification(OUTLINE_MAGNIFY_RADIUS)).toBe(0);
    expect(promptTickMagnification(OUTLINE_MAGNIFY_RADIUS + 10)).toBe(0);
    expect(promptTickMagnification(Number.NaN)).toBe(0);

    const above = [0, 1, 2, 3].map((d) => promptTickMagnification(d));
    const below = [0, -1, -2, -3].map((d) => promptTickMagnification(d));
    expect(above).toEqual(below);
    expect(above).toEqual([...above].sort((a, b) => b - a));
    expect(above[1]!).toBeCloseTo(0.75, 5);
    expect(above[2]!).toBeCloseTo(0.25, 5);
  });

  test("resolves the active prompt whose turn the reading position sits in", () => {
    const prompts = [prompt(2), prompt(9), prompt(20)];
    expect(resolveActivePromptSeq(prompts, 9)).toBe(9);
    expect(resolveActivePromptSeq(prompts, 14)).toBe(9);
    expect(resolveActivePromptSeq(prompts, 20)).toBe(20);
    expect(resolveActivePromptSeq(prompts, 99)).toBe(20);
    expect(resolveActivePromptSeq(prompts, 1)).toBeNull();
    expect(resolveActivePromptSeq(prompts, null)).toBeNull();
    expect(resolveActivePromptSeq([], 42)).toBeNull();
  });

  test("plans centered prompt jump window matching upstream", () => {
    expect(planTimelinePromptJump({ epoch: "epoch-7", seq: 50 })).toEqual({
      direction: "before",
      cursor: { epoch: "epoch-7", seq: 71 },
      limit: 40,
      projection: "projected",
      mergeWindow: true,
    });
  });

  test("active prompt publisher notifies subscribers only when active seq changes", () => {
    const publisher = createActivePromptPublisher();
    let notifications = 0;
    const unsubscribe = publisher.subscribe(() => {
      notifications += 1;
    });

    publisher.publish(9);
    publisher.publish(9);
    publisher.publish(20);
    unsubscribe();
    publisher.publish(null);

    expect(notifications).toBe(2);
    expect(publisher.getActiveSeq()).toBeNull();
  });

  test("builds fallback prompts from loaded user messages when host lacks prompt index", () => {
    const items: StreamItem[] = [
      {
        id: "u1",
        turnId: "t1",
        createdAt: 1000,
        seq: 5,
        kind: "user_message",
        text: "  hello   world\nsecond line  ",
      },
      {
        id: "a1",
        turnId: "t1",
        createdAt: 2000,
        seq: 6,
        kind: "assistant_message",
        markdown: "reply",
        streaming: false,
      },
      {
        id: "u2",
        turnId: "t2",
        createdAt: 3000,
        kind: "user_message",
        text: "",
        imageSources: ["/tmp/shot.png"],
      },
    ];
    const prompts = fallbackPromptsFromItems(items);
    expect(prompts.map((p) => ({ seq: p.seq, preview: p.preview }))).toEqual([
      { seq: 5, preview: "hello world second line" },
      { seq: 3, preview: "Image" },
    ]);
  });

  test("clamps preview card inside top and bottom panel bounds", () => {
    const topEdge = computePreviewTop({
      panelHeight: 260,
      railTop: 26,
      railHeight: 208,
      promptCount: 200,
      attentionIndex: 0,
      slotHeight: 8,
      previewHeight: 48,
      edgeMargin: 8,
    });
    expect(topEdge).toBe(8);

    const bottomEdge = computePreviewTop({
      panelHeight: 260,
      railTop: 26,
      railHeight: 208,
      promptCount: 200,
      attentionIndex: 199,
      slotHeight: 8,
      previewHeight: 48,
      edgeMargin: 8,
    });
    expect(bottomEdge).toBe(260 - 48 - 8);

    const middle = computePreviewTop({
      panelHeight: 800,
      railTop: 80,
      railHeight: 640,
      promptCount: 200,
      attentionIndex: 100,
      slotHeight: 8,
      previewHeight: 48,
      edgeMargin: 8,
    });
    expect(middle).toBeGreaterThan(350);
    expect(middle).toBeLessThan(410);
  });

  test("rail visual store updates only affected ticks across 200 prompts", () => {
    const list = Array.from({ length: 200 }, (_, i) => prompt(i + 1));
    const store = createRailVisualStore(() => list, null);
    for (let i = 0; i < list.length; i += 1) {
      store.signalFor(list[i]!.seq, i);
    }

    const beforeScroll = store.updateCount();
    store.setActiveSeq(50);
    expect(store.updateCount() - beforeScroll).toBe(1);

    const beforeSecondScroll = store.updateCount();
    store.setActiveSeq(51);
    expect(store.updateCount() - beforeSecondScroll).toBe(2);

    const beforeHover = store.updateCount();
    store.setAttentionIndex(100);
    // Radius 3 -> distances -2, -1, 0, +1, +2 = 5 ticks
    expect(store.updateCount() - beforeHover).toBe(5);

    const beforeShift = store.updateCount();
    store.setAttentionIndex(101);
    // Indices 98..103 = 6 ticks updated out of 200
    expect(store.updateCount() - beforeShift).toBe(6);
  });
});
