import { describe, expect, open, test } from "nsh/test";

describe("AppSettingsPages real bindings", () => {
  test("General, Layout, Notifications, and About bind to store state honestly", async () => {
    const app = await open("app-prefs.fixture.tsx", {
      width: 900,
      height: 820,
      platform: "linux",
    });

    // General: Service URLs, Private browser sessions, honest Clear Data message
    await app.waitFor("Service URLs");
    await app.press("System");
    await app.waitUntil(() => app.texts().join(" ").includes('"serviceUrlMode":"system"'));

    await app.press("role:switch");
    await app.waitUntil(() => app.texts().join(" ").includes('"browserIncognito":true'));

    await app.press("Clear Data");
    await app.waitUntil(() => app.texts().join(" ").includes("cannot be cleared"));
    expect(app.texts().join(" ")).not.toContain("Embedded browser cache cleared.");

    // Layout: destinations persist in store.settings().panelDestinations
    await app.press("Tab Layout");
    await app.waitFor("Files opened from chat or tree");
    await app.waitUntil(() => app.texts().join(" ").includes('"fileDest":"main"'));
    // Second "Side" segmented item belongs to "Files opened from chat or tree" (after "New agent sessions").
    await app.press("Side >> nth=1");
    await app.waitUntil(() => app.texts().join(" ").includes('"fileDest":"side"'));

    // Notifications: permission row & switches present and persist in store
    await app.press("Tab Notifications");
    await app.waitFor("Notification permission");
    await app.waitFor("Test notification");
    // Fourth switch belongs to "Scheduled runs".
    await app.press("role:switch >> nth=3");
    await app.waitUntil(() => app.texts().join(" ").includes('"scheduleDone":true'));

    // About: renders client version & host alignment section
    await app.press("Tab About");
    await app.waitFor("Ait NSH Client");
    await app.waitFor("Host Daemon Alignment");

    app.dispose();
  });

  test("Appearance omits Surface debug text and aligns the palette grid flush with other rows", async () => {
    const app = await open("app-prefs.fixture.tsx", {
      width: 900,
      height: 820,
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
    } finally {
      app.dispose();
    }
  });
});
