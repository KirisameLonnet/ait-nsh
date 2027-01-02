import { describe, expect, open, test } from "nsh/test";

const ENTRY = "git-safety.fixture.tsx";

describe("Git dialogs workspace pinning and unified write-once locking", () => {
  test("Commit dialog keeps user input and commits to original serverId + workspaceId after switching workspace", async () => {
    const app = await open(ENTRY, { width: 960, height: 640, platform: "linux" });
    try {
      await app.press("label:reset git state");
      await app.press("label:Git actions");
      await app.waitFor("text:Commit");
      await app.press("text:Commit");
      await app.waitFor("label:Commit message");
      await app.type("label:Commit message", "feat: pinned commit");

      // Switch active workspace while Commit dialog is open (via shortcut so dialog stays open).
      await app.keyboard.press("f9");
      await app.waitFor("text:host-b/ws-b");

      // Submit still commits to host-a/ws-a with the typed message preserved.
      await app.press("text:Commit");
      await app.waitUntil(() =>
        app
          .texts("label:log")
          .join("|")
          .includes('action:host-a:host-a/ws-a:commit:{"message":"feat: pinned commit"}'),
      );
      expect(app.texts("label:log").join("|")).not.toContain("host-b/ws-b");
    } finally {
      app.dispose();
    }
  });

  test("SwitchBranchDialog keeps pinned workspaceId across stashSave, switchBranch, stashList and stashPop awaits", async () => {
    const app = await open(ENTRY, { width: 960, height: 640, platform: "linux" });
    try {
      await app.press("label:reset git state");
      await app.press("label:arm switch b on alert");
      await app.press("label:Git actions");
      await app.waitFor("text:Switch branch…");
      await app.press("text:Switch branch…");
      await app.waitFor("text:feat/target");

      // Switch active workspace to ws-b right when the Stash & Switch alert opens.
      app.onDialog((dialog) => {
        if (dialog.title === "Uncommitted changes") return "Stash & Switch";
        if (dialog.title === "Restore stashed changes?") return "Restore";
        return "OK";
      });
      await app.press("text:feat/target");

      await app.waitUntil(() =>
        app.texts("label:log").join("|").includes("stashPop:host-a/ws-a:0"),
      );
      const logText = app.texts("label:log").join("|");
      expect(logText).toContain("stashSave:host-a/ws-a:feat/a");
      expect(logText).toContain("switch:host-a/ws-a:feat/target");
      expect(logText).toContain("stashList:host-a/ws-a:true");
      expect(logText).toContain("stashPop:host-a/ws-a:0");
      expect(logText).not.toContain("host-b/ws-b");
    } finally {
      app.dispose();
    }
  });

  test("StashDialog popStash keeps pinned workspaceId across confirmation await", async () => {
    const app = await open(ENTRY, { width: 960, height: 640, platform: "linux" });
    try {
      await app.press("label:reset git state");
      await app.press("label:arm switch b on alert");
      await app.press("label:Git actions");
      await app.waitFor("text:Stashes…");
      await app.press("text:Stashes…");
      await app.waitFor("text:Pop");

      app.onDialog(() => "Pop");
      await app.press("text:Pop");

      await app.waitUntil(() =>
        app.texts("label:log").join("|").includes("stashPop:host-a/ws-a:0"),
      );
      const logText = app.texts("label:log").join("|");
      expect(logText).toContain("stashPop:host-a/ws-a:0");
      expect(logText).not.toContain("host-b/ws-b");
    } finally {
      app.dispose();
    }
  });

  test("Merge from base, rename branch, and stash unknown outcomes share the executeGitActionOnce lock", async () => {
    const app = await open(ENTRY, { width: 960, height: 640, platform: "linux" });
    try {
      await app.press("label:reset git state");

      // 1. Merge from base unknown outcome locks workspace and blocks executeGitActionOnce (push).
      app.onDialog((dialog) => {
        if (dialog.title?.startsWith("Merge from")) return "Merge";
        return "OK";
      });
      await app.press("label:arm lost");
      await app.press("label:Git actions");
      await app.waitFor("text:Merge from base");
      await app.press("text:Merge from base");
      await app.waitFor("text:lockA:true:Merge from main");

      // Push via executeGitActionOnce must be blocked by the same lock.
      await app.press("label:try push ws a");
      await app.waitUntil(() => app.texts("label:log").join("|").includes("pushA:false"));
      expect(app.texts("label:log").join("|")).not.toContain("action:host-a:host-a/ws-a:push");

      // Check status failing keeps lock; succeeding unlocks.
      await app.press("label:refresh fail on");
      await app.press("label:Git actions");
      await app.waitFor("text:Check status");
      await app.press("text:Check status");
      await app.waitUntil(() => app.texts("label:log").join("|").includes("refresh:host-a/ws-a"));
      expect(app.texts("label:ws a lock").join("")).toContain("lockA:true:");

      await app.press("label:refresh fail off");
      await app.press("label:Git actions");
      await app.waitFor("text:Check status");
      await app.press("text:Check status");
      await app.waitFor("text:lockA:false:none");

      // 2. Rename branch unknown outcome also sets the shared lock.
      await app.press("label:arm lost");
      await app.press("label:Git actions");
      await app.waitFor("text:Rename branch…");
      await app.press("text:Rename branch…");
      await app.waitFor("label:New branch name");
      await app.type("label:New branch name", "feat/renamed");
      await app.press("text:Rename");
      await app.waitFor("text:lockA:true:Rename branch");
      await expect(app.press("text:Rename")).rejects.toThrow(/disabled/);

      // Close dialog and verify Stashes cannot write while locked, then reset.
      await app.press("text:Cancel");
      await app.waitUntil(() => !app.shows("text:Rename branch"));
      await app.press("label:reset git state");

      // 3. Stash save unknown outcome sets the shared lock.
      await app.press("label:arm lost");
      await app.press("label:Git actions");
      await app.waitFor("text:Stashes…");
      await app.press("text:Stashes…");
      await app.waitFor("text:Stash changes");
      await app.press("text:Stash changes");
      await app.waitFor("text:lockA:true:Stash changes");
      await expect(app.press("text:Stash changes")).rejects.toThrow(/disabled/);
      await app.press("text:Close");
      await app.waitUntil(() => !app.shows("text:Stashes"));
      await app.press("label:reset git state");
    } finally {
      app.dispose();
    }
  });
});
