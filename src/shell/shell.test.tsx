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

  test("computeTabWidth guarantees active >= 140pt, inactive >= 72pt, and caps at 220pt", () => {
    expect(computeTabWidth(1, 700, true)).toBe(220);
    expect(computeTabWidth(5, 600, true)).toBe(140);
    expect(computeTabWidth(5, 600, false)).toBe(115);
    expect(computeTabWidth(15, 550, true)).toBe(140);
    expect(computeTabWidth(15, 550, false)).toBe(72);
    expect(computeTabWidth(3, 900, false)).toBe(220);
  });
});
