import { describe, expect, open, test } from "nsh/test";

describe("settings on a wide window", () => {
  test("is a route that leaves the tabs alone, and a saved settings tab is dropped", async () => {
    const app = await open("settings-route.fixture.tsx", { width: 1360, height: 860, platform: "linux" });
    await app.waitFor("done true");
    const texts = app.texts();
    expect(texts).toContain('route {"section":"usage","serverId":"s1"}');
    expect(texts).toContain('kept [["files"],true]');
    expect(texts).toContain("chosen null");
    expect(texts).toContain('closed [null,["files"]]');
    // The tab beside it takes over; a workspace that only had settings is left with none.
    expect(texts).toContain('old s1/w1 [["files"],"panel-files"]');
    expect(texts).toContain('old s1/w2 [[],null]');
    app.dispose();
  });
});
