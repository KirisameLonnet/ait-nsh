import { Animated, Easing } from "nsh";
import { describe, expect, open, test } from "nsh/test";
import type { DockAreaLayout } from "nsh/base";

import { MOTION } from "@/ui/motion";
import { diffSplitGroups } from "./split-motion";
import {
  computeLockedTabWidthsOnClose,
  computeTabBodyRects,
  injectExitingTabs,
  isPointerOutsideTabBar,
  TAB_ENTER_INITIAL_WIDTH,
} from "./tab-motion";
import { FOOT, TAB_MIN_WIDTH } from "./ChromeTab";

const ENTRY = "shell-motion.fixture.tsx";

interface StateReadout {
  readonly scrollY: number;
  readonly mounts: Record<string, number>;
}

function readState(app: Awaited<ReturnType<typeof open>>): StateReadout {
  return JSON.parse(app.texts("id:motion-state")[0] ?? '{"scrollY":0,"mounts":{}}') as StateReadout;
}

type App = Awaited<ReturnType<typeof open>>;
type Node = ReturnType<App["layoutTree"]>[number];

function boxOf(app: App, testID: string) {
  const find = (node: Node): Node | undefined => {
    if (node.testID === testID) return node;
    for (const child of node.children ?? []) {
      const hit = find(child);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const root of app.layoutTree()) {
    const hit = find(root);
    if (hit) return { ...hit.frame, hidden: hit.hidden };
  }
  return undefined;
}

function findByPrefix(app: App, prefix: string): { readonly testID: string; readonly frame: Node["frame"]; readonly hidden: boolean }[] {
  const out: { readonly testID: string; readonly frame: Node["frame"]; readonly hidden: boolean }[] = [];
  const walk = (node: Node) => {
    if (node.testID && node.testID.startsWith(prefix)) {
      out.push({ testID: node.testID, frame: node.frame, hidden: node.hidden });
    }
    for (const child of node.children ?? []) walk(child);
  };
  for (const root of app.layoutTree()) walk(root);
  return out;
}

describe("Tab & split motion pure logic", () => {
  test("computeLockedTabWidthsOnClose locks left widths, preserves closed slot width for successor, and unlocks on rightmost close", () => {
    const prevWidths = new Map([
      ["a", 160],
      ["b", 120],
      ["c", 140],
      ["d", 130],
    ]);

    // Closing non-rightmost tab `b` (index 1): `a` stays 160, successor `c` adopts `b`'s 120 so its × stays under cursor, `d` stays 130.
    const lock1 = computeLockedTabWidthsOnClose({
      prevIds: ["a", "b", "c", "d"],
      nextIds: ["a", "c", "d"],
      prevWidths,
    });
    expect(lock1).not.toBeNull();
    expect(lock1!.get("a")).toBe(160);
    expect(lock1!.get("c")).toBe(120);
    expect(lock1!.get("d")).toBe(130);

    // Consecutive rapid close of `c` (index 1): `a` stays 160, successor `d` adopts `c`'s locked 120!
    const lock2 = computeLockedTabWidthsOnClose({
      prevIds: ["a", "c", "d"],
      nextIds: ["a", "d"],
      prevWidths,
      existingLock: lock1,
    });
    expect(lock2).not.toBeNull();
    expect(lock2!.get("a")).toBe(160);
    expect(lock2!.get("d")).toBe(120);

    // Closing rightmost tab `d` (index 1 of 2): lock releases immediately (`null`) so `a` redistributes.
    const lock3 = computeLockedTabWidthsOnClose({
      prevIds: ["a", "d"],
      nextIds: ["a"],
      prevWidths,
      existingLock: lock2,
    });
    expect(lock3).toBeNull();
  });

  test("computeTabBodyRects accounts for -FOOT overlap and flush-left rule", () => {
    const rects = computeTabBodyRects(["a", "b", "c"], [150, 120, 140], false);
    expect(rects.get("a")).toEqual({ left: 0, width: 150 - FOOT });
    expect(rects.get("b")).toEqual({ left: 150, width: 120 - FOOT * 2 });
    expect(rects.get("c")).toEqual({ left: 150 + 120 - FOOT, width: 140 - FOOT * 2 });

    const prefixed = computeTabBodyRects(["a", "b"], [150, 120], true);
    expect(prefixed.get("a")).toEqual({ left: FOOT, width: 150 - FOOT * 2 });
  });

  test("isPointerOutsideTabBar respects bounds with hysteresis margin", () => {
    const bounds = { left: 300, right: 900, top: 0, bottom: 44 };
    expect(isPointerOutsideTabBar({ x: 450, y: 24 }, bounds)).toBe(false);
    expect(isPointerOutsideTabBar({ x: 450, y: 48 }, bounds)).toBe(false);
    expect(isPointerOutsideTabBar({ x: 450, y: 60 }, bounds)).toBe(true);
    expect(isPointerOutsideTabBar({ x: 200, y: 20 }, bounds)).toBe(true);
  });

  test("injectExitingTabs keeps exiting ghosts in original slots while activeIndex follows logical active tab", () => {
    const layout: DockAreaLayout = {
      center: { type: "tabs", panels: ["a", "c"], activeIndex: 1 },
    };
    const panelSnap = {
      panelId: "b",
      workspaceId: "w",
      serverId: "s",
      zone: "center" as const,
      target: { kind: "draft" as const, draftId: "b" },
    };
    const merged = injectExitingTabs(layout, [
      {
        panelId: "b",
        groupAnchorId: "a",
        afterPanelId: "a",
        startWidth: 120,
        panel: panelSnap,
        startedAt: 0,
      },
    ]);
    expect(merged.center).toEqual({
      type: "tabs",
      panels: ["a", "b", "c"],
      activeIndex: 2,
    });
  });

  test("diffSplitGroups detects horizontal/vertical add & remove and ignores handle resize and whole-dock toggles", () => {
    const single: DockAreaLayout = {
      center: { type: "split", axis: "horizontal", children: [{ type: "tabs", panels: ["a"], activeIndex: 0 }] },
    };
    const splitRight: DockAreaLayout = {
      center: {
        type: "split",
        axis: "horizontal",
        children: [
          { type: "tabs", panels: ["a"], activeIndex: 0 },
          { type: "tabs", panels: ["b"], activeIndex: 0 },
        ],
      },
    };
    const resized: DockAreaLayout = {
      center: {
        type: "split",
        axis: "horizontal",
        sizes: [0.65, 0.35],
        children: [
          { type: "tabs", panels: ["a"], activeIndex: 0 },
          { type: "tabs", panels: ["b"], activeIndex: 0 },
        ],
      },
    };
    const splitDown: DockAreaLayout = {
      center: {
        type: "split",
        axis: "vertical",
        children: [
          { type: "tabs", panels: ["a"], activeIndex: 0 },
          { type: "tabs", panels: ["b"], activeIndex: 0 },
        ],
      },
    };
    const withRightDock: DockAreaLayout = {
      ...single,
      right: { layout: { type: "tabs", panels: ["r1"], activeIndex: 0 }, size: 320, open: true },
    };

    const addH = diffSplitGroups(single, splitRight);
    expect(addH.added).toHaveLength(1);
    expect(addH.added[0]!.edge).toBe("right");
    expect(addH.added[0]!.panels).toEqual(["b"]);
    expect(addH.removed).toHaveLength(0);

    // Handle drag resize -> zero split diff (1:1 tracking).
    expect(diffSplitGroups(splitRight, resized)).toEqual({ added: [], removed: [] });

    // Whole right dock open/close -> ignored by split-motion (owned by dock-motion).
    expect(diffSplitGroups(single, withRightDock)).toEqual({ added: [], removed: [] });
    expect(diffSplitGroups(withRightDock, single)).toEqual({ added: [], removed: [] });

    // Vertical split add & remove.
    const addV = diffSplitGroups(single, splitDown);
    expect(addV.added).toHaveLength(1);
    expect(addV.added[0]!.edge).toBe("bottom");
    const remV = diffSplitGroups(splitDown, single);
    expect(remV.removed).toHaveLength(1);
    expect(remV.removed[0]!.edge).toBe("bottom");
  });

  test("motion curves used by tabs and splits progress strictly monotonically with zero overshoot", () => {
    const bezierSamples = Easing.sample(MOTION.standard.easing, 5);
    expect(bezierSamples[0]).toBeCloseTo(0, 3);
    expect(bezierSamples[4]).toBeCloseTo(1, 3);
    expect(bezierSamples[1]!).toBeGreaterThan(0);
    expect(bezierSamples[1]!).toBeLessThan(bezierSamples[2]!);
    expect(bezierSamples[2]!).toBeLessThan(bezierSamples[3]!);
    expect(bezierSamples[3]!).toBeLessThan(1);

    const enterSpring = Animated.sampleSpring({ ...MOTION.layout.spring.enter, toValue: 1 }, 60);
    expect(enterSpring[0]).toBe(0);
    const midSample = enterSpring[Math.floor(enterSpring.length / 4)]!;
    expect(midSample).toBeGreaterThan(0.1);
    expect(midSample).toBeLessThan(0.99);
    expect(Math.max(...enterSpring)).toBeLessThanOrEqual(1.005);

    const exitSpring = Animated.sampleSpring({ ...MOTION.layout.spring.exit, toValue: 1 }, 60);
    expect(exitSpring.length).toBeLessThan(enterSpring.length);
    expect(Math.max(...exitSpring)).toBeLessThanOrEqual(1.005);
  });
});

describe("Group 2 Item 1: Tab transitions (virtual clock)", () => {
  test("new tab grows & fades in (never on initial mount), closing tab shrinks & fades out while neighbors fill, and resting layout matches reducedMotion", async () => {
    const app = await open(ENTRY, { width: 1440, height: 900, platform: "linux", clock: {} });
    const reduced = await open(ENTRY, { width: 1440, height: 900, platform: "linux", reducedMotion: true, clock: {} });
    try {
      await app.waitFor("id:chrome-tab-panel-agent-foundation");
      await reduced.waitFor("id:chrome-tab-panel-agent-foundation");

      // Initial mount plays zero enter animation: full resting width immediately.
      const initTab = app.layout("id:chrome-tab-panel-agent-foundation")!;
      expect(initTab.width).toBeGreaterThanOrEqual(TAB_MIN_WIDTH);
      expect(initTab).toEqual(reduced.layout("id:chrome-tab-panel-agent-foundation"));

      // Open a new tab with paused clock: starts narrow at t=0, enters grow phase mid-flight, settles to reduced layout.
      app.clock!.pause();
      await app.press("label:open-center-tab");
      const newTabId = "chrome-tab-panel-draft:d1";
      const startBox = boxOf(app, newTabId)!;
      expect(startBox).toBeDefined();
      expect(startBox.width).toBeLessThanOrEqual(TAB_ENTER_INITIAL_WIDTH);

      // After 1 frame + 64ms: RAF has switched phase to grow (layout expands to target while native scaleX+opacity animate).
      await app.clock!.runFor(80);
      const midBox = app.layout(`id:${newTabId}`)!;
      expect(midBox).not.toBeNull();
      expect(midBox.width).toBeGreaterThan(startBox.width);

      await app.clock!.runFor(280);
      const endBox = app.layout(`id:${newTabId}`)!;
      expect(endBox.width).toBeGreaterThan(TAB_ENTER_INITIAL_WIDTH + 20);
      expect(midBox.width).toBe(endBox.width);

      // Reduced motion lands directly at settled width at t=0 (never starts at narrow enter width).
      reduced.clock!.pause();
      await reduced.press("label:open-center-tab");
      expect(reduced.layout(`id:${newTabId}`)!.width).toBe(endBox.width);
      await reduced.clock!.runFor(150);
      expect(app.layout(`id:${newTabId}`)).toEqual(reduced.layout(`id:${newTabId}`));

      // Open a third tab d2 so we can close middle tab d1 and observe shrink + neighbor fill.
      app.clock!.resume();
      await app.press("label:open-center-tab");
      await app.waitFor("id:chrome-tab-panel-draft:d2");
      reduced.clock!.resume();
      await reduced.press("label:open-center-tab");
      await reduced.waitFor("id:chrome-tab-panel-draft:d2");

      // Select d1 so its close button is visible, then close d1 under paused clock.
      await app.press("id:chrome-tab-panel-draft:d1");
      await app.waitFor("id:chrome-tab-close-panel-draft:d1");
      const d2BeforeClose = app.layout("id:chrome-tab-panel-draft:d2")!;

      app.clock!.pause();
      await app.press("id:chrome-tab-close-panel-draft:d1");
      await app.clock!.runFor(64);
      // Mid-flight: exiting tab d1 is still in the layout tree shrinking, and d2 has shifted left!
      const d1MidExit = boxOf(app, "chrome-tab-panel-draft:d1");
      expect(d1MidExit).toBeDefined();
      expect(d1MidExit!.width).toBeLessThanOrEqual(FOOT);
      const d2MidClose = app.layout("id:chrome-tab-panel-draft:d2")!;
      expect(d2MidClose.x).toBeLessThan(d2BeforeClose.x);

      // Settled: exiting ghost d1 is removed completely.
      await app.clock!.runFor(220);
      expect(boxOf(app, "chrome-tab-panel-draft:d1")).toBeUndefined();

      // Move pointer out of tab bar to release Chrome close-width lock, then compare exact resting layout with reducedMotion.
      app.clock!.resume();
      await app.hover("id:motion-draft-panel-draft:d2");
      await reduced.press("id:chrome-tab-panel-draft:d1");
      await reduced.press("id:chrome-tab-close-panel-draft:d1");
      await reduced.hover("id:motion-draft-panel-draft:d2");
      expect(app.layout("id:chrome-tab-panel-draft:d2")).toEqual(
        reduced.layout("id:chrome-tab-panel-draft:d2"),
      );
    } finally {
      app.dispose();
      reduced.dispose();
    }
  }, 60_000);

  test("active tab plate slides from old tab to new tab, reverses mid-flight, keeps mounts/scroll, and honors reduceMotion", async () => {
    const app = await open(ENTRY, { width: 1440, height: 900, platform: "linux", clock: {} });
    const reduced = await open(ENTRY, { width: 1440, height: 900, platform: "linux", reducedMotion: true, clock: {} });
    try {
      await app.waitFor("id:chrome-tab-panel-agent-foundation");
      await reduced.waitFor("id:chrome-tab-panel-agent-foundation");

      // Scroll initial tab and open 2 more tabs: [foundation, d1, d2].
      await app.press("label:scroll-center-200");
      expect(readState(app).scrollY).toBe(200);
      await app.press("label:open-center-tab");
      await app.press("label:open-center-tab");
      await app.waitFor("id:chrome-tab-panel-draft:d2");

      await reduced.press("label:open-center-tab");
      await reduced.press("label:open-center-tab");
      await reduced.waitFor("id:chrome-tab-panel-draft:d2");

      // Select first tab (`foundation`) and settle.
      await app.press("id:chrome-tab-panel-agent-foundation");
      await app.waitFor("id:chrome-tab-active-plate-panel-agent-foundation");
      const firstPlateRest = app.layout("id:chrome-tab-active-plate-panel-agent-foundation")!;
      const thirdTabBox = app.layout("id:chrome-tab-panel-draft:d2")!;
      expect(thirdTabBox.x).toBeGreaterThan(firstPlateRest.x + 100);

      // Pause clock and switch from tab 0 (`foundation`) -> tab 2 (`d2`).
      app.clock!.pause();
      await app.press("id:chrome-tab-panel-draft:d2");
      expect(app.shows("id:chrome-tab-active-plate-panel-draft:d2")).toBe(true);
      expect(app.shows("id:chrome-tab-active-plate-panel-agent-foundation")).toBe(false);

      // Mid-flight at 64ms, reverse back to tab 0 (`foundation`) cleanly.
      await app.clock!.runFor(64);
      await app.press("id:chrome-tab-panel-agent-foundation");
      expect(app.shows("id:chrome-tab-active-plate-panel-agent-foundation")).toBe(true);

      // Settle back on tab 0: exact resting position, zero remounts, scroll preserved at 200.
      await app.clock!.runFor(320);
      const settledFirst = app.layout("id:chrome-tab-active-plate-panel-agent-foundation")!;
      expect(Math.abs(settledFirst.x - firstPlateRest.x)).toBeLessThanOrEqual(1);
      const st = readState(app);
      expect(st.mounts["agent:panel-agent-foundation"]).toBe(1);
      expect(st.scrollY).toBe(200);

      // Switch to tab 2 and verify exact settled parity with reducedMotion.
      await app.press("id:chrome-tab-panel-draft:d2");
      await app.clock!.runFor(320);
      await reduced.press("id:chrome-tab-panel-agent-foundation");
      reduced.clock!.pause();
      await reduced.press("id:chrome-tab-panel-draft:d2");
      await reduced.clock!.runFor(150);
      expect(app.layout("id:chrome-tab-active-plate-panel-draft:d2")).toEqual(
        reduced.layout("id:chrome-tab-active-plate-panel-draft:d2"),
      );
    } finally {
      app.dispose();
      reduced.dispose();
    }
  }, 60_000);

  test("Chrome rapid-close keeps close button stationary across consecutive closes, unlocks on mouse leave, and drag-reorder stays 1:1", async () => {
    const app = await open(ENTRY, { width: 1000, height: 800, platform: "linux", clock: {} });
    try {
      await app.waitFor("id:chrome-tab-panel-agent-foundation");
      // Open 6 drafts so tabs are slightly crowded/varied and we can rapidly close several.
      for (let i = 0; i < 6; i += 1) await app.press("label:open-center-tab");
      await app.waitFor("id:chrome-tab-panel-draft:d6");

      // Select d1 (index 1) so its close button is active.
      await app.press("id:chrome-tab-panel-draft:d1");
      await app.waitFor("id:chrome-tab-close-panel-draft:d1");
      const firstBefore = app.layout("id:chrome-tab-panel-agent-foundation")!;
      const close1 = app.layout("id:chrome-tab-close-panel-draft:d1")!;

      // Close d1 -> d2 slides into slot 1 with locked width so d2's close button lands at the exact same x!
      await app.press("id:chrome-tab-close-panel-draft:d1");
      await app.waitFor("id:chrome-tab-close-panel-draft:d2");
      const firstAfter1 = app.layout("id:chrome-tab-panel-agent-foundation")!;
      const close2 = app.layout("id:chrome-tab-close-panel-draft:d2")!;
      expect(Math.abs(firstAfter1.width - firstBefore.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(close2.x - close1.x)).toBeLessThanOrEqual(1);

      // Rapid consecutive close of d2 and d3 (mid-flight overlap, zero jitter).
      app.clock!.pause();
      await app.press("id:chrome-tab-close-panel-draft:d2");
      await app.clock!.runFor(48);
      await app.press("id:chrome-tab-close-panel-draft:d3");
      await app.clock!.runFor(280);
      expect(boxOf(app, "chrome-tab-panel-draft:d2")).toBeUndefined();
      expect(boxOf(app, "chrome-tab-panel-draft:d3")).toBeUndefined();
      expect(app.shows("id:chrome-tab-panel-draft:d4")).toBe(true);
      const close4 = app.layout("id:chrome-tab-close-panel-draft:d4")!;
      expect(Math.abs(close4.x - close1.x)).toBeLessThanOrEqual(1);

      // Moving pointer out of the tab bar into the active content pane unlocks widths and lets tabs redistribute!
      app.clock!.resume();
      await app.hover("id:motion-draft-panel-draft:d4");
      await app.waitUntil(() => {
        const wNow = app.layout("id:chrome-tab-panel-agent-foundation")?.width ?? 0;
        return wNow >= firstBefore.width;
      });

      // Drag-reorder d6 before d4: completes cleanly with zero remounts.
      const d6Box = app.layout("id:chrome-tab-panel-draft:d6")!;
      const d4Box = app.layout("id:chrome-tab-panel-draft:d4")!;
      const mountsBeforeDrag = readState(app).mounts["draft:panel-draft:d6"];
      await app.drag("id:chrome-tab-panel-draft:d6", {
        x: Math.round(d4Box.x - d6Box.x - 10),
        y: 0,
      });
      await app.waitUntil(() => {
        const nextD6 = app.layout("id:chrome-tab-panel-draft:d6");
        const nextD4 = app.layout("id:chrome-tab-panel-draft:d4");
        return nextD6 != null && nextD4 != null && nextD6.x < nextD4.x;
      });
      expect(readState(app).mounts["draft:panel-draft:d6"]).toBe(mountsBeforeDrag);
    } finally {
      app.dispose();
    }
  }, 60_000);
});

describe("Group 2 Item 2: Split pane add/remove transitions (virtual clock)", () => {
  test("horizontal & vertical splits grow from their edge, removing lets neighbor fill with clipped ghost, reverses mid-flight, keeps mounts/scroll, and honors reduceMotion", async () => {
    const app = await open(ENTRY, { width: 1440, height: 900, platform: "linux", clock: {} });
    const reduced = await open(ENTRY, { width: 1440, height: 900, platform: "linux", reducedMotion: true, clock: {} });
    try {
      await app.waitFor("id:dock-pane-panel-agent-foundation");
      await reduced.waitFor("id:dock-pane-panel-agent-foundation");

      // Scroll original center pane and record mount count.
      await app.press("label:scroll-center-200");
      expect(readState(app).scrollY).toBe(200);
      expect(readState(app).mounts["agent:panel-agent-foundation"]).toBe(1);

      // Open overflow menu and split pane right under paused clock.
      await app.press("label:More actions >> nth=0");
      await app.waitFor("text:Split pane right");
      app.clock!.pause();
      await app.press("text:Split pane right");

      // Find newly created split pane (inner content laid out once at resting width — no per-frame re-wrap).
      const panesAfterSplit = findByPrefix(app, "dock-pane-panel-draft:");
      expect(panesAfterSplit).toHaveLength(1);
      const rightSplitId = panesAfterSplit[0]!.testID;
      const startBox = panesAfterSplit[0]!.frame;

      // Mid-flight at 64ms: pane stays laid out at resting width while native transform slides it in from the edge.
      await app.clock!.runFor(64);
      const midBox = boxOf(app, rightSplitId)!;
      expect(midBox.width).toBe(startBox.width);
      await app.clock!.runFor(420);
      const endBox = app.layout(`id:${rightSplitId}`)!;
      expect(endBox.width).toBe(startBox.width);

      // Original center pane kept mount count 1 and scroll 200 without remounting.
      expect(readState(app).mounts["agent:panel-agent-foundation"]).toBe(1);
      expect(readState(app).scrollY).toBe(200);

      // Reduced motion splits right immediately at identical resting bounds.
      await reduced.press("label:More actions >> nth=0");
      await reduced.waitFor("text:Split pane right");
      reduced.clock!.pause();
      await reduced.press("text:Split pane right");
      const reducedSplit = findByPrefix(reduced, "dock-pane-panel-draft:")[0]!;
      expect(Math.abs(reducedSplit.frame.x - endBox.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(reducedSplit.frame.width - endBox.width)).toBeLessThanOrEqual(1);

      // Remove the right split pane via Close pane under paused clock: clipped exit ghost stays mounted mid-flight!
      app.clock!.resume();
      await app.press("label:More actions >> nth=1");
      await app.waitFor("text:Close pane");
      app.clock!.pause();
      await app.press("text:Close pane");

      const ghostsStart = findByPrefix(app, "split-pane-exit-ghost-body-");
      expect(ghostsStart).toHaveLength(1);
      const ghostBodyId = ghostsStart[0]!.testID;

      await app.clock!.runFor(64);
      expect(boxOf(app, ghostBodyId)).toBeDefined();

      // Mid-flight reversal: split right again while exit ghost is sliding out -> ghost clears immediately!
      await app.press("label:More actions >> nth=0");
      await app.clock!.runFor(16);
      await app.press("text:Split pane right");
      expect(findByPrefix(app, "split-pane-exit-ghost-")).toHaveLength(0);
      await app.clock!.runFor(420);

      // Now close the split pane completely and verify full settle matches reducedMotion resting layout!
      app.clock!.resume();
      await app.press("label:More actions >> nth=1");
      await app.waitFor("text:Close pane");
      app.clock!.pause();
      await app.press("text:Close pane");
      await app.clock!.runFor(420);
      expect(findByPrefix(app, "split-pane-exit-ghost-")).toHaveLength(0);
      expect(readState(app).mounts["agent:panel-agent-foundation"]).toBe(1);
      expect(readState(app).scrollY).toBe(200);

      reduced.clock!.resume();
      await reduced.press("label:More actions >> nth=1");
      await reduced.waitFor("text:Close pane");
      reduced.clock!.pause();
      await reduced.press("text:Close pane");
      expect(findByPrefix(reduced, "split-pane-exit-ghost-")).toHaveLength(0);
      expect(app.layout("id:dock-pane-panel-agent-foundation")).toEqual(
        reduced.layout("id:dock-pane-panel-agent-foundation"),
      );

      // Vertical split down lays out once at resting height (no per-frame re-wrap) and settles cleanly.
      app.clock!.resume();
      await app.press("label:More actions >> nth=0");
      await app.waitFor("text:Split pane down");
      app.clock!.pause();
      await app.press("text:Split pane down");
      const downPanes = findByPrefix(app, "dock-pane-panel-draft:");
      expect(downPanes).toHaveLength(1);
      const downId = downPanes[0]!.testID;
      const downStartH = downPanes[0]!.frame.height;
      await app.clock!.runFor(64);
      expect(boxOf(app, downId)!.height).toBe(downStartH);
      await app.clock!.runFor(420);
      expect(app.layout(`id:${downId}`)!.height).toBe(downStartH);
    } finally {
      app.dispose();
      reduced.dispose();
    }
  }, 90_000);
});
