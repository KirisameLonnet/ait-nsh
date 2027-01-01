import { describe, expect, open, test } from "nsh/test";

describe("a remote Host's localhost", () => {
  test("is opened through the tunnel or not at all", async () => {
    const app = await open("./tunnel.fixture.tsx", { width: 900, height: 700, platform: "linux" });
    await app.waitUntil(() => app.texts().join("\n").includes("Remote localhost tunnel failed: the host refused"));
    // Nothing is loaded meanwhile: there is no web view to reach this device's own port.
    expect(app.layoutTree().length).toBeGreaterThan(0);
    expect(JSON.stringify(app.layoutTree())).not.toContain("webView");

    await app.press("Retry Tunnel");
    await app.waitUntil(() => JSON.stringify(app.layoutTree()).includes("webView"));
  });
});
