import { describe, expect, open, test } from "nsh/test";

describe("workspace hover card dismissal when menus open", () => {
  test("hides the hover card when right-click context menu or any other menu opens", async () => {
    const app = await open("./hover-card.fixture.tsx", {
      width: 800,
      height: 600,
      platform: "macos",
      clock: {},
    });
    try {
      // 1. Right-clicking to open the workspace context menu blocks the hover card from appearing
      //    even while the pointer stays over the row past the 500ms openDelay.
      await app.rightClick("id:hover-row >> Hover Target Workspace");
      await app.waitFor("Copy path");
      await app.clock!.runFor(600);
      expect(app.texts()).not.toContain("Worktree");

      // 2. After closing the context menu, hovering over the workspace row opens its hover card normally
      //    with full title, diff stats, host, branch, directory, and PR details.
      await app.keyboard.press("escape");
      await app.hover("Other Menu");
      await app.clock!.runFor(400);
      await app.hover("id:hover-row >> Hover Target Workspace");
      await app.clock!.runFor(600);
      const shown = app.texts();
      expect(shown).toContain("Worktree");
      expect(shown).toContain("+4.2k");
      expect(shown).toContain("-80");
      expect(shown).toContain("feat/hover-card");
      expect(shown).toContain("turn-checkpoint-browser");
      expect(shown).toContain("#418 Tool rows and hover card polish");
      expect(shown).toContain("4 checks passing");
      expect(app.layout("id:hover-card-workspace-host")).not.toBeNull();
      const prTitleBox = app.layout("id:hover-card-workspace-pr-title")!;
      const prChecksBox = app.layout("id:hover-card-workspace-pr-checks")!;
      expect(Math.abs(prChecksBox.x - prTitleBox.x)).toBeLessThanOrEqual(1);

      // 3. Opening any menu while the hover card is open immediately dismisses it and blocks re-opening.
      await app.press("Other Menu");
      await app.waitFor("Other Action");
      await app.waitFor("Worktree", { state: "gone", timeout: 1_000 });
      expect(app.texts()).not.toContain("Worktree");
      await app.hover("id:hover-row >> Hover Target Workspace");
      await app.clock!.runFor(600);
      expect(app.texts()).not.toContain("Worktree");
    } finally {
      app.dispose();
    }
  });
});
