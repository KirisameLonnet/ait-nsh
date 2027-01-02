import { describe, expect, open, test } from "nsh/test";

describe("Read-only commit and turn diff panels", () => {
  test("CommitDiffPanel shows only split/unified toggle and disables review comments; TurnFileDiffPanel hides toolbar completely", async () => {
    const app = await open("./readonly-diff.fixture.tsx", { width: 1000, height: 700, platform: "linux" });

    // CommitDiffPanel: shows diff content and split/unified toggle, hides file tree, reload, view options, and review comments.
    await app.waitFor("text:export const version = 2;");
    await app.waitFor("Switch to unified diff");
    expect(app.shows("Hide changed files")).toBe(false);
    expect(app.shows("Reload diff")).toBe(false);
    expect(app.shows("View options")).toBe(false);
    expect(app.texts()).not.toContain("Should not appear on read-only diff");
    expect(app.texts().some((t) => t.startsWith("Send feedback"))).toBe(false);

    // Toggle layout works on CommitDiffPanel.
    await app.press("Switch to unified diff");
    await app.waitFor("Switch to side-by-side diff");

    // TurnFileDiffPanel: no toolbar at all and no review comments.
    await app.press("Show turn");
    await app.waitFor("text:export const version = 2;");
    expect(app.shows("Switch to side-by-side diff")).toBe(false);
    expect(app.shows("Switch to unified diff")).toBe(false);
    expect(app.shows("Hide changed files")).toBe(false);
    expect(app.shows("Reload diff")).toBe(false);
    expect(app.shows("View options")).toBe(false);
    expect(app.texts().some((t) => t.startsWith("Send feedback"))).toBe(false);

    app.dispose();
  });
});
