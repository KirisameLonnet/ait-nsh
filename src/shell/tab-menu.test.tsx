import { describe, expect, open, test } from "nsh/test";

import { resolveTabFilePaths } from "./TabMenu";

function assertOrder(app: Awaited<ReturnType<typeof open>>, labels: readonly string[]) {
  const ys = labels.map((label) => {
    const box = app.layout(`text:${label}`);
    expect(box).not.toBeNull();
    return { label, y: box!.y };
  });
  for (let i = 1; i < ys.length; i += 1) {
    expect(ys[i]!.y).toBeGreaterThan(ys[i - 1]!.y);
  }
}

describe("tab context menu and pane overflow menu parity", () => {
  test("renders exact items and order for agent, terminal, file, and other tabs", async () => {
    const app = await open("./tab-menu.fixture.tsx", {
      width: 900,
      height: 700,
      platform: "macos",
    });
    try {
      // 1. Agent tab: copy/rename + WM placement + close + reload, with 7-char agent id hint.
      await app.press("Open Agent Menu");
      await app.waitFor("Copy resume command");
      assertOrder(app, [
        "Copy resume command",
        "Copy agent id",
        "Rename",
        "Move to side",
        "Split right",
        "Split down",
        "Close to the left",
        "Close to the right",
        "Close other tabs",
        "Reload agent",
        "Close",
      ]);
      expect(app.texts()).toContain("abcdef1");
      for (const removed of [
        "Share…",
        "Find in conversation",
        "Detailed tool output",
        "Side question (/btw)",
        "Export session…",
        "Zoom pane",
      ]) {
        expect(app.texts()).not.toContain(removed);
      }
      await app.keyboard.press("escape");

      // 2. Terminal tab: Copy terminal id (7-char hint) + Rename + WM placement + close actions.
      await app.press("Open Terminal Menu");
      await app.waitFor("Copy terminal id");
      assertOrder(app, [
        "Copy terminal id",
        "Rename",
        "Move to side",
        "Split right",
        "Split down",
        "Close to the left",
        "Close to the right",
        "Close other tabs",
        "Close",
      ]);
      expect(app.texts()).toContain("term987");
      expect(app.texts()).not.toContain("Copy resume command");
      expect(app.texts()).not.toContain("Reload agent");
      await app.keyboard.press("escape");

      // A tab that asked for a new terminal acts on the one it got, and offers nothing before that.
      await app.press("Open Requested Terminal Menu");
      await app.waitFor("Copy terminal id");
      expect(app.texts()).toContain("realter");
      await app.keyboard.press("escape");
      await app.press("Open Pending Terminal Menu");
      await app.waitFor("Close other tabs");
      expect(app.texts()).not.toContain("Copy terminal id");
      expect(app.texts()).not.toContain("Rename");
      await app.keyboard.press("escape");

      // 3. File tab: Copy path + Copy relative path + WM placement + close actions (no Rename / Reload).
      await app.press("Open File Menu");
      await app.waitFor("Copy relative path");
      assertOrder(app, [
        "Copy path",
        "Copy relative path",
        "Move to side",
        "Split right",
        "Split down",
        "Close to the left",
        "Close to the right",
        "Close other tabs",
        "Close",
      ]);
      expect(app.texts()).not.toContain("Rename");
      expect(app.texts()).not.toContain("Reload agent");
      await app.keyboard.press("escape");

      // 4. Other tab (browser): WM placement + 4 close items.
      await app.press("Open Other Menu");
      await app.waitFor("Close other tabs");
      assertOrder(app, [
        "Move to side",
        "Split right",
        "Split down",
        "Close to the left",
        "Close to the right",
        "Close other tabs",
        "Close",
      ]);
      expect(app.texts()).not.toContain("Copy path");
      expect(app.texts()).not.toContain("Rename");
      expect(app.texts()).not.toContain("Reload agent");
      await app.keyboard.press("escape");

      // 5. Tab bar overflow menu: only Split pane right / Split pane down.
      await app.press("label:More actions");
      await app.waitFor("Split pane right");
      assertOrder(app, ["Split pane right", "Split pane down"]);
      for (const removed of ["Task Board", "Focus mode", "Settings", "Copy path"]) {
        expect(app.texts()).not.toContain(removed);
      }
      await app.press("Split pane right");
      await app.waitFor("text:split:right");

      // 6. New tab menu: includes Pull request for Git workspaces, no Task Board.
      await app.press("label:New tab");
      await app.waitFor("Agent");
      assertOrder(app, [
        "Agent",
        "Bot",
        "Terminal",
        "Changes",
        "Files",
        "Pull request",
        "Browser",
        "Setup",
      ]);
      expect(app.texts()).not.toContain("Task Board");
      await app.keyboard.press("escape");

      // 7. Workspace menu: upstream order, labels, no Import session….
      await app.press("Open Workspace Menu");
      await app.waitFor("Rename workspace");
      assertOrder(app, [
        "Copy path",
        "Copy branch name",
        "Rename workspace",
        "Workspace settings",
        "Labels",
        "Archive",
      ]);
      expect(app.texts()).not.toContain("Import session…");
      expect(app.texts()).not.toContain("Archive…");
      await app.keyboard.press("escape");
    } finally {
      app.dispose();
    }
  });

  test("disables non-executable menu items for non-closable tabs and unavailable actions", async () => {
    const app = await open("./tab-menu.fixture.tsx", {
      width: 900,
      height: 700,
      platform: "macos",
    });
    try {
      // Non-closable tab: Close is disabled in the menu tree.
      await app.press("Open Pinned Menu");
      await app.waitFor("Close");
      await expect(app.press("Close")).rejects.toThrow(/is disabled/);
      expect(app.texts()).toContain("closed:");
      await app.keyboard.press("escape");

      // Tab whose only left/other sibling is non-closable: Close to the left & Close other tabs
      // are disabled, while Close on this closable tab remains enabled and works.
      await app.press("Open Next To Pinned Menu");
      await app.waitFor("Close to the left");
      await expect(app.press("Close to the left")).rejects.toThrow(/is disabled/);
      await expect(app.press("Close other tabs")).rejects.toThrow(/is disabled/);
      await app.press("Close");
      await app.waitFor("text:closed:panel-browser");

      // Agent without resumeCommand: Copy resume command is disabled.
      await app.press("Open Agent Menu");
      await app.waitFor("Copy resume command");
      await expect(app.press("Copy resume command")).rejects.toThrow(/is disabled/);
      await app.keyboard.press("escape");
    } finally {
      app.dispose();
    }
  });

  test("resolveTabFilePaths resolves relative, inside-root, outside-root, and home paths", () => {
    expect(resolveTabFilePaths("src/app.tsx", "/repo/ait")).toEqual({
      absolutePath: "/repo/ait/src/app.tsx",
      relativePath: "src/app.tsx",
    });
    expect(resolveTabFilePaths("/repo/ait/src/app.tsx", "/repo/ait")).toEqual({
      absolutePath: "/repo/ait/src/app.tsx",
      relativePath: "src/app.tsx",
    });
    expect(resolveTabFilePaths("/tmp/other.txt", "/repo/ait")).toEqual({
      absolutePath: "/tmp/other.txt",
      relativePath: null,
    });
    expect(resolveTabFilePaths("~/notes.md", "/repo/ait")).toEqual({
      absolutePath: null,
      relativePath: null,
    });
  });
});
