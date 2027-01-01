import { describe, expect, open, test } from "nsh/test";

describe("EditorSettingsSection", () => {
  test("shows native editor font size and no Vim toggle or mention", async () => {
    const app = await open("editor-settings.fixture.tsx", {
      width: 800,
      height: 600,
      platform: "linux",
    });
    await app.waitFor("Code font size");
    await app.waitFor("text:size:13");
    // No Vim switch, toggle, or text mention may exist in the UI.
    expect(app.shows("role:switch")).toBe(false);
    expect(app.texts().join(" ").toLowerCase()).not.toContain("vim");
    app.dispose();
  });
});
