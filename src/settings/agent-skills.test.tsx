import { describe, expect, open, test } from "nsh/test";

describe("AgentSkillsSection", () => {
  test("updates drifted skills after confirmation and allows uninstall from the row menu", async () => {
    const app = await open("agent-skills.fixture.tsx", { width: 800, height: 600, platform: "linux" });
    await app.waitFor("Update available");
    app.onDialog((dialog) => {
      if (dialog.title === "Update Ait skills?") return "Update";
      if (dialog.title === "Uninstall Ait skills?") return "Uninstall";
      return null;
    });
    await app.press("Update");
    await app.waitFor("text:last:reconcile");
    await app.waitFor("Installed");
    await app.press("label:Orchestration skills actions");
    await app.waitFor("Uninstall");
    await app.press("Uninstall");
    await app.waitFor("text:last:uninstall");
    await app.waitFor("Install");
    app.dispose();
  });

  test("shows Check status on failed write and distinguishes offline vs unsupported", async () => {
    const app = await open("agent-skills.fixture.tsx", { width: 800, height: 600, platform: "linux" });
    await app.waitFor("Update");
    await app.press("Fail writes");
    app.onDialog((dialog) => (dialog.title === "Update Ait skills?" ? "Update" : null));
    await app.press("Update");
    await app.waitFor("Check status");
    expect(app.texts().join("\n")).toContain("Unable to update orchestration skills.");
    await app.press("Check status");
    await app.waitFor("text:last:getStatus");
    await app.press("Unsupported");
    await app.waitFor("Update this host to manage orchestration skills");
    await app.press("Offline");
    await app.waitFor("Connect to this host to manage orchestration skills");
    app.dispose();
  });
});
