import { describe, expect, open, test } from "nsh/test";

describe("provider features", () => {
  test("many features with long option lists stay inside the card, one page at a time", async () => {
    const app = await open("./agent-features.fixture.tsx", { width: 420, height: 560, platform: "linux" });
    try {
      // Too many to list under the models: one row stands for them.
      expect(app.texts()).not.toContain("Subagent model");
      await app.press("text:Provider features");
      await app.waitFor("text:Subagent model");
      await app.press("text:Subagent model");
      await app.waitFor("text:claude-sonnet-3-20270101");

      const card = app.layout("id:card")!;
      const rows = ["claude-sonnet-0-20270101", "claude-sonnet-1-20270101", "claude-sonnet-2-20270101"].map(
        (name) => app.layout(`text:${name}`)!,
      );
      for (const row of rows) {
        expect(row.x).toBeGreaterThanOrEqual(card.x);
        expect(row.x + row.width).toBeLessThanOrEqual(card.x + card.width);
      }
      // One under the other, never over one another.
      expect(rows[1]!.y).toBeGreaterThanOrEqual(rows[0]!.y + rows[0]!.height);
      expect(rows[2]!.y).toBeGreaterThanOrEqual(rows[1]!.y + rows[1]!.height);
      expect(card.height).toBeLessThan(460);

      // Picking goes back to the list, which shows the new value; the next step back is the models.
      await app.press("text:claude-sonnet-1-20270101");
      await app.waitFor("text:Workflow agent model");
      expect(app.texts()).toContain("claude-sonnet-1-20270101");
      await app.press("text:Provider features");
      expect(app.layout("id:agent-feature-page")).toBeNull();
    } finally {
      app.dispose();
    }
  });
});
