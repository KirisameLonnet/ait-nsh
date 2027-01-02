import { describe, expect, open, test } from "nsh/test";

describe("archived callout, draft import pill, and NewTabView", () => {
  test("archived agent replaces composer with ArchivedAgentCallout and calls reloadAgent on Unarchive", async () => {
    const app = await open("./start-stream.fixture.tsx", { width: 900, height: 700, platform: "linux" });
    await app.waitFor("This agent is archived");
    await app.waitFor("Unarchive");
    expect(app.texts()).not.toContain("COMPOSER_SENTINEL");

    await app.press("Unarchive");
    await app.waitUntil(() => app.texts().join("\n").includes("reloadAgent:agent-archived"));
    app.dispose();
  });

  test("DraftStreamView removes empty placeholder copy and offers Import session pill", async () => {
    const app = await open("./start-stream.fixture.tsx", { width: 900, height: 700, platform: "linux" });
    await app.press("tab-draft");
    await app.waitFor("DRAFT_COMPOSER");
    await app.waitFor("Import session");
    expect(app.texts()).not.toContain("New Agent");
    expect(app.texts()).not.toContain("Start chatting with this agent...");

    await app.press("Import session");
    await app.waitFor("text:import:wks-foundation");
    app.dispose();
  });

  test("NewTabView shows centered grouped list with Terminal profiles and without Schedules/Recent Sessions", async () => {
    const app = await open("./start-stream.fixture.tsx", { width: 900, height: 700, platform: "linux" });
    await app.press("tab-new-tab");
    await app.waitFor("Agent");
    await app.waitFor("Terminal");
    await app.waitFor("Browser");
    await app.waitFor("Changes");
    await app.waitFor("Files");
    await app.waitFor("Terminal profiles");
    await app.waitFor("Default Shell");
    expect(app.shows("label:Edit terminal profiles")).toBe(true);
    expect(app.texts()).not.toContain("Schedules");
    expect(app.texts()).not.toContain("Recent Sessions");
    app.dispose();
  });
});
