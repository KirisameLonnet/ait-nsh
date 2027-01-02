import { describe, expect, open, test } from "nsh/test";

const ENTRY = "scripts-safety.fixture.tsx";

describe("ScriptsPopoverBody write-once safety", () => {
  test("preserves busy lock across popover close/reopen without locking another host/workspace", async () => {
    const app = await open(ENTRY, { width: 800, height: 600, platform: "linux" });
    try {
      await app.press("label:reset scripts state");
      await app.press("label:mode pending");
      await app.waitFor("label:Start lint");
      await app.press("label:Start lint");
      await app.waitUntil(() =>
        app.texts("label:log").join("|").includes("run:host-a:host-a/ws-1:lint:start"),
      );

      // Close and reopen the popover while request is still in-flight: must stay busy/locked.
      await app.press("label:toggle popover");
      await app.waitUntil(() => !app.shows("label:Start lint"));
      await app.press("label:toggle popover");
      await app.waitFor("label:Start lint");
      await expect(app.press("label:Start lint")).rejects.toThrow(/disabled/);
      const runsBeforeResolve = app
        .texts("label:log")
        .join("|")
        .split("|")
        .filter((e) => e === "run:host-a:host-a/ws-1:lint:start");
      expect(runsBeforeResolve).toHaveLength(1);

      // Another host/workspace must NOT be locked by host-a/ws-1's busy state.
      await app.press("label:switch ws-b");
      await app.press("label:mode ok");
      await app.press("label:Start lint");
      await app.waitUntil(() =>
        app.texts("label:log").join("|").includes("run:host-b:host-b/ws-1:lint:start"),
      );

      // Resolve pending request on host-a and clean up.
      await app.press("label:resolve pending");
      await app.press("label:reset scripts state");
    } finally {
      app.dispose();
    }
  });

  test("preserves unknown-outcome lock across close/reopen and only unlocks after reload succeeds", async () => {
    const app = await open(ENTRY, { width: 800, height: 600, platform: "linux" });
    try {
      await app.press("label:reset scripts state");
      await app.press("label:mode lost");
      await app.waitFor("label:Start lint");
      await app.press("label:Start lint");
      await app.waitFor("text:Check status");

      // Close and reopen popover: lock and Check status must remain.
      await app.press("label:toggle popover");
      await app.waitUntil(() => !app.shows("text:Check status"));
      await app.press("label:toggle popover");
      await app.waitFor("text:Check status");

      // Attempting another run while locked must be blocked (button disabled).
      await app.press("label:mode ok");
      await expect(app.press("label:Start lint")).rejects.toThrow(/disabled/);
      const runs = app
        .texts("label:log")
        .join("|")
        .split("|")
        .filter((e) => e.startsWith("run:host-a:"));
      expect(runs).toHaveLength(1);

      // Check status while host is offline stays locked and explains.
      await app.press("label:host offline");
      await app.press("text:Check status");
      await app.waitFor("text:Host is offline. Reconnect and check status before trying again.");
      expect(app.shows("text:Check status")).toBe(true);

      // Check status when reload fails stays locked and explains.
      await app.press("label:host online");
      await app.press("label:reload error");
      await app.press("text:Check status");
      await app.waitFor("text:Host read failed");
      expect(app.shows("text:Check status")).toBe(true);

      // Check status when reload returns offline state stays locked.
      await app.press("label:reload offline");
      await app.press("text:Check status");
      await app.waitFor("text:Host is offline. Reconnect and check status before trying again.");
      expect(app.shows("text:Check status")).toBe(true);

      // Check status when reload succeeds unlocks and allows running again.
      await app.press("label:reload ready");
      await app.press("text:Check status");
      await app.waitUntil(() => !app.shows("text:Check status"));
      await app.press("label:Start lint");
      await app.waitUntil(
        () =>
          app
            .texts("label:log")
            .join("|")
            .split("|")
            .filter((e) => e === "run:host-a:host-a/ws-1:lint:start").length === 2,
      );
      await app.press("label:reset scripts state");
    } finally {
      app.dispose();
    }
  });
});
