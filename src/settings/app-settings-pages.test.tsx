import { describe, expect, open, test } from "nsh/test";

describe("AppSettingsPages real bindings", () => {
  test("General, Layout, Notifications, and About bind to store state honestly", async () => {
    const app = await open("app-prefs.fixture.tsx", {
      width: 900,
      height: 820,
      platform: "linux",
    });

    // General: Default send description updates dynamically
    await app.waitFor("When the agent is running, Enter queues. Command/Ctrl+Enter submits.");
    await app.press("Interrupt");
    await app.waitFor("When the agent is running, Enter interrupts. Command/Ctrl+Enter queues.");

    // Language only lists working languages (no unimplemented zh-CN / ja)
    await app.press("label:Language");
    await app.waitFor("English");
    expect(app.texts()).not.toContain("简体中文");
    expect(app.texts()).not.toContain("日本語");
    await app.keyboard.press("escape");

    // General: Service URLs, Browser section (search engine + Custom URL validation + cursor + incognito), and confirmed Clear browser data
    await app.waitFor("Service URLs");
    await app.press("System");
    await app.waitUntil(() => app.texts().join(" ").includes('"serviceUrlMode":"system"'));

    await app.waitFor("Browser");
    await app.press("label:Default search engine");
    await app.waitFor("Custom");
    await app.press("Custom");
    await app.waitFor("Use %s where the search terms go");
    await app.type("label:Search URL", "https://example.com/no-placeholder");
    await app.press("Save");
    await app.waitFor("Enter an http or https URL that contains %s");
    await app.clear("label:Search URL");
    await app.type("label:Search URL", "https://duckduckgo.com/?q=%s");
    await app.press("Save");
    await app.waitUntil(() =>
      app.texts().join(" ").includes('"browserCustomSearchUrl":"https://duckduckgo.com/?q=%s"'),
    );

    await app.press("label:Show agent cursor");
    await app.waitUntil(() => app.texts().join(" ").includes('"browserShowAgentCursor":false'));

    await app.press("label:Private browser sessions");
    await app.waitUntil(() => app.texts().join(" ").includes('"browserIncognito":true'));

    app.onDialog(() => "Clear browser data");
    await app.press("label:Clear browser data");
    await app.waitUntil(() => app.texts().join(" ").includes("cannot be cleared"));
    expect(app.texts().join(" ")).not.toContain("Embedded browser cache cleared.");

    // Layout: Open location aligns with upstream 6 sources and removes non-working items
    await app.press("Tab Layout");
    await app.waitFor("Open location");
    await app.waitFor("Selecting a file in Explorer");
    await app.waitFor("Opening a file from Changes");
    await app.waitFor("Opening a subagent");
    await app.waitFor("Opening a pull request from Changes");
    expect(app.texts()).not.toContain("Focus mode");
    expect(app.texts()).not.toContain("New agent sessions");
    expect(app.texts()).not.toContain("Terminal tabs");
    expect(app.texts()).not.toContain("Embedded browser tabs");
    await app.waitUntil(() => app.texts().join(" ").includes('"explorerFilesDest":"main"'));
    await app.press("label:Selecting a file in Explorer");
    await app.waitFor("On the side");
    await app.press("On the side");
    await app.waitUntil(() => app.texts().join(" ").includes('"explorerFilesDest":"side"'));
    await app.press("label:Opening a pull request from Changes");
    await app.waitFor("Explorer sidebar");
    await app.press("Main panel");
    await app.waitUntil(() => app.texts().join(" ").includes('"pullRequestsDest":"main"'));

    // Notifications: Show notifications master switch, Refresh button, permission row & event toggles
    await app.press("Tab Notifications");
    await app.waitFor("Show notifications");
    await app.waitFor("label:Refresh notification permission");
    await app.waitFor("Notification permission");
    await app.waitFor("Test notification");
    await app.press("label:Scheduled runs");
    await app.waitUntil(() => app.texts().join(" ").includes('"scheduleDone":true'));
    await app.press("label:Show notifications");
    await app.waitUntil(() => app.texts().join(" ").includes('"notificationsEnabled":false'));
    await app.waitFor("Turn notifications on before testing");
    await app.press("label:Show notifications");
    await app.waitUntil(() => app.texts().join(" ").includes('"notificationsEnabled":true'));

    // About: truthful version, hides Check button when no update source is configured, shows Connected hosts and Community links
    await app.press("Tab About");
    await app.waitFor("App version");
    await app.waitFor("Connected hosts");
    expect(app.texts()).not.toContain("Check");
    expect(app.texts()).not.toContain("Check Updates");
    await app.waitFor("label:Star");
    await app.waitFor("label:Email");
    await app.waitFor("label:Homepage");
    await app.press("label:Star");
    await app.press("label:Email");
    await app.press("label:Homepage");
    expect(app.openedUrls()).toEqual([
      "https://github.com/ait-app/ait",
      "mailto:dong@necoex.com",
      "https://ait-app.com",
    ]);

    app.dispose();
  });

  test("Appearance omits Surface debug text and aligns the palette grid flush with other rows", async () => {
    const app = await open("app-prefs.fixture.tsx", {
      width: 900,
      height: 1400,
      platform: "macos",
    });
    try {
      await app.press("Tab Appearance");
      await app.waitFor("Import JSON");
      await app.waitFor("id:appearance-palette-grid");

      // Debug tier string must not appear on the Appearance page.
      expect(app.texts().join(" ")).not.toContain("Surface:");

      // Palettes header must have normal breathing room above the first row of swatches.
      const importBtn = app.layout("Import JSON")!;
      const grid = app.layout("id:appearance-palette-grid")!;
      expect(importBtn).not.toBeNull();
      expect(grid).not.toBeNull();
      expect(grid.y - (importBtn.y + importBtn.height)).toBeGreaterThanOrEqual(8);

      // Right edge of the palette grid aligns flush with the Import JSON button.
      expect(Math.abs(grid.x + grid.width - (importBtn.x + importBtn.width))).toBeLessThanOrEqual(2);

      // Work details group: 4-way selector, live preview, Always expand reasoning (forced on in Verbose), Chat outline.
      await app.waitFor("Work details");
      await app.waitFor("id:work-details-preview");
      await app.waitFor("Edited 2 files · Running npm test");
      await app.waitFor("Always expand reasoning");
      await app.waitFor("Chat outline");

      await app.press("id:work-details-card >> Compact");
      await app.waitFor("Edited 2 files, ran 1 command");
      expect(app.texts().join("\n")).not.toContain("Checking auth flow before updating tests…");

      await app.press("id:work-details-card >> Detailed");
      await app.waitFor("Edited auth.ts");

      await app.press("id:work-details-card >> Verbose");
      await app.waitFor("Always on in Verbose mode");
      expect(app.enabled("label:Always expand reasoning")).toBe(false);

      await app.press("id:work-details-card >> Standard");
      await app.waitFor("Edited 2 files · Running npm test");
      expect(app.enabled("label:Always expand reasoning")).toBe(true);
    } finally {
      app.dispose();
    }
  });

  test("Permissions shows Refresh and macOS Open Settings only on macOS", async () => {
    const mac = await open("app-prefs.fixture.tsx", {
      width: 900,
      height: 820,
      platform: "macos",
    });
    try {
      await mac.press("Tab Permissions");
      await mac.waitFor("label:Refresh desktop permissions");
      await mac.waitFor("Microphone");
      await mac.waitFor("Notifications");
      await mac.waitFor("label:Open Microphone settings");
      await mac.press("label:Open Microphone settings");
      expect(mac.openedUrls()).toContain(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
      );
      await mac.press("Grant Mic");
      await mac.press("label:Refresh desktop permissions");
      await mac.waitFor("Granted");
    } finally {
      mac.dispose();
    }

    const linux = await open("app-prefs.fixture.tsx", {
      width: 900,
      height: 820,
      platform: "linux",
    });
    try {
      await linux.press("Tab Permissions");
      await linux.waitFor("label:Refresh desktop permissions");
      await linux.waitFor("Microphone");
      await linux.waitFor("Denied");
      expect(linux.shows("label:Open Microphone settings")).toBe(false);
      expect(linux.texts()).not.toContain("Open Settings");
    } finally {
      linux.dispose();
    }
  });

  test("Diagnostics keeps Microphone test, opens App diagnostic dialog, and offers Test audio", async () => {
    const app = await open("app-prefs.fixture.tsx", {
      width: 900,
      height: 820,
      platform: "linux",
    });
    try {
      await app.press("Tab Diagnostics");
      await app.waitFor("App diagnostic");
      await app.waitFor("Test audio");
      await app.waitFor("Play test");
      await app.waitFor("Microphone test");

      await app.press("label:Run app diagnostic");
      await app.waitUntil(() => app.texts().some((t) => t.includes("Ait app diagnostics")));
      await app.waitFor("label:Copy diagnostic");
      await app.waitFor("label:Refresh diagnostic");
      await app.press("label:Copy diagnostic");
      await app.waitFor("Copied diagnostic");
      await app.press("Close");
    } finally {
      app.dispose();
    }
  });
});
