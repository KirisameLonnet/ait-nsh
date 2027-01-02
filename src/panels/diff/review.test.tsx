import { describe, expect, open, test } from "nsh/test";

describe("Diff review comments", () => {
  test("edits existing comment, preserves draft across tab switches, and chooses recipient among multiple agents", async () => {
    const app = await open("./review.fixture.tsx", { width: 1000, height: 700, platform: "linux" });

    // Existing comment is shown with Edit and Delete controls.
    await app.waitFor("text:Original note");
    await app.press("Edit review comment");
    await app.waitFor("Review comment");
    await app.type("Review comment", " — edited");

    // Switch away to another tab and back: the in-progress edited draft survives unmount/remount.
    await app.press("Switch tab");
    await app.waitFor("text:Other tab");
    await app.press("Switch tab");
    await app.waitFor("Save review comment");
    await app.press("Save review comment");

    await app.waitFor("text:Original note — edited");
    expect(app.texts()).not.toContain("Original note");

    // Compose a new comment, switch tabs mid-draft, verify it is still there, then submit.
    await app.press("Compose line 3");
    await app.waitFor("Review comment");
    await app.type("Review comment", "Keep across tab switch");
    await app.press("Switch tab");
    await app.waitFor("text:Other tab");
    await app.press("Switch tab");
    await app.waitFor("Save review comment");
    await app.press("Save review comment");
    await app.waitFor("text:Keep across tab switch");

    // Multiple agents open: pressing Send feedback opens agent chooser; selecting Beta Agent sends to Beta.
    await app.waitFor("text:Send feedback (2)");
    await app.press("text:Send feedback (2)");
    await app.waitFor("text:Choose an agent");
    await app.press("text:Beta Agent");

    await app.waitUntil(() => app.texts().includes("opened:agent-beta"));
    expect(app.texts()).toContain("alpha:0");
    expect(app.texts()).toContain("beta:Original note — edited|Keep across tab switch");

    app.dispose();
  });
});
