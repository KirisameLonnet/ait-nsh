import { describe, expect, open, test } from "nsh/test";

import { DESKTOP_TOKENS } from "@/theme";

import { computePaneZoomFlip, resolveWindowChromeMetrics } from "./shell-motion";

const ENTRY = "shell-motion.fixture.tsx";

interface ProbeSnapshot {
  readonly seq: number;
  readonly sidebar: number | null;
  readonly quota: number | null;
  readonly rightDock: number | null;
  readonly bottomDock: number | null;
  readonly paneZoom: number | null;
  readonly paneOther: number | null;
  readonly fullscreen: number | null;
  readonly scrollY: number;
  readonly mounts: Record<string, number>;
}

async function readProbe(app: Awaited<ReturnType<typeof open>>): Promise<ProbeSnapshot> {
  const before = app.texts("id:motion-probe")[0] ?? "{}";
  await app.press("label:sample-probe");
  await app.waitUntil(() => {
    const raw = app.texts("id:motion-probe")[0] ?? "{}";
    return raw !== before && raw !== "{}";
  });
  return JSON.parse(app.texts("id:motion-probe")[0]!) as ProbeSnapshot;
}

describe("shell motion pure math", () => {
  test("computePaneZoomFlip maps source bounds cleanly without exceeding scale 1", () => {
    const flip = computePaneZoomFlip(
      { x: 520, y: 0, width: 500, height: 800 },
      { width: 1020, height: 800 },
    );
    expect(flip.fromX).toBe(520);
    expect(flip.fromY).toBe(0);
    expect(flip.fromScaleX).toBeCloseTo(500 / 1020, 4);
    expect(flip.fromScaleY).toBe(1);
    expect(flip.fromScaleX).toBeLessThanOrEqual(1);
    expect(flip.fromScaleY).toBeLessThanOrEqual(1);
  });

  test("resolveWindowChromeMetrics preserves exact windowed tokens and adapts in fullscreen", () => {
    const windowed = resolveWindowChromeMetrics("normal", { height: 44, left: 78, right: 0 });
    expect(windowed).toEqual({
      isFullScreen: false,
      topBarHeight: 44,
      outerPaneGap: DESKTOP_TOKENS.windowPaneGap,
      paneRadius: DESKTOP_TOKENS.windowPaneRadius,
      trafficLightsLeft: 78,
      captionRight: 0,
    });

    const full = resolveWindowChromeMetrics("fullScreen", { height: 0, left: 0, right: 0 });
    expect(full).toEqual({
      isFullScreen: true,
      topBarHeight: 40,
      outerPaneGap: 4,
      paneRadius: 8,
      trafficLightsLeft: 0,
      captionRight: 0,
    });
  });
});

describe("Group 1 shell transitions (virtual clock)", () => {
  test("Item 1: left sidebar open/close animates smoothly, reverses mid-flight, keeps unified top-left nav, syncs quota, preserves scroll/mounts, and matches reduced-motion resting layout", async () => {
    const app = await open(ENTRY, {
      width: 1440,
      height: 900,
      platform: "linux",
      clock: {},
    });
    const reducedApp = await open(ENTRY, {
      width: 1440,
      height: 900,
      platform: "linux",
      reducedMotion: true,
      clock: {},
    });
    try {
      await app.waitFor("id:desktop-sidebar-slot");
      await reducedApp.waitFor("id:desktop-sidebar-slot");

      // Initial mount never flies in: values start already settled.
      const initial = await readProbe(app);
      expect(initial.sidebar).toBe(1);
      expect(initial.quota).toBe(0);
      expect(initial.rightDock).toBe(0);
      expect(initial.bottomDock).toBe(0);
      expect(initial.fullscreen).toBe(0);

      // Scroll center content to verify scroll offset and mount identity survive animations.
      await app.press("label:scroll-center-200");
      const scrolled = await readProbe(app);
      expect(scrolled.scrollY).toBe(200);
      const centerKey = Object.keys(scrolled.mounts).find((k) => k.startsWith("agent:"))!;
      expect(scrolled.mounts[centerKey]).toBe(1);

      // Single unified top-left nav & toggle button.
      expect(app.count("id:desktop-top-nav")).toBe(1);
      expect(app.count("label:Toggle sidebar")).toBe(1);

      const openSidebarLayout = app.layout("id:desktop-sidebar-slot")!;
      const openDetailLayout = app.layout("id:desktop-detail-slot")!;
      expect(openSidebarLayout.width).toBeGreaterThan(200);
      expect(openDetailLayout.x).toBeCloseTo(openSidebarLayout.width, 0);

      // Pause manual clock to inspect start / mid-flight / reversal / settled states.
      app.clock!.pause();
      await app.press("label:Toggle sidebar");

      // Mid-flight at 64ms: sidebar and quota opacity are strictly between 0 and 1.
      await app.clock!.runFor(64);
      const midClose = await readProbe(app);
      expect(midClose.sidebar!).toBeGreaterThan(0.05);
      expect(midClose.sidebar!).toBeLessThan(0.95);
      expect(midClose.quota!).toBeGreaterThan(0.05);
      expect(midClose.quota!).toBeLessThan(0.95);
      expect(app.count("id:desktop-top-nav")).toBe(1);
      expect(app.count("label:Toggle sidebar")).toBe(1);

      // Mid-flight reversal: reopen while closing -> moves back toward 1 without jumping to 0.
      await app.press("label:Toggle sidebar");
      await app.clock!.runFor(48);
      const afterReverse = await readProbe(app);
      expect(afterReverse.sidebar!).toBeGreaterThan(midClose.sidebar!);
      expect(afterReverse.sidebar!).toBeLessThan(1);

      // Let reopen settle completely.
      await app.clock!.runFor(600);
      const reopened = await readProbe(app);
      expect(reopened.sidebar).toBe(1);
      expect(reopened.quota).toBe(0);
      expect(reopened.mounts[centerKey]).toBe(1);
      expect(reopened.scrollY).toBe(200);

      // Close completely and verify resting layout equals reduced-motion direct layout pixel-for-pixel.
      await app.press("label:Toggle sidebar");
      await app.clock!.runFor(600);
      const settledClosed = await readProbe(app);
      expect(settledClosed.sidebar).toBe(0);
      expect(settledClosed.quota).toBe(1);
      expect(settledClosed.mounts[centerKey]).toBe(1);
      expect(settledClosed.scrollY).toBe(200);

      // Reduced motion: sidebar snaps immediately (no spring displacement), quota fades in 100ms.
      reducedApp.clock!.pause();
      await reducedApp.press("label:Toggle sidebar");
      const reducedInstant = await readProbe(reducedApp);
      expect(reducedInstant.sidebar).toBe(0);
      await reducedApp.clock!.runFor(120);
      const reducedSettled = await readProbe(reducedApp);
      expect(reducedSettled.quota).toBe(1);

      expect(app.layout("id:desktop-sidebar-slot")?.width).toBe(
        reducedApp.layout("id:desktop-sidebar-slot")?.width,
      );
      expect(app.layout("id:desktop-detail-slot")).toEqual(
        reducedApp.layout("id:desktop-detail-slot"),
      );
      expect(app.layout("id:desktop-top-nav")).toEqual(reducedApp.layout("id:desktop-top-nav"));
      expect(app.layout("id:desktop-tabbar-prefix-spacer")).toEqual(
        reducedApp.layout("id:desktop-tabbar-prefix-spacer"),
      );

      // Dragging the sidebar resize handle follows 1:1 with zero animation delay.
      app.clock!.resume();
      await app.press("label:Toggle sidebar");
      await app.waitUntil(() => (app.layout("id:desktop-sidebar-slot")?.width ?? 0) > 200);
      const beforeDrag = app.layout("id:desktop-sidebar-slot")!.width;
      await app.drag("id:desktop-sidebar-resize-handle", { x: 40, y: 0 });
      const afterDrag = app.layout("id:desktop-sidebar-slot")!.width;
      expect(afterDrag).toBeGreaterThan(beforeDrag + 20);
    } finally {
      app.dispose();
      reducedApp.dispose();
    }
  }, 60_000);

  test("Item 2: right and bottom docks animate open/close, reverse mid-flight, keep content mounted without re-wrap, and match reduced-motion layout", async () => {
    const app = await open(ENTRY, {
      width: 1440,
      height: 900,
      platform: "linux",
      clock: {},
    });
    const reducedApp = await open(ENTRY, {
      width: 1440,
      height: 900,
      platform: "linux",
      reducedMotion: true,
      clock: {},
    });
    try {
      await app.waitFor("id:desktop-dock-motion-clip");
      await reducedApp.waitFor("id:desktop-dock-motion-clip");

      const clipWidth = app.layout("id:desktop-dock-motion-clip")!.width;
      const clipHeight = app.layout("id:desktop-dock-motion-clip")!.height;

      // Open right dock and verify mid-flight + settle.
      app.clock!.pause();
      await app.press("label:Toggle explorer");
      await app.clock!.runFor(64);
      const midRightOpen = await readProbe(app);
      expect(midRightOpen.rightDock!).toBeGreaterThan(0.05);
      expect(midRightOpen.rightDock!).toBeLessThan(0.95);

      await app.clock!.runFor(600);
      const rightOpened = await readProbe(app);
      expect(rightOpened.rightDock).toBe(1);
      const rightKey = Object.keys(rightOpened.mounts).find((k) => k.startsWith("changes:"))!;
      expect(rightOpened.mounts[rightKey]).toBe(1);

      // Close right dock: inner host temporarily widens past clip so live dock slides out without re-wrapping.
      await app.press("label:Toggle explorer");
      await app.clock!.runFor(64);
      const midRightClose = await readProbe(app);
      expect(midRightClose.rightDock!).toBeGreaterThan(0.05);
      expect(midRightClose.rightDock!).toBeLessThan(0.95);
      expect(app.layout("id:desktop-dock-motion-inner")!.width).toBeGreaterThan(clipWidth);

      // Mid-flight reversal while closing -> springs back open cleanly without remounting.
      await app.press("label:Toggle explorer");
      await app.clock!.runFor(48);
      const rightReversed = await readProbe(app);
      expect(rightReversed.rightDock!).toBeGreaterThan(midRightClose.rightDock!);
      await app.clock!.runFor(600);
      const rightReopened = await readProbe(app);
      expect(rightReopened.rightDock).toBe(1);
      expect(rightReopened.mounts[rightKey]).toBe(1);

      // Close right dock completely and compare with reduced-motion layout.
      await app.press("label:Toggle explorer");
      await app.clock!.runFor(600);
      expect(app.layout("id:desktop-dock-motion-inner")!.width).toBe(clipWidth);

      // Bottom dock open / close / mid-flight reversal.
      await app.press("label:toggle-bottom-dock");
      await app.clock!.runFor(64);
      const midBottomOpen = await readProbe(app);
      expect(midBottomOpen.bottomDock!).toBeGreaterThan(0.05);
      expect(midBottomOpen.bottomDock!).toBeLessThan(0.95);
      await app.clock!.runFor(600);
      const bottomOpened = await readProbe(app);
      expect(bottomOpened.bottomDock).toBe(1);
      const bottomKey = Object.keys(bottomOpened.mounts).find((k) => k.startsWith("terminal:"))!;
      expect(bottomOpened.mounts[bottomKey]).toBe(1);

      await app.press("label:toggle-bottom-dock");
      await app.clock!.runFor(64);
      const midBottomClose = await readProbe(app);
      expect(midBottomClose.bottomDock!).toBeGreaterThan(0.05);
      expect(midBottomClose.bottomDock!).toBeLessThan(0.95);
      expect(app.layout("id:desktop-dock-motion-inner")!.height).toBeGreaterThan(clipHeight);

      await app.clock!.runFor(600);
      expect(app.layout("id:desktop-dock-motion-inner")!.height).toBe(clipHeight);

      // Reduced motion opens/closes right dock immediately and matches resting layout.
      reducedApp.clock!.pause();
      await reducedApp.press("label:Toggle explorer");
      expect((await readProbe(reducedApp)).rightDock).toBe(1);
      await reducedApp.press("label:Toggle explorer");
      expect((await readProbe(reducedApp)).rightDock).toBe(0);
      expect(app.layout("id:desktop-dock-motion-inner")).toEqual(
        reducedApp.layout("id:desktop-dock-motion-inner"),
      );
    } finally {
      app.dispose();
      reducedApp.dispose();
    }
  }, 60_000);

  test("Item 3: pane maximize/restore runs FLIP growth + sibling fade, reverses mid-flight, preserves mounts/scroll, and honors reduceMotion", async () => {
    const app = await open(ENTRY, {
      width: 1440,
      height: 900,
      platform: "linux",
      clock: {},
    });
    const reducedApp = await open(ENTRY, {
      width: 1440,
      height: 900,
      platform: "linux",
      reducedMotion: true,
      clock: {},
    });
    try {
      await app.waitFor("label:Toggle explorer");
      await reducedApp.waitFor("label:Toggle explorer");

      // Open right dock so there are 2 visible panes (maximize icon appears).
      await app.press("label:Toggle explorer");
      await app.waitFor("label:Maximize pane");
      await app.press("label:scroll-center-200");
      const beforeZoom = await readProbe(app);
      const centerKey = Object.keys(beforeZoom.mounts).find((k) => k.startsWith("agent:"))!;
      const rightKey = Object.keys(beforeZoom.mounts).find((k) => k.startsWith("changes:"))!;

      // Maximize pane 0 with paused virtual clock.
      app.clock!.pause();
      await app.press("label:Maximize pane >> nth=0");
      await app.clock!.runFor(64);
      const midMax = await readProbe(app);
      expect(midMax.paneZoom!).toBeGreaterThan(0.05);
      expect(midMax.paneZoom!).toBeLessThan(0.95);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(true);

      // Reverse mid-maximize -> shrinks back smoothly from current progress.
      await app.press("label:Restore pane");
      await app.clock!.runFor(48);
      const midReverseRestore = await readProbe(app);
      expect(midReverseRestore.paneZoom!).toBeLessThan(midMax.paneZoom!);

      // Let restore settle and verify both panes are live without remounting.
      await app.clock!.runFor(600);
      const restored = await readProbe(app);
      expect(restored.paneZoom).toBe(1);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(false);
      expect(restored.mounts[centerKey]).toBe(1);
      expect(restored.mounts[rightKey]).toBe(1);
      expect(restored.scrollY).toBe(200);

      // Full maximize -> full restore cycle.
      await app.press("label:Maximize pane >> nth=0");
      await app.clock!.runFor(600);
      expect(app.shows("label:Restore pane")).toBe(true);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(false);

      await app.press("label:Restore pane");
      await app.clock!.runFor(64);
      const midRestore = await readProbe(app);
      expect(midRestore.paneZoom!).toBeGreaterThan(0.05);
      expect(midRestore.paneZoom!).toBeLessThan(0.95);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(true);

      await app.clock!.runFor(600);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(false);
      const finalProbe = await readProbe(app);
      expect(finalProbe.mounts[centerKey]).toBe(1);
      expect(finalProbe.mounts[rightKey]).toBe(1);
      expect(finalProbe.scrollY).toBe(200);

      // Reduced motion skips scale/translate FLIP and settles directly.
      await reducedApp.press("label:Toggle explorer");
      await reducedApp.waitFor("label:Maximize pane");
      reducedApp.clock!.pause();
      await reducedApp.press("label:Maximize pane >> nth=0");
      expect((await readProbe(reducedApp)).paneZoom).toBe(1);
      expect(reducedApp.shows("id:pane-zoom-backdrop")).toBe(false);
      await reducedApp.press("label:Restore pane");
      expect((await readProbe(reducedApp)).paneZoom).toBe(1);
      expect(app.layout("id:desktop-dock-motion-inner")).toEqual(
        reducedApp.layout("id:desktop-dock-motion-inner"),
      );
    } finally {
      app.dispose();
      reducedApp.dispose();
    }
  }, 60_000);

  test("Item 4: system window fullscreen/restore smoothly adapts chrome metrics, reverses mid-flight, and restores exact resting layout", async () => {
    const app = await open(ENTRY, {
      width: 1440,
      height: 900,
      platform: "linux",
      clock: {},
    });
    const reducedApp = await open(ENTRY, {
      width: 1440,
      height: 900,
      platform: "linux",
      reducedMotion: true,
      clock: {},
    });
    try {
      await app.waitFor("id:desktop-top-nav");
      await reducedApp.waitFor("id:desktop-top-nav");

      const initialTopNav = app.layout("id:desktop-top-nav")!;
      expect(initialTopNav.height).toBe(44);
      const initialProbe = await readProbe(app);
      const centerKey = Object.keys(initialProbe.mounts).find((k) => k.startsWith("agent:"))!;

      app.clock!.pause();
      await app.press("label:fullscreen-on");
      await app.clock!.runFor(64);
      const midEnter = await readProbe(app);
      expect(midEnter.fullscreen!).toBeGreaterThan(0.05);
      expect(midEnter.fullscreen!).toBeLessThan(0.95);

      // Reverse mid-fullscreen -> springs back toward windowed 0.
      await app.press("label:fullscreen-off");
      await app.clock!.runFor(48);
      const midExit = await readProbe(app);
      expect(midExit.fullscreen!).toBeLessThan(midEnter.fullscreen!);

      // Complete enter -> verify 40pt top bar, then restore -> verify exact 44pt resting layout.
      await app.press("label:fullscreen-on");
      await app.clock!.runFor(800);
      expect((await readProbe(app)).fullscreen).toBeCloseTo(1, 3);
      expect(app.layout("id:desktop-top-nav")!.height).toBe(40);

      await app.press("label:fullscreen-off");
      await app.clock!.runFor(800);
      const restored = await readProbe(app);
      expect(restored.fullscreen).toBeCloseTo(0, 3);
      expect(restored.mounts[centerKey]).toBe(1);
      expect(app.layout("id:desktop-top-nav")).toEqual(initialTopNav);

      // Reduced motion snaps fullscreen progress immediately and matches resting layout.
      reducedApp.clock!.pause();
      await reducedApp.press("label:fullscreen-on");
      expect((await readProbe(reducedApp)).fullscreen).toBe(1);
      expect(reducedApp.layout("id:desktop-top-nav")!.height).toBe(40);
      await reducedApp.press("label:fullscreen-off");
      expect((await readProbe(reducedApp)).fullscreen).toBe(0);
      expect(app.layout("id:desktop-top-nav")).toEqual(reducedApp.layout("id:desktop-top-nav"));
    } finally {
      app.dispose();
      reducedApp.dispose();
    }
  }, 60_000);
});
