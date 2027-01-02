import { describe, expect, open, test } from "nsh/test";

const ENTRY = "statusbar-sharing-safety.fixture.tsx";

describe("StatusBarSharing host scoping & cancellation safety", () => {
  test("hides Host A shares immediately on host switch and ignores late Host A responses after early return", async () => {
    const app = await open(ENTRY, { width: 1000, height: 600, platform: "linux" });
    try {
      // Host A loads its share.
      await app.waitFor("label:Shared with 1 person");

      // Defer listShares, then switch to Host B -> Host A's share indicator must vanish immediately.
      await app.press("label:defer list on");
      await app.press("label:host b");
      await app.waitUntil(() => !app.shows("label:Shared with 1 person"));

      // Resolve Host B -> shows Host B's share, not Host A's.
      await app.waitUntil(() => app.texts("label:log").join("|").includes("list:host-b"));
      await app.press("label:resolve list b");
      await app.waitFor("label:Shared with 1 person");
      await app.press("label:Shared with 1 person");
      await app.waitFor("text:bob@host-b.test");
      expect(app.texts()).not.toContain("alice@host-a.test");
      await app.keyboard.press("escape");

      // Start a deferred fetch for Host A, then switch to an offline host (early return in loadShares).
      await app.press("label:host a");
      await app.waitUntil(
        () =>
          app
            .texts("label:log")
            .join("|")
            .split("|")
            .filter((e) => e === "list:host-a").length >= 2,
      );
      await app.press("label:host offline");
      // Late Host A response arrives while on offline host -> must NOT show Host A's share.
      await app.press("label:resolve list a");
      expect(app.shows("label:Shared with 1 person")).toBe(false);
    } finally {
      app.dispose();
    }
  });

  test("closes confirmStop on host switch and never sends Host A resource to Host B", async () => {
    const app = await open(ENTRY, { width: 1000, height: 600, platform: "linux" });
    try {
      await app.waitFor("label:Shared with 1 person");

      // Arm host switch to B right as the Stop sharing dialog opens on Host A, then confirm.
      let dialogSeen = false;
      app.onDialog((dialog) => {
        if (dialog.title === "Stop sharing?") dialogSeen = true;
        return "Stop sharing";
      });
      await app.press("label:arm switch to b on stop");
      await app.press("label:Shared with 1 person");
      await app.waitFor("text:alice@host-a.test");
      await app.press("label:Stop sharing with alice@host-a.test");
      await app.waitUntil(() => app.texts("label:log").join("|").includes("list:host-b"));
      expect(dialogSeen).toBe(true);
      // Host A's resource must NEVER be sent to Host B (even with matching settingId/resourceKey).
      await app.waitFor("label:Shared with 1 person");
      expect(app.texts("label:log").join("|")).not.toContain("removeShare:");
      // Host B's share is still intact.
      await app.press("label:Shared with 1 person");
      await app.waitFor("text:bob@host-b.test");
      expect(app.texts()).not.toContain("alice@host-a.test");
    } finally {
      app.dispose();
    }
  });

  test("late removeShare reply from Host A does not remove Host B's shares", async () => {
    const app = await open(ENTRY, { width: 1000, height: 600, platform: "linux" });
    try {
      await app.waitFor("label:Shared with 1 person");
      await app.press("label:defer write on");
      await app.press("label:Shared with 1 person");
      await app.waitFor("text:alice@host-a.test");

      // Confirm stop on Host A while removeShare is deferred.
      app.onDialog(() => "Stop sharing");
      await app.press("label:Stop sharing with alice@host-a.test");
      await app.waitUntil(() =>
        app.texts("label:log").join("|").includes("removeShare:host-a:workspace:ws-1"),
      );

      // Switch to Host B before Host A's removeShare resolves; Host B loads its own share.
      await app.press("label:host b");
      await app.waitUntil(() => app.texts("label:log").join("|").includes("list:host-b"));
      await app.waitFor("label:Shared with 1 person");

      // Now Host A's removeShare resolves -> Host B's share must remain intact!
      await app.press("label:resolve writes");
      await app.press("label:Shared with 1 person");
      await app.waitFor("text:bob@host-b.test");
      expect(app.texts()).not.toContain("alice@host-a.test");
      await app.press("label:reset share state");
    } finally {
      app.dispose();
    }
  });

  test("preserves unknown-outcome share lock across status bar unmount/remount and isolates Host B Check status from Host A", async () => {
    const app = await open(ENTRY, { width: 1000, height: 600, platform: "linux" });
    try {
      await app.press("label:reset share state");
      await app.waitFor("label:Shared with 1 person");

      // Trigger an unknown outcome on Host A.
      await app.press("label:write lost on");
      app.onDialog(() => "Stop sharing");
      await app.press("label:Shared with 1 person");
      await app.waitFor("text:alice@host-a.test");
      await app.press("label:Stop sharing with alice@host-a.test");
      await app.waitUntil(() =>
        app.texts("label:log").join("|").includes("removeShare:host-a:workspace:ws-1"),
      );

      // Unmount and remount StatusBarSharing: Host A's lock must still be active!
      await app.press("label:toggle mount");
      await app.waitUntil(() => !app.shows("label:Shared with 1 person"));
      await app.press("label:toggle mount");
      await app.waitFor("label:Shared with 1 person");
      await app.press("label:Shared with 1 person");
      await app.waitFor("text:Check status");
      await expect(app.press("label:Stop sharing with alice@host-a.test")).rejects.toThrow(/disabled/);
      await app.keyboard.press("escape");

      // Trigger an unknown outcome on Host B too, then clear Host B via Check status.
      await app.press("label:host b");
      await app.waitFor("label:Shared with 1 person");
      await app.press("label:Shared with 1 person");
      await app.waitFor("text:bob@host-b.test");
      await app.press("label:Stop sharing with bob@host-b.test");
      await app.waitUntil(() =>
        app.texts("label:log").join("|").includes("removeShare:host-b:workspace:ws-1"),
      );
      await app.press("label:write lost off");
      await app.press("label:Shared with 1 person");
      await app.waitFor("text:Check status");
      await app.press("text:Check status");
      await app.waitUntil(() => !app.shows("text:Check status"));
      await app.keyboard.press("escape");

      // Switch back to Host A: Host B's Check status must NOT unlock Host A!
      // Arm list failure on Host A first so Check status stays locked on failure.
      await app.press("label:fail list a");
      await app.press("label:host a");
      await app.waitFor("label:Shared with 0 people");
      await app.press("label:Shared with 0 people");
      await app.waitFor("text:Check status");

      // Failing Check status on Host A keeps Host A locked.
      const beforeFailCount = app
        .texts("label:log")
        .join("|")
        .split("|")
        .filter((e) => e === "list:host-a").length;
      await app.press("text:Check status");
      await app.waitUntil(
        () =>
          app
            .texts("label:log")
            .join("|")
            .split("|")
            .filter((e) => e === "list:host-a").length > beforeFailCount,
      );
      expect(app.shows("text:Check status")).toBe(true);
      await app.keyboard.press("escape");

      // Succeeding Check status on Host A unlocks Host A.
      await app.press("label:fail list none");
      await app.press("label:Shared with 0 people");
      await app.waitFor("text:Check status");
      await app.press("text:Check status");
      await app.waitUntil(() => !app.shows("text:Check status"));
      await app.press("label:reset share state");
    } finally {
      app.dispose();
    }
  });
});
