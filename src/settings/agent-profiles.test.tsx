import { describe, expect, open, test } from "nsh/test";

describe("AgentProfilesSection", () => {
  test("creates a new profile", async () => {
    const app = await open("agent-profiles.fixture.tsx", { width: 900, height: 700, platform: "linux" });
    await app.waitFor("UI Work");
    await app.press("label:Add agent profile");
    await app.waitFor("label:Profile name");
    await app.type("label:Profile name", "Backend");
    await app.press("Save");
    await app.waitFor("Backend");
    expect(app.texts().join("\n")).toContain('"name":"Backend"');
    app.dispose();
  });

  test("edits a profile by clicking its row while preserving unknown passthrough fields", async () => {
    const app = await open("agent-profiles.fixture.tsx", { width: 900, height: 700, platform: "linux" });
    await app.waitFor("UI Work");
    await app.press("label:Edit UI Work");
    await app.waitFor("label:Profile name");
    await app.clear("label:Profile name");
    await app.type("label:Profile name", "Frontend");
    await app.press("Save");
    await app.waitFor("Frontend");
    const text = app.texts().join("\n");
    expect(text).toContain('"futureMeta":"preserve-me"');
    expect(text).toContain('"id":"p1"');
    app.dispose();
  });

  test("duplicates and deletes a profile from the row menu with confirmation", async () => {
    const app = await open("agent-profiles.fixture.tsx", { width: 900, height: 700, platform: "linux" });
    await app.waitFor("UI Work");
    await app.press("label:Actions for UI Work");
    await app.waitFor("label:Duplicate UI Work");
    await app.press("label:Duplicate UI Work");
    await app.waitFor("Duplicate agent profile");
    await app.press("Save");
    await app.waitFor("UI Work copy");

    app.onDialog((dialog) => (dialog.title === "Remove profile?" ? "Remove" : null));
    await app.press("label:Actions for UI Work copy");
    await app.waitFor("label:Remove UI Work copy");
    await app.press("label:Remove UI Work copy");
    await app.waitUntil(() => !app.texts().includes("UI Work copy"));
    expect(app.dialogs().at(-1)?.title).toBe("Remove profile?");
    app.dispose();
  });

  test("shows failure message and Check status when creating the first profile fails", async () => {
    const app = await open("agent-profiles.fixture.tsx", { width: 900, height: 700, platform: "linux" });
    await app.waitFor("UI Work");
    await app.press("Empty and fail saves");
    await app.press("label:Actions for UI Work");
    await app.waitFor("label:Remove UI Work");
    // Trigger refetch so empty state renders with zero profiles.
    app.onDialog(() => "Remove");
    await app.press("label:Remove UI Work");
    await app.waitFor("Check status");
    await app.press("Check status");
    await app.waitFor("No profiles yet. Save a provider and model to start agents quickly.");
    await app.press("label:Add agent profile");
    await app.waitFor("label:Profile name");
    await app.type("label:Profile name", "First");
    await app.press("Save");
    await app.waitUntil(() => app.texts().some((text) => text.includes("Unable to save profile.")));
    await app.press("Cancel");
    await app.waitFor("Check status");
    expect(app.texts().some((text) => text.includes("Unable to save profile."))).toBe(true);
    app.dispose();
  });
});
