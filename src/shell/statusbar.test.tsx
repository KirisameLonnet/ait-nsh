import { describe, expect, open, test } from "nsh/test";

import {
  DEFAULT_STATUS_BAR_ITEMS,
  formatStatusBarQuotaTooltip,
  mergeStatusBarItems,
} from "./StatusBar";

const ENTRY = "statusbar.fixture.tsx";

describe("status bar config migration", () => {
  test("preserves existing saved items while enabling new scripts/sharing and keeping context off", () => {
    const legacySaved = JSON.stringify({
      host: false,
      cpu: false,
      memory: true,
      network: true,
      branch: true,
      diff: false,
    });
    const merged = mergeStatusBarItems(legacySaved);
    expect(merged.host).toBe(true);
    expect(merged.cpu).toBe(false);
    expect(merged.network).toBe(true);
    expect(merged.diff).toBe(false);
    expect(merged.scripts).toBe(true);
    expect(merged.sharing).toBe(true);
    expect(merged.context).toBe(false);
    expect(DEFAULT_STATUS_BAR_ITEMS.context).toBe(false);
  });

  test("formats collapsed status bar quota tooltip with provider, window, usage and reset time", () => {
    const now = Date.UTC(2027, 0, 2, 12, 0, 0);
    expect(
      formatStatusBarQuotaTooltip(
        {
          providerName: "Claude",
          windowLabel: "5h limit",
          percent: 42,
          resetsAt: now + 2 * 3_600_000 + 15 * 60_000,
        },
        now,
      ),
    ).toBe("Claude · 5h limit · 42% · Resets in 2h 15m");
    expect(
      formatStatusBarQuotaTooltip(
        {
          providerName: "Codex",
          windowLabel: "Weekly",
          percent: 18,
        },
        now,
      ),
    ).toBe("Codex · Weekly · 18%");
  });
});

describe("status bar workspace actions", () => {
  test("Git group opens card with computed primary action, PR link, and View changes; non-git hides it", async () => {
    const app = await open(ENTRY, { width: 1280, height: 640, platform: "linux" });
    try {
      await app.waitFor("label:Git status: feat/statusbar");
      await app.press("label:Git status: feat/statusbar");
      await app.waitFor("text:View changes");
      expect(app.texts()).toContain("Commit");
      expect(app.texts()).toContain("#164 Status bar actions");
      expect(app.shows("label:Open pull request #164")).toBe(true);
      // Two commits wait for a push; what the branch does not call for stays under "More".
      expect(app.texts()).toContain("Push");
      for (const folded of ["Pull", "Rebase", "Stashes…", "Reset workspace"]) {
        expect(app.texts()).not.toContain(folded);
      }
      await app.press("label:More Git actions");
      await app.waitFor("text:Reset workspace");
      expect(app.texts()).toContain("Rebase");
      await app.press("label:View changes");
      await app.waitUntil(() => app.texts("label:log").join("\n").includes("openTarget:changes_tree"));

      // Unpushed -> Push (2)
      await app.press("label:scenario unpushed");
      await app.press("label:Git status: feat/statusbar");
      await app.waitFor("text:Push (2)");
      await app.keyboard.press("escape");

      // Open PR ready to merge -> Merge PR (squash)
      await app.press("label:scenario pr-mergeable");
      await app.press("label:Git status: feat/statusbar");
      await app.waitFor("text:Merge PR (squash)");
      await app.keyboard.press("escape");

      // Clean on base branch -> Up to date
      await app.press("label:scenario clean");
      await app.waitFor("label:Git status: main");
      await app.press("label:Git status: main");
      await app.waitFor("text:Up to date");
      await app.keyboard.press("escape");

      // Non-git directory -> Git group hidden
      await app.press("label:scenario non-git");
      await app.waitUntil(() => !app.shows("label:Git status: main"));
    } finally {
      app.dispose();
    }
  });

  test("Git unknown outcome locks writes and offers Check status without retrying", async () => {
    const app = await open(ENTRY, { width: 1280, height: 640, platform: "linux" });
    try {
      await app.press("label:scenario git-lost");
      await app.press("label:Git status: feat/statusbar");
      await app.waitFor("text:Push (2)");
      await app.press("text:Push (2)");
      await app.waitUntil(() => app.texts("label:log").join("\n").includes("git:push:{}"));

      // Re-open Git card: Check status appears and refreshes status.
      await app.press("label:Git status: feat/statusbar");
      await app.waitFor("text:Check status");
      await app.press("text:Check status");
      await app.waitUntil(() => app.texts("label:log").join("\n").includes("gitRefresh:ws-1"));
      await app.waitUntil(() => !app.shows("text:Check status"));
    } finally {
      app.dispose();
    }
  });

  test("Scripts item shows running port, multi running, failed state, and opens popover controls", async () => {
    const app = await open(ENTRY, { width: 1280, height: 640, platform: "linux" });
    try {
      await app.waitFor("label:Scripts: web :3000");
      await app.press("label:Scripts: web :3000");
      await app.waitFor("label:Stop web");
      expect(app.shows("label:Restart web")).toBe(true);
      expect(app.shows("label:Open web")).toBe(true);
      expect(app.shows("label:Start lint")).toBe(true);
      await app.press("label:Start lint");
      await app.waitUntil(() => app.texts("label:log").join("\n").includes("script:lint:start"));
      await app.keyboard.press("escape");

      await app.press("label:scenario scripts-multi");
      await app.waitFor("label:Scripts: 2 running");

      await app.press("label:scenario scripts-failed");
      await app.waitFor("label:Scripts: api failed");
    } finally {
      app.dispose();
    }
  });

  test("Sharing shows active count for owner, hides when unshared, and shows read-only/writable for guests", async () => {
    const app = await open(ENTRY, { width: 1280, height: 640, platform: "linux" });
    try {
      // Owner with active shares (2 direct recipients + 1 group = 3)
      await app.waitFor("label:Shared with 3 people");
      await app.press("label:Shared with 3 people");
      await app.waitFor("text:Core Team");
      expect(app.shows("label:Stop sharing with Core Team")).toBe(true);

      // Confirm stop removes share
      app.onDialog(() => "Stop sharing");
      await app.press("label:Stop sharing with Core Team");
      await app.waitUntil(() =>
        app.texts("label:log").join("\n").includes("shareRemove:project:proj-1"),
      );

      // Owner with no shares -> hidden
      await app.press("label:scenario not-sharing");
      await app.waitUntil(() => !app.shows("label:Shared with 2 people"));

      // Guest read-only -> shows Read-only identity, zero write buttons in Git, Scripts, Sharing
      await app.press("label:scenario guest-readonly");
      await app.waitFor("label:Shared workspace: Read-only (Viewer)");
      await app.press("label:Shared workspace: Read-only (Viewer)");
      await app.waitFor("text:Shared with you");
      expect(app.texts()).toContain("Only the host owner can manage sharing.");
      await app.keyboard.press("escape");

      await app.press("label:Git status: feat/statusbar");
      await app.waitFor("text:View changes");
      expect(app.texts()).toContain("Read-only");
      expect(app.texts()).not.toContain("Commit");
      expect(app.texts()).not.toContain("Reset workspace");
      await app.keyboard.press("escape");

      await app.press("label:Scripts: web :3000");
      await app.waitFor("label:Open web");
      expect(app.shows("label:Stop web")).toBe(false);
      expect(app.shows("label:Start lint")).toBe(false);
      await app.keyboard.press("escape");

      // Guest writable -> shows Writable identity
      await app.press("label:scenario guest-writable");
      await app.waitFor("label:Shared workspace: Writable (Collaborator)");
    } finally {
      app.dispose();
    }
  });

  test("Offline host reconnects on click and hides write actions; no-workspace hides workspace groups", async () => {
    const app = await open(ENTRY, { width: 1280, height: 640, platform: "linux" });
    try {
      await app.press("label:scenario host-offline");
      await app.waitFor("label:Host offline: Local Workstation. Click to reconnect");
      await app.press("label:Host offline: Local Workstation. Click to reconnect");
      await app.waitUntil(() => app.texts("label:log").join("\n").includes("reconnect:host-local"));
      await app.keyboard.press("escape");

      // Offline Git card shows Host offline and no write buttons
      await app.press("label:Git status: feat/statusbar");
      await app.waitFor("text:Host offline");
      expect(app.texts()).not.toContain("Commit");
      await app.keyboard.press("escape");

      // Offline Scripts card has no start/stop buttons
      await app.press("label:Scripts: web :3000");
      await app.waitFor("text:Offline");
      expect(app.shows("label:Stop web")).toBe(false);
      await app.keyboard.press("escape");

      // No workspace hides Git, Scripts, Sharing
      await app.press("label:scenario no-workspace");
      await app.waitUntil(() => !app.shows("label:Git status: feat/statusbar"));
      expect(app.shows("label:Scripts: web :3000")).toBe(false);
    } finally {
      app.dispose();
    }
  });

  test("Right-click menu keeps open on checkbox toggle, shows group headers, and enables Context item", async () => {
    const app = await open(ENTRY, { width: 1280, height: 640, platform: "linux" });
    try {
      // Context item is off by default.
      await app.waitFor("label:Host status: Local Workstation");
      expect(app.shows("label:Context 35%")).toBe(false);

      // Open status bar context menu via right-click on the toolbar.
      await app.rightClick("role:toolbar");
      await app.waitFor("text:Session");
      expect(app.texts()).toContain("Host");
      expect(app.texts()).toContain("Current workspace");
      expect(app.texts()).toContain("Session");
      expect(app.texts()).toContain("Global");
      expect(app.texts()).toContain("Scripts");
      expect(app.texts()).toContain("Sharing");

      // Toggle Context ON: menu must stay open AND Context 35% appears on the bar.
      await app.press("text:Context");
      await app.waitFor("label:Context 35%");
      // Menu did not close after toggling!
      expect(app.shows("text:Session")).toBe(true);
      expect(app.shows("text:Scripts")).toBe(true);
      await app.keyboard.press("escape");
    } finally {
      app.dispose();
    }
  });

  test("900px narrow viewport keeps running/failed scripts, sharing, and tasks unclipped without overlap", async () => {
    const app = await open(ENTRY, { width: 900, height: 640, platform: "linux" });
    try {
      await app.waitFor("label:Scripts: web :3000");
      await app.waitFor("label:Shared with 3 people");
      const scriptsBox = app.layout("label:Scripts: web :3000");
      const shareBox = app.layout("label:Shared with 3 people");
      const tasksBox = app.layout("label:No tasks running");
      expect(scriptsBox).not.toBeNull();
      expect(shareBox).not.toBeNull();
      expect(tasksBox).not.toBeNull();
      expect(scriptsBox!.clipped).toBe(false);
      expect(shareBox!.clipped).toBe(false);
      expect(tasksBox!.clipped).toBe(false);
      expect(scriptsBox!.x + scriptsBox!.width).toBeLessThanOrEqual(shareBox!.x + 1);
      expect(shareBox!.x + shareBox!.width).toBeLessThanOrEqual(tasksBox!.x + 1);
      expect(tasksBox!.x + tasksBox!.width).toBeLessThanOrEqual(900);
    } finally {
      app.dispose();
    }
  });
});
