import { describe, expect, open, test } from "nsh/test";

describe("Add Host modal and SignedInScreen", () => {
  test("Direct connection uses Server token (Required) and Online Service has no duplicate Close button", async () => {
    const app = await open("./start-host.fixture.tsx", { width: 960, height: 800, platform: "linux" });
    await app.waitFor("Welcome to Ait");
    await app.press("Direct connection");
    await app.waitFor("Server token");
    const directTexts = app.texts();
    expect(directTexts).not.toContain("Password");
    expect(directTexts).not.toContain("Display Name");

    // Submitting without token shows Server token error.
    await app.press("Probe & Connect");
    await app.waitFor("Server token is required.");

    // Close and open Online Service directly: verify no duplicate footer Close button (only Cancel remains).
    await app.press("Close");
    await app.waitUntil(() => !app.texts().includes("Server token is required."));
    await app.press("Online Service");
    await app.waitFor("Sign in / Register");
    expect(app.texts()).toContain("Cancel");
    expect(app.texts()).not.toContain("Close");
    app.dispose();
  });

  test("Signed-in user without an online host sees SignedInScreen waiting page", async () => {
    const app = await open("./start-host.fixture.tsx", { width: 960, height: 800, platform: "linux" });
    await app.waitFor("Welcome to Ait");
    await app.press("trigger-sign-in");
    await app.waitFor("You're signed in");
    await app.waitFor("Signed in as alice@example.com");
    await app.waitFor("Your hosts");
    await app.waitFor("Mac Studio");
    await app.waitFor("Waiting for a host on your account to come online…");

    // User can still choose another connection method.
    await app.press("Connect another way");
    await app.waitFor("Welcome to Ait");

    // Signing out and back in resets the "connect another way" override back to SignedInScreen.
    await app.press("trigger-sign-out");
    await app.waitFor("Welcome to Ait");
    await app.press("trigger-sign-in");
    await app.waitFor("You're signed in");
    app.dispose();
  });
});
