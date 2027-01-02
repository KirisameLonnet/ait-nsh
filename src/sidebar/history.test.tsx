import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 1000, height: 900, platform: "linux" } as const;

describe("history view, schedules nav and help menu", () => {
  test("lists archived sessions, groups by date, shows wide columns and badges, searches, and opens an entry", async () => {
    const app = await open("./history.fixture.tsx", OPEN);
    await app.waitFor("Archived refactor session");
    const texts = app.texts();
    expect(texts).toContain("Today");
    expect(texts).toContain("This week");
    expect(texts).toContain("Session");
    expect(texts).toContain("Branch");
    expect(texts).toContain("fix/history-rows");
    expect(texts).toContain("2 pending");
    expect(texts).toContain("Archived");
    expect(texts).toContain("Active bugfix");
    // No header Refresh button when entries exist.
    expect(texts).not.toContain("Refresh");

    await app.type("label:Search sessions", "refactor");
    await app.waitUntil(() => !app.texts().includes("Active bugfix"));
    await app.press("label:Archived refactor session, archived");
    await app.waitUntil(() => app.texts().join("\n").includes("arch-1"));
    app.dispose();
  });

  test("archives an idle session directly and confirms before archiving a running session", async () => {
    const app = await open("./history.fixture.tsx", OPEN);
    await app.waitFor("Active bugfix");

    await app.rightClick("label:Active bugfix");
    await app.waitFor("text:Archive");
    await app.press("text:Archive");
    await app.waitUntil(() => app.texts().join("\n").includes("archive:"));
    expect(app.texts().join("\n")).toContain("/live-1");

    await app.rightClick("label:Running migration");
    await app.waitFor("text:Archive");
    await app.press("text:Archive");
    await app.waitFor("This agent is still running. Archiving it will stop the agent.");
    await app.press("text:Archive");
    await app.waitUntil(() => app.texts().join("\n").includes("/run-1"));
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
    await app.waitFor("Keyboard shortcuts");
    expect(app.texts()).toContain("Report an issue");
    expect(app.texts()).toContain("Create GitHub issue");
    expect(app.texts()).not.toContain("What's new");
    app.dispose();
  });
});
