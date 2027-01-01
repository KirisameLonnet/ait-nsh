import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 800, height: 900, platform: "linux" } as const;

describe("approval cards", () => {
  test("shows the core's phase and never unlocks after a failure", async () => {
    const app = await open("approvals.fixture.tsx", OPEN);
    // A failure the core never saw leaves its phase, and so the buttons, as they are.
    await app.press("text:Allow");
    await app.waitFor("Local failure");
    expect(app.enabled("text:Allow")).toBe(true);

    await app.press("text:next uncertain");
    await app.press("text:Allow");
    await app.waitFor("text:Check status");
    expect(app.enabled("text:Allow")).toBe(false);
    expect(app.enabled("text:Deny")).toBe(false);
    expect(app.texts()).not.toContain("Retry");
    expect(app.texts()).not.toContain("The call failed");

    // A check that fails changes nothing.
    await app.press("text:Check status");
    await app.waitFor("calls respond,respond,check");
    expect(app.enabled("text:Allow")).toBe(false);
    await app.press("text:View session");
    await app.waitFor("calls respond,respond,check,view");

    await app.press("text:phase submitting");
    await app.waitFor("Sending...");
    expect(app.enabled("text:Allow")).toBe(false);
    expect(app.texts()).not.toContain("Check status");

    // Only the core's refusal makes it answerable again, with the reason.
    await app.press("text:phase open");
    await app.press("text:next rejected");
    await app.press("text:Allow");
    await app.waitFor("The host refused");
    expect(app.enabled("text:Allow")).toBe(true);
    app.dispose();
  });

  test("locks a plan the same way", async () => {
    const app = await open("approvals.fixture.tsx", OPEN);
    await app.press("text:plan");
    await app.waitFor("text:Check status");
    expect(app.enabled("text:Allow")).toBe(false);
    expect(app.texts()).not.toContain("Retry");
    app.dispose();
  });

  test("shows the core's questionnaire and locks it while the outcome is unknown", async () => {
    const app = await open("approvals.fixture.tsx", OPEN);
    await app.press("text:question");
    await app.waitFor("Which color?");
    expect(app.enabled("text:Submit")).toBe(false);
    await app.press("text:Blue");
    await app.press("text:Submit");
    await app.waitFor("text:Check status");
    await app.waitFor("calls toggle,next");
    expect(app.enabled("text:Submit")).toBe(false);
    expect(app.enabled("text:Dismiss")).toBe(false);
    expect(app.enabled("text:Blue")).toBe(false);
    expect(app.texts()).not.toContain("Retry");

    await app.press("text:question rejected");
    await app.waitFor("Bad answer");
    expect(app.enabled("text:Submit")).toBe(true);
    app.dispose();
  });
});
