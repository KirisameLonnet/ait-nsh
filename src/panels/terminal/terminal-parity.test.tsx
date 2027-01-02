import { describe, expect, open, test } from "nsh/test";

describe("Terminal panel parity", () => {
  test("shows real terminal title in tab registration, removes inner toolbar/floating actions, and puts Find/Links/Paste/Rename in terminal context menu", async () => {
    const app = await open("./terminal-parity.fixture.tsx", {
      width: 900,
      height: 700,
      platform: "linux",
    });

    try {
      // Tab title reflects the real terminal title, not hardcoded "Terminal".
      await app.waitFor("text:tab:Build shell");

      // No duplicate inner terminal tab strip or top floating action button.
      expect(app.shows("label:Show Build shell")).toBe(false);
      expect(app.shows("label:New terminal")).toBe(false);
      expect(app.shows("label:Terminal actions")).toBe(false);

      // Right-clicking the terminal screen opens the context menu with Find, Paste, Links, Rename, Clear.
      await app.waitFor("label:Terminal");
      await app.rightClick("label:Terminal");
      await app.waitFor("text:Find");
      await app.waitFor("text:Paste");
      await app.waitFor("text:Links");
      await app.waitFor("text:Rename terminal");
      await app.waitFor("text:Clear");

      // Open Find bar, type a query, see match status, and close.
      await app.press("text:Find");
      await app.waitFor("label:Find in terminal");
      await app.type("label:Find in terminal", "nonexistent-needle");
      await app.waitFor("text:No matches");
      await app.press("label:Close find");
      await app.waitUntil(() => !app.shows("label:Find in terminal"));

      // Rename terminal via context menu updates the tab title reactively.
      await app.rightClick("label:Terminal");
      await app.waitFor("text:Rename terminal");
      await app.press("text:Rename terminal");
      await app.waitFor("label:Terminal name");
      await app.clear("label:Terminal name");
      await app.type("label:Terminal name", "Dev server");
      await app.press("text:Rename");
      await app.waitFor("text:tab:Dev server");
    } finally {
      app.dispose();
    }
  });
});
