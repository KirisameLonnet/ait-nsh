import { describe, expect, open, test } from "nsh/test";

describe("Terminal panel parity", () => {
  test("shows real terminal title in tab registration, removes duplicate toolbar while keeping actions menu, and opens find bar", async () => {
    const app = await open("./terminal-parity.fixture.tsx", {
      width: 900,
      height: 700,
      platform: "linux",
    });

    // Tab title reflects the real terminal title, not hardcoded "Terminal".
    await app.waitFor("text:tab:Build shell");

    // Duplicate inner terminal toolbar is gone on a single-terminal tab.
    expect(app.shows("label:Show Build shell")).toBe(false);
    expect(app.shows("label:New terminal")).toBe(false);

    // Actions menu preserves Find, Paste, Links, Rename terminal, Clear.
    await app.waitFor("label:Terminal actions");
    await app.press("label:Terminal actions");
    await app.waitFor("text:Find");
    await app.waitFor("text:Links");
    await app.waitFor("text:Rename terminal");

    // Open Find bar, type a query, see match status, and close.
    await app.press("text:Find");
    await app.waitFor("label:Find in terminal");
    await app.type("label:Find in terminal", "nonexistent-needle");
    await app.waitFor("text:No matches");
    await app.press("label:Close find");
    await app.waitUntil(() => !app.shows("label:Find in terminal"));

    // Rename terminal updates the tab title reactively.
    await app.press("label:Terminal actions");
    await app.waitFor("text:Rename terminal");
    await app.press("text:Rename terminal");
    await app.waitFor("label:Terminal name");
    await app.clear("label:Terminal name");
    await app.type("label:Terminal name", "Dev server");
    await app.press("text:Rename");
    await app.waitFor("text:tab:Dev server");

    app.dispose();
  });
});
