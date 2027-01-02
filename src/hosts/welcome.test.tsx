import { describe, expect, open, test } from "nsh/test";

const desktop = () => open("./welcome.fixture.tsx", { width: 900, height: 800, platform: "linux" });

describe("the welcome screen", () => {
  test("offers the three ways in, each opening its own form", async () => {
    const app = await desktop();
    await app.waitFor("Welcome to Ait");
    await app.waitFor("Connect your computer to get started");
    const shown = () => app.texts().join("\n");
    expect(shown()).toContain("Direct connection");
    expect(shown()).toContain("Online Service");
    expect(shown()).toContain("Remote SSH");
    expect(shown()).toContain("v0.1.0");
    // The daemon's card belongs to the settings.
    expect(shown()).not.toContain("Manage built-in daemon");

    await app.press("Remote SSH");
    await app.waitFor("Connect via SSH");
    await app.press("Close");
    await app.waitUntil(() => !shown().includes("Connect via SSH"));
    await app.press("Direct connection");
    await app.waitFor("Probe & Connect");
  });

  test("opens the settings and comes back", async () => {
    const app = await desktop();
    await app.waitFor("Welcome to Ait");
    await app.press("Settings");
    await app.waitUntil(() => !app.texts().includes("Welcome to Ait"));
    await app.press("label:Close Settings");
    await app.waitFor("Welcome to Ait");
  });

  test("keeps to direct and online on a phone, with a link to the project", async () => {
    const app = await open("./welcome.fixture.tsx", { width: 390, height: 844, platform: "ios" });
    await app.waitFor("Welcome to Ait");
    await app.waitFor("Ait on GitHub");
    expect(app.texts().join("\n")).toContain("Online Service");
    expect(app.texts().join("\n")).not.toContain("Remote SSH");
  });
});
