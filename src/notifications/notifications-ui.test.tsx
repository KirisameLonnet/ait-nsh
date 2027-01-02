// UI acceptance tests for NotificationToaster and NotificationCenterPanel:
// virtual-clock countdown auto-dismiss, hover pause, sticky error/approval, click-to-jump,
// unread counter, source filtering, single-item dismiss, mark-all-read, clear, and empty state.

import { describe, expect, open, test } from "nsh/test";

const ENTRY = "notifications-ui.fixture.tsx";

describe("notification cards and Notification Center UI", () => {
  test("info auto-dismisses after 5s and warning after 8s on virtual clock", async () => {
    const app = await open(ENTRY, { clock: {}, width: 960, height: 640, platform: "linux" });
    try {
      await app.waitFor("id:notification-center-empty");

      // Info toast stays for 5s with a progress bar, then disappears.
      await app.press("id:btn-info");
      await app.waitFor("id:notification-toast-info-1");
      expect(app.shows("id:notification-toast-info-1-progress")).toBe(true);
      await app.clock!.runFor(3_000); // virtual time
      expect(app.shows("id:notification-toast-info-1")).toBe(true);
      await app.clock!.runFor(3_000); // virtual time
      await app.waitFor("id:notification-toast-info-1", { state: "gone" });
      // Remains in Notification Center even after toast disappears.
      expect(app.shows("id:notification-item-info-1")).toBe(true);

      // Warning toast stays past 5s, disappears after 8s.
      await app.press("id:btn-warning");
      await app.waitFor("id:notification-toast-warn-1");
      await app.clock!.runFor(6_000); // virtual time
      expect(app.shows("id:notification-toast-warn-1")).toBe(true);
      await app.clock!.runFor(3_000); // virtual time
      await app.waitFor("id:notification-toast-warn-1", { state: "gone" });
    } finally {
      app.dispose();
    }
  });

  test("hovering a timed notification card pauses its countdown until pointer leaves", async () => {
    const app = await open(ENTRY, { clock: {}, width: 960, height: 640, platform: "linux" });
    try {
      await app.waitFor("id:btn-info");
      await app.press("id:btn-info");
      await app.waitFor("id:notification-toast-info-1");

      // Hover over the toast card: countdown pauses past the 5s duration.
      await app.hover("id:notification-toast-info-1");
      await app.clock!.runFor(8_000); // virtual time
      expect(app.shows("id:notification-toast-info-1")).toBe(true);

      // Move pointer away: countdown resumes and dismisses the card.
      await app.hover("id:unread-count");
      await app.clock!.runFor(6_000); // virtual time
      await app.waitFor("id:notification-toast-info-1", { state: "gone" });
    } finally {
      app.dispose();
    }
  });

  test("error and approval cards never auto-dismiss until handled or dismissed", async () => {
    const app = await open(ENTRY, { clock: {}, width: 960, height: 640, platform: "linux" });
    try {
      await app.waitFor("id:btn-error");
      await app.press("id:btn-error");
      await app.press("id:btn-approval");
      await app.waitFor("id:notification-toast-err-1");
      await app.waitFor("id:notification-toast-appr-1");

      // Advance well beyond normal durations: sticky cards stay visible.
      await app.clock!.runFor(30_000); // virtual time
      expect(app.shows("id:notification-toast-err-1")).toBe(true);
      expect(app.shows("id:notification-toast-appr-1")).toBe(true);

      // Programmatic dismiss (e.g. issue resolved) clears the sticky error card.
      await app.press("id:btn-dismiss-error");
      await app.waitFor("id:notification-toast-err-1", { state: "gone" });
      expect(app.shows("id:notification-toast-appr-1")).toBe(true);
    } finally {
      app.dispose();
    }
  });

  test("click-to-jump navigates to target, updates unread count, filters by source, and clears", async () => {
    const app = await open(ENTRY, { clock: {}, width: 960, height: 640, platform: "linux" });
    try {
      await app.waitFor("id:notification-center-empty");
      expect(app.texts("id:unread-count")).toContain("unread:0");

      await app.press("id:btn-info");
      await app.press("id:btn-error");
      await app.press("id:btn-earlier");
      await app.waitFor("id:notification-item-info-1");
      await app.waitFor("id:notification-item-err-1");
      await app.waitFor("id:notification-item-old-1");

      // Today / Earlier grouping headers and unread count = 3.
      expect(app.texts()).toContain("Today");
      expect(app.texts()).toContain("Earlier");
      expect(app.texts("id:unread-count")).toContain("unread:3");

      // Clicking a notification row navigates and marks it read (unread drops to 2).
      await app.press("id:notification-item-err-1 >> role:button >> nth=0");
      await app.waitUntil(() => app.texts("id:nav-log").join("\n").includes("target:changes_tree:right"));
      expect(app.texts("id:unread-count")).toContain("unread:2");
      expect(app.shows("id:notification-unread-dot-err-1")).toBe(false);
      // Sticky toast card was dismissed when opened.
      await app.waitFor("id:notification-toast-err-1", { state: "gone" });

      // Filter by Schedules shows only the schedule item.
      await app.press("label:Filter by Schedules");
      expect(app.shows("id:notification-item-old-1")).toBe(true);
      expect(app.shows("id:notification-item-info-1")).toBe(false);

      // Back to All -> let the timed info toast expire so the panel header is uncovered, then Mark all read.
      await app.clock!.runFor(6_000); // virtual time
      await app.waitFor("id:notification-toast-info-1", { state: "gone" });
      await app.press("label:Filter by All");
      await app.press("id:notification-mark-all-read");
      expect(app.texts("id:unread-count")).toContain("unread:0");

      // Remove a single notification.
      await app.press("id:notification-remove-info-1");
      expect(app.shows("id:notification-item-info-1")).toBe(false);

      // Clear all returns to single-line empty state.
      await app.press("id:notification-clear-all");
      await app.waitFor("id:notification-center-empty");
    } finally {
      app.dispose();
    }
  });
});
