import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 900, height: 900, platform: "linux" } as const;

describe("history view, schedules nav and help menu", () => {
  test("lists archived sessions, searches, and opens an archived entry", async () => {
    const app = await open("./history.fixture.tsx", OPEN);
    await app.waitFor("Archived refactor session");
    expect(app.texts()).toContain("Archived");
    expect(app.texts()).toContain("Active bugfix");

    await app.type("label:Search sessions", "refactor");
    await app.waitUntil(() => !app.texts().includes("Active bugfix"));
    await app.press("Archived refactor session");
    await app.waitUntil(() => app.texts().join("\n").includes("arch-1"));
    app.dispose();
  });

  test("enables History and Schedules without an active workspace and shows Help entries", async () => {
    const app = await open("./history.fixture.tsx", OPEN);
    await app.press("History");
    await app.press("Schedules");
    const log = app.texts().join("\n");
    expect(log).toContain("cmd:shell.sessions");
    expect(log).toContain("cmd:shell.schedules");

    await app.press("label:Help and support");
    await app.waitFor("What's new");
    expect(app.texts()).toContain("Report an issue");
    expect(app.texts()).toContain("Create GitHub issue");
    await app.press("What's new");
    await app.waitFor("Full changelog");
    app.dispose();
  });
});
