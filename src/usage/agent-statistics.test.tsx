import { describe, expect, open, test } from "nsh/test";

describe("AgentStatistics", () => {
  test("shows reported metrics and omits null fields", async () => {
    const app = await open("agent-statistics.fixture.tsx", { width: 640, height: 600, platform: "linux" });
    await app.waitFor("Current session");
    await app.waitFor("≈ 50.0 tok/s");
    expect(app.texts().join("\n")).toContain("Cache read");
    expect(app.texts().join("\n")).toContain("25.0%");
    expect(app.texts().join("\n")).toContain("$0.0123");
    // Null fields are omitted.
    expect(app.texts()).not.toContain("First text (host)");
    expect(app.texts()).not.toContain("Subagents (separate)");
    expect(app.texts()).not.toContain("Of which 1h writes");
    app.dispose();
  });

  test("shows unavailable messages for zero calls and read errors", async () => {
    const app = await open("agent-statistics.fixture.tsx", { width: 640, height: 600, platform: "linux" });
    await app.waitFor("Current session");
    await app.press("Empty");
    await app.waitFor("Token counts unavailable");
    await app.press("Error");
    await app.waitFor("Statistics unavailable");
    await app.waitFor("Retry");
    app.dispose();
  });
});
