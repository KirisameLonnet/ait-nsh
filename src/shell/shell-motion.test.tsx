import { describe, expect, open, test } from "nsh/test";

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

/** Selectors skip what is hidden from assistive tools, as a closing sidebar is at once; the tree has it. */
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

describe("Group 1 shell transitions (virtual clock, zero shipped scaffolding)", () => {
  test("Item 1: left sidebar open/close animates, reverses mid-flight, keeps fixed top-left nav, syncs quota, preserves scroll/mounts, and matches reduced-motion resting layout", async () => {
    const app = await open(ENTRY, { width: 1440, height: 900, platform: "linux", clock: {} });
    const reduced = await open(ENTRY, { width: 1440, height: 900, platform: "linux", reducedMotion: true, clock: {} });
    try {
      await app.waitFor("id:desktop-sidebar-slot");
      await reduced.waitFor("id:desktop-sidebar-slot");

      // Scroll center content and verify initial mount count is 1.
      await app.press("label:scroll-center-200");
      const initial = readState(app);
      expect(initial.scrollY).toBe(200);
      const centerKey = Object.keys(initial.mounts).find((k) => k.startsWith("agent:"))!;
      expect(initial.mounts[centerKey]).toBe(1);

      // Single unified top-left nav stays fixed at the exact same (x, y).
      expect(app.count("id:desktop-top-nav")).toBe(1);
      expect(app.count("label:Toggle sidebar")).toBe(1);
      const toggleOpen = app.layout("label:Toggle sidebar")!;
      const sidebarOpen = boxOf(app, "desktop-sidebar-slot")!;
      expect(sidebarOpen.width).toBeGreaterThan(200);
      expect(app.layout("id:statusbar-quota-motion")?.width ?? 0).toBe(0);

      // Pause clock and trigger sidebar close.
      app.clock!.pause();
      await app.press("label:Toggle sidebar");

      // Mid-flight at 64ms: sidebar close animation is still in progress (not hidden yet),
      // while reduced motion hides it immediately.
      await app.clock!.runFor(64);
      expect(boxOf(app, "desktop-sidebar-slot")!.hidden).toBe(false);
      expect(app.count("id:desktop-top-nav")).toBe(1);
      expect(app.count("label:Toggle sidebar")).toBe(1);

      // Mid-flight reversal: re-opening cancels pending hide timer and restores full sidebar cleanly.
      await app.press("label:Toggle sidebar");
      await app.clock!.runFor(450);
      expect(boxOf(app, "desktop-sidebar-slot")!.hidden).toBe(false);
      expect(boxOf(app, "desktop-sidebar-slot")!.width).toBe(sidebarOpen.width);
      expect(readState(app).mounts[centerKey]).toBe(1);
      expect(readState(app).scrollY).toBe(200);

      // Full close: settles to hidden width 0, quota visible, exact resting layout equal to reduced motion.
      await app.press("label:Toggle sidebar");
      await app.clock!.runFor(450);
      expect(boxOf(app, "desktop-sidebar-slot")!.width).toBe(0);
      expect(boxOf(app, "desktop-sidebar-slot")!.hidden).toBe(true);
      expect(app.layout("id:statusbar-quota-motion")!.width).toBeGreaterThan(20);
      expect(app.viewStyle("id:statusbar-quota-motion")!.opacity).toBeCloseTo(1, 2);

      const toggleClosed = app.layout("label:Toggle sidebar")!;
      expect(Math.abs(toggleClosed.x - toggleOpen.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(toggleClosed.y - toggleOpen.y)).toBeLessThanOrEqual(1);
      expect(readState(app).mounts[centerKey]).toBe(1);
      expect(readState(app).scrollY).toBe(200);

      // Reduced motion hides immediately at t=0 and matches normal settled layout pixel-for-pixel.
      reduced.clock!.pause();
      await reduced.press("label:Toggle sidebar");
      expect(boxOf(reduced, "desktop-sidebar-slot")!.hidden).toBe(true);
      await reduced.clock!.runFor(150);
      expect(boxOf(app, "desktop-sidebar-slot")).toEqual(boxOf(reduced, "desktop-sidebar-slot"));
      expect(app.layout("id:desktop-detail-slot")).toEqual(reduced.layout("id:desktop-detail-slot"));
      expect(app.layout("id:desktop-top-nav")).toEqual(reduced.layout("id:desktop-top-nav"));
      expect(app.layout("id:desktop-tabbar-prefix-spacer")).toEqual(reduced.layout("id:desktop-tabbar-prefix-spacer"));

      // Dragging the resize handle tracks 1:1 with zero animation delay.
      app.clock!.resume();
      await app.press("label:Toggle sidebar");
      await app.waitUntil(() => (boxOf(app, "desktop-sidebar-slot")?.width ?? 0) > 200);
      const beforeDrag = boxOf(app, "desktop-sidebar-slot")!.width;
      await app.drag("id:desktop-sidebar-resize-handle", { x: 40, y: 0 });
      expect(boxOf(app, "desktop-sidebar-slot")!.width).toBeGreaterThan(beforeDrag + 20);
    } finally {
      app.dispose();
      reduced.dispose();
    }
  }, 60_000);

  test("Item 2: right and bottom docks slide without re-wrap, reverse mid-flight, keep mounts intact, and match reduced-motion layout", async () => {
    const app = await open(ENTRY, { width: 1440, height: 900, platform: "linux", clock: {} });
    const reduced = await open(ENTRY, { width: 1440, height: 900, platform: "linux", reducedMotion: true, clock: {} });
    try {
      await app.waitFor("id:desktop-dock-motion-clip");
      await reduced.waitFor("id:desktop-dock-motion-clip");
      const clipW = app.layout("id:desktop-dock-motion-clip")!.width;
      const clipH = app.layout("id:desktop-dock-motion-clip")!.height;

      // Open right dock and verify mount count.
      await app.press("label:Toggle explorer");
      await app.waitFor("id:motion-right-panel");
      const rightKey = Object.keys(readState(app).mounts).find((k) => k.startsWith("changes:"))!;
      expect(readState(app).mounts[rightKey]).toBe(1);

      // Pause clock and close right dock: inner host widens past clip so live dock slides off-screen.
      app.clock!.pause();
      await app.press("label:Toggle explorer");
      await app.clock!.runFor(64);
      expect(app.layout("id:desktop-dock-motion-inner")!.width).toBeGreaterThan(clipW);

      // Mid-flight reversal: reopen cancels close timer without remounting right dock.
      await app.press("label:Toggle explorer");
      await app.clock!.runFor(450);
      expect(app.layout("id:desktop-dock-motion-inner")!.width).toBe(clipW);
      expect(app.shows("id:motion-right-panel")).toBe(true);
      expect(readState(app).mounts[rightKey]).toBe(1);

      // Full close settles back to clipW.
      await app.press("label:Toggle explorer");
      await app.clock!.runFor(450);
      expect(app.layout("id:desktop-dock-motion-inner")!.width).toBe(clipW);

      // Open both right and bottom docks to verify bottom dock close + right-dock bottom guard.
      app.clock!.resume();
      await app.press("label:Toggle explorer");
      await app.waitFor("id:motion-right-panel");
      await app.press("label:toggle-bottom-dock");
      await app.waitFor("id:motion-bottom-panel");
      const bottomKey = Object.keys(readState(app).mounts).find((k) => k.startsWith("terminal:"))!;
      expect(readState(app).mounts[bottomKey]).toBe(1);

      app.clock!.pause();
      await app.press("label:toggle-bottom-dock");
      await app.clock!.runFor(64);
      expect(app.layout("id:desktop-dock-motion-inner")!.height).toBeGreaterThan(clipH);
      // Right panel bottom edge stays guarded within the clip viewport while bottom dock slides out.
      const rightPanelMid = app.layout("id:motion-right-panel")!;
      const clipBox = app.layout("id:desktop-dock-motion-clip")!;
      expect(rightPanelMid.y + rightPanelMid.height).toBeLessThanOrEqual(clipBox.y + clipBox.height + 2);

      // Reverse mid-close on bottom dock -> stays mounted and open.
      await app.press("label:toggle-bottom-dock");
      await app.clock!.runFor(450);
      expect(app.layout("id:desktop-dock-motion-inner")!.height).toBe(clipH);
      expect(readState(app).mounts[bottomKey]).toBe(1);

      // Close both and compare resting layout with reduced motion.
      await app.press("label:toggle-bottom-dock");
      await app.press("label:Toggle explorer");
      await app.clock!.runFor(450);

      reduced.clock!.pause();
      await reduced.press("label:Toggle explorer");
      await reduced.press("label:Toggle explorer");
      // Reduced motion never enters delayed close expansion.
      expect(reduced.layout("id:desktop-dock-motion-inner")!.width).toBe(clipW);
      expect(app.layout("id:desktop-dock-motion-inner")).toEqual(
        reduced.layout("id:desktop-dock-motion-inner"),
      );
    } finally {
      app.dispose();
      reduced.dispose();
    }
  }, 60_000);

  test("Item 3: pane maximize/restore animates with backdrop fade, reverses mid-flight, keeps mounts/scroll, and honors reduceMotion", async () => {
    const app = await open(ENTRY, { width: 1440, height: 900, platform: "linux", clock: {} });
    const reduced = await open(ENTRY, { width: 1440, height: 900, platform: "linux", reducedMotion: true, clock: {} });
    try {
      await app.waitFor("label:Toggle explorer");
      await app.press("label:Toggle explorer");
      await app.waitFor("label:Maximize pane");
      await app.press("label:scroll-center-200");
      const before = readState(app);
      const centerKey = Object.keys(before.mounts).find((k) => k.startsWith("agent:"))!;
      const rightKey = Object.keys(before.mounts).find((k) => k.startsWith("changes:"))!;

      // Maximize pane 0 with paused clock: backdrop visible mid-flight.
      app.clock!.pause();
      await app.press("label:Maximize pane >> nth=0");
      await app.clock!.runFor(64);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(true);
      expect(app.shows("label:Restore pane")).toBe(true);

      // Mid-flight reversal back to split -> settles cleanly with both panes live and zero remounts.
      await app.press("label:Restore pane");
      await app.clock!.runFor(450);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(false);
      expect(app.shows("id:motion-right-panel")).toBe(true);
      expect(readState(app).mounts[centerKey]).toBe(1);
      expect(readState(app).mounts[rightKey]).toBe(1);
      expect(readState(app).scrollY).toBe(200);

      // Full maximize -> full restore cycle.
      await app.press("label:Maximize pane >> nth=0");
      await app.clock!.runFor(450);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(false);
      expect(app.shows("label:Restore pane")).toBe(true);

      await app.press("label:Restore pane");
      await app.clock!.runFor(64);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(true);
      await app.clock!.runFor(450);
      expect(app.shows("id:pane-zoom-backdrop")).toBe(false);
      expect(readState(app).mounts[centerKey]).toBe(1);
      expect(readState(app).mounts[rightKey]).toBe(1);
      expect(readState(app).scrollY).toBe(200);

      // Reduced motion skips backdrop & scale and produces identical resting layout.
      await reduced.press("label:Toggle explorer");
      await reduced.waitFor("label:Maximize pane");
      reduced.clock!.pause();
      await reduced.press("label:Maximize pane >> nth=0");
      expect(reduced.shows("id:pane-zoom-backdrop")).toBe(false);
      await reduced.press("label:Restore pane");
      expect(reduced.shows("id:pane-zoom-backdrop")).toBe(false);
      expect(app.layout("id:desktop-dock-motion-inner")).toEqual(
        reduced.layout("id:desktop-dock-motion-inner"),
      );
    } finally {
      app.dispose();
      reduced.dispose();
    }
  }, 60_000);

  test("Review #12: hiding sidebar mid-drag resets dragging so future sidebar layout animations still run", async () => {
    const app = await open(ENTRY, { width: 1440, height: 900, platform: "linux", clock: {} });
    try {
      await app.waitFor("id:desktop-sidebar-slot");
      await app.waitFor("id:desktop-sidebar-resize-handle");

      // Warm up one close/open + focus-mode cycle so initial measurements and focus match both runs.
      await app.press("label:Toggle sidebar");
      await app.waitUntil(() => boxOf(app, "desktop-sidebar-slot")?.hidden === true);
      await app.press("label:Toggle sidebar");
      await app.waitUntil(() => (boxOf(app, "desktop-sidebar-slot")?.width ?? 0) > 200);
      await app.press("label:toggle-focus-mode");
      await app.waitUntil(() => !app.shows("id:desktop-sidebar-resize-handle"));
      await app.press("label:toggle-focus-mode");
      await app.waitFor("id:desktop-sidebar-resize-handle");

      // Measure baseline ops/mountItems emitted by a normal animated close + open cycle (includes animateLayout).
      app.clock!.pause();
      const baseStart = app.workCounts();
      await app.press("label:Toggle sidebar");
      await app.clock!.runFor(450);
      await app.press("label:Toggle sidebar");
      await app.clock!.runFor(450);
      const baseEnd = app.workCounts();
      const baselineOps = baseEnd.ops - baseStart.ops;

      // Start dragging the sidebar resize handle via touch (keeps finger down) and hide the sidebar mid-drag via focus mode.
      app.clock!.resume();
      await app.touch([{ id: 1, actions: [{ type: "down", target: "id:desktop-sidebar-resize-handle" }] }]);
      await app.press("label:toggle-focus-mode");
      await app.waitUntil(() => !app.shows("id:desktop-sidebar-resize-handle"));
      await app.touch([{ id: 1, actions: [{ type: "up" }] }]);
      await app.press("label:toggle-focus-mode");
      await app.waitFor("id:desktop-sidebar-resize-handle");

      // Subsequent close + open must emit the exact same ops (including both animateLayout ops) as baseline.
      app.clock!.pause();
      const afterStart = app.workCounts();
      await app.press("label:Toggle sidebar");
      await app.clock!.runFor(450);
      await app.press("label:Toggle sidebar");
      await app.clock!.runFor(450);
      const afterEnd = app.workCounts();
      const afterOps = afterEnd.ops - afterStart.ops;
      expect(afterOps).toBe(baselineOps);
    } finally {
      app.dispose();
    }
  }, 60_000);
});
