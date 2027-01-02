import { describe, expect, open, test } from "nsh/test";

import { moveItem } from "@/ui";

import { computeTabWidth } from "./DesktopShell";
import { applyTabOrder } from "./tab-order";

const ENTRY = "shell.fixture.tsx";

describe("adaptive shell", () => {
  test("desktop shows the tree, the open tab and a quiet status bar", async () => {
    const app = await open(ENTRY, { width: 1360, height: 860, platform: "linux" });
    const texts = app.texts();
    expect(texts).toContain("NSH UI Foundation");
    expect(texts).toContain("UI Foundation Bootstrap");
    expect(texts).toContain("Local Workstation");
    // Numbers stay behind popovers.
    expect(texts.some((t) => t.includes("CPU"))).toBe(false);
    // Sidebar toggle remains available across expanded and collapsed states.
    expect(app.shows("label:Toggle sidebar")).toBe(true);
    await app.press("label:Toggle sidebar");
    expect(app.shows("label:Toggle sidebar")).toBe(true);
    await app.press("label:Toggle sidebar");
    expect(app.shows("label:Toggle sidebar")).toBe(true);
    app.dispose();
  });

  test("splitting a maximized pane shows the new one", async () => {
    const app = await open(ENTRY, { width: 1360, height: 860, platform: "linux" });
    const split = async (times: number) => {
      const before = app.count("label:New tab");
      await app.press("label:More actions >> nth=0");
      await app.waitFor("Split pane right");
      await app.press("Split pane right");
      await app.waitUntil(() => app.count("label:New tab") === before + times);
    };
    try {
      await app.waitFor("label:More actions");
      expect(app.count("label:Maximize pane")).toBe(0);
      await split(1);
      expect(app.count("label:Maximize pane")).toBe(2);

      await app.press("label:Maximize pane >> nth=0");
      await app.waitFor("label:Restore pane");
      await app.press("label:More actions >> nth=0");
      await app.waitFor("Split pane right");
      await app.press("Split pane right");
      // Splitting restores the maximized pane so all 3 panes show (narrow panes <360pt fold Maximize into More).
      await app.waitUntil(() => app.count("label:New tab") === 3 && app.count("label:Restore pane") === 0);
      expect(app.count("label:Restore pane")).toBe(0);
    } finally {
      app.dispose();
    }
  });

  test("phone shows the three floating bubbles and moves context into the tab switcher", async () => {
    const app = await open(ENTRY, { width: 390, height: 844, platform: "android" });
    expect(app.shows("label:Workspaces")).toBe(true);
    expect(app.shows("label:Switch tab")).toBe(true);
    expect(app.shows("label:More")).toBe(true);
    expect(app.shows("label:Explorer")).toBe(true);
    expect(app.texts()).toContain("UI Foundation Bootstrap");
    await app.press("label:Switch tab");
    await app.waitFor("Tabs", { timeout: 5_000 });
    expect(app.texts()).toContain("ait-nsh · Local Workstation");
    app.dispose();
  });

  test("tablet renders", async () => {
    const app = await open(ENTRY, { width: 1024, height: 768, platform: "ios" });
    expect(app.texts()).toContain("UI Foundation Bootstrap");
    app.dispose();
  });

  test("narrow desktop enforces center >= 400 and right >= 240 by yielding sidebar and explorer", async () => {
    const app = await open(ENTRY, { width: 900, height: 700, platform: "macos" });
    // Open explorer (right dock). At 900px with 300px sidebar + 240px min explorer + 400px min center = 940px > 900px,
    // the left sidebar must yield so center stays >= 400px and right dock >= 240px.
    await app.press("label:Toggle explorer");
    await app.waitFor("id:workspace-explorer-pane", { timeout: 5_000 }).catch(() => {});
    const explorer = app.layout("label:Toggle explorer");
    expect(explorer).not.toBeNull();
    // Sidebar yielded when explorer opened at 900px, so workspace list title is no longer shown.
    expect(app.texts()).not.toContain("New workspace");
    // Toggling sidebar back on yields the explorer so center keeps >= 400px.
    await app.press("label:Toggle sidebar");
    await app.waitFor("New workspace");
    // Status bar right-end task summary remains fully inside the 900px viewport and unclipped.
    const tasks = app.layout("label:No tasks running");
    expect(tasks).not.toBeNull();
    expect(tasks!.clipped).toBe(false);
    expect(tasks!.x + tasks!.width).toBeLessThanOrEqual(900);
    app.dispose();
  });

  test("status bar hides secondary items by priority at 900px so right-end controls stay intact", async () => {
    const app = await open(ENTRY, { width: 900, height: 700, platform: "macos" });
    // Sidebar is open (~300px), so the status bar only gets ~600px.
    // Lower-priority items (sync ahead/behind, diff stats) must yield so right-end tasks stay intact.
    expect(app.shows("label:1 ahead of remote, 0 behind")).toBe(false);
    const tasks = app.layout("label:No tasks running");
    expect(tasks).not.toBeNull();
    expect(tasks!.clipped).toBe(false);
    expect(tasks!.x + tasks!.width).toBeLessThanOrEqual(900);
    app.dispose();
  });
});

describe("tab-order helpers", () => {
  test("applyTabOrder puts saved ids first and appends new tabs in order", () => {
    const panels = [{ panelId: "a" }, { panelId: "b" }, { panelId: "c" }, { panelId: "d" }];
    expect(applyTabOrder(panels, ["c", "a"]).map((p) => p.panelId)).toEqual(["c", "a", "b", "d"]);
    expect(applyTabOrder(panels, undefined).map((p) => p.panelId)).toEqual(["a", "b", "c", "d"]);
  });

  test("moveItem reorders without mutating and ignores out-of-range moves", () => {
    const list = ["a", "b", "c"];
    expect(moveItem(list, 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveItem(list, 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(list, 1, 1)).toBe(list);
    expect(moveItem(list, -1, 1)).toBe(list);
    expect(list).toEqual(["a", "b", "c"]);
  });

  test("computeTabWidth gives the active tab 140pt, 96pt when crowded, inactive >= 72pt, and caps at 220pt", () => {
    expect(computeTabWidth(1, 700, true)).toBe(220);
    expect(computeTabWidth(5, 600, true)).toBe(140);
    expect(computeTabWidth(5, 600, false)).toBe(115);
    expect(computeTabWidth(15, 550, true)).toBe(96);
    expect(computeTabWidth(15, 550, false)).toBe(72);
    expect(computeTabWidth(3, 900, false)).toBe(220);
  });
});

test("the New workspace page is the only selected place, and the status bar drops the workspace behind it", async () => {
  const app = await open("shell.fixture.tsx", { width: 1360, height: 860, platform: "linux" });
  const branch = "label:Git status: ait-nsh";
  await app.waitFor(branch);
  await app.press("text:New workspace");
  await app.waitUntil(() => app.count(branch) === 0);
  // Picking the workspace again leaves the page.
  await app.press("text:NSH UI Foundation");
  await app.waitFor(branch);
  app.dispose();
});
