import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 800, height: 600, platform: "linux" } as const;

describe("git merge actions menu", () => {
  test("offers squash, merge and rebase for PR merge and auto-merge", async () => {
    const app = await open("./git-menu.fixture.tsx", OPEN);
    await app.press("label:Git actions");
    await app.waitFor("Merge PR (squash)");
    const texts = app.texts();
    for (const label of [
      "Merge PR (squash)",
      "Merge PR (merge)",
      "Merge PR (rebase)",
      "Auto merge (squash)",
      "Auto merge (merge)",
      "Auto merge (rebase)",
      "Disable auto-merge",
    ]) {
      expect(texts).toContain(label);
    }
    app.dispose();
  });
});
