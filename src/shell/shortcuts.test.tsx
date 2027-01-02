import { describe, expect, open, test } from "nsh/test";

import { moveTab, neighborPanel, splitOff } from "./dock-layout";
import { defaultKeys, SHORTCUTS } from "./shortcuts";

const ENTRY = "shell.fixture.tsx";
const tabs = (...panels: string[]) => ({ type: "tabs" as const, panels, activeIndex: 0 });

describe("shortcut table", () => {
  test("has one row per command and keeps the pane keys on macOS", () => {
    expect(new Set(SHORTCUTS.map((row) => row.id)).size).toBe(SHORTCUTS.length);
    expect(defaultKeys("shell.split-right", true)).toBe("mod+\\");
    expect(defaultKeys("shell.split-right", false)).toBeUndefined();
    expect(defaultKeys("files.quickOpen", false)).toBe("mod+k");
    expect(defaultKeys("shell.new-tab", false)).toBe("mod+shift+a");
  });
});

describe("panes", () => {
  test("a tab gets its own pane, is found next to it and moves back", () => {
    const split = splitOff({ center: tabs("a", "b") }, "b", "right");
    expect(split.center).toMatchObject({ type: "split", axis: "horizontal" });
    expect(neighborPanel(split, "a", "right")).toBe("b");
    expect(neighborPanel(split, "a", "down")).toBeUndefined();
    expect(moveTab(split, "a", "up")).toBe(split);
    const back = moveTab(split, "b", "left");
    expect(back.center).toMatchObject({ type: "split", children: [{ panels: ["a", "b"] }] });
  });
});

describe("keys in the app", () => {
  test("opens the command center, the help sheet and the new workspace flow", async () => {
    const app = await open(ENTRY, { width: 1360, height: 860, platform: "linux" });
    await app.keyboard.press("mod+k");
    await app.waitFor("label:Command center");
    await app.keyboard.press("escape");
    await app.waitUntil(() => app.count("label:Command center") === 0);
    await app.keyboard.press("shift+/");
    await app.waitFor("Keyboard shortcuts");
    expect(app.texts()).toContain("Toggle command center");
    expect(app.texts()).not.toContain("Split pane right");
    await app.keyboard.press("escape");
    await app.waitUntil(() => !app.texts().includes("Toggle command center"));
    await app.keyboard.press("mod+n");
    await app.waitFor("id:new-workspace-page");
    await app.waitFor("Chat");
    await app.waitFor("Recent");
    app.dispose();
  });

  test("splitting via keyboard shortcut restores a maximized pane first", async () => {
    const app = await open(ENTRY, { width: 1360, height: 860, platform: "macos" });
    try {
      // Split once via shortcut so a second pane exists and Maximize pane button appears.
      await app.keyboard.press("mod+\\");
      await app.waitUntil(() => app.count("label:Maximize pane") >= 2);
      await app.press("label:Maximize pane >> nth=0");
      await app.waitFor("label:Restore pane");

      // Trigger split again via the existing keyboard shortcut -> must restore maximization first.
      await app.keyboard.press("mod+\\");
      await app.waitUntil(() => !app.shows("label:Restore pane"));
      expect(app.count("label:Maximize pane")).toBeGreaterThanOrEqual(3);
    } finally {
      app.dispose();
    }
  });
});
