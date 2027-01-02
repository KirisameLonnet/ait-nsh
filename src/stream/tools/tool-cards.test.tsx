import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 820, height: 960, platform: "linux" } as const;

describe("Tool expanded cards & rail alignment", () => {
  test("aligns Thought, Compaction, Collapsed Summary, and ToolCallRow text starts on the same column", async () => {
    const app = await open("./tool-cards.fixture.tsx", OPEN);
    try {
      await app.waitFor("Thought for 1.2s");
      await app.waitFor("Context compacted");
      await app.waitFor("Ran 2 commands");
      await app.waitFor("Create agent");

      const xThought = app.layout("text:Thought for 1.2s")!.x;
      const xCompaction = app.layout("text:Context compacted")!.x;
      const xSummary = app.layout("text:Ran 2 commands")!.x;
      const xTool = app.layout("text:Create agent")!.x;

      expect(Math.abs(xThought - xTool)).toBeLessThanOrEqual(1);
      expect(Math.abs(xCompaction - xTool)).toBeLessThanOrEqual(1);
      expect(Math.abs(xSummary - xTool)).toBeLessThanOrEqual(1);
    } finally {
      app.dispose();
    }
  });

  test("agent_create card tracks live store status, opens agent tab, expands Show more and Raw on demand", async () => {
    const app = await open("./tool-cards.fixture.tsx", OPEN);
    try {
      await app.waitFor("id:row-create-card");
      await app.waitFor("Running");
      await app.waitFor("Antigravity · gemini-4-neon");
      await app.waitFor("Mode");
      await app.waitFor("high");

      // Raw JSON is hidden by default until user clicks Raw.
      expect(app.layout("id:row-create-card-raw-body")).toBeNull();
      await app.press("id:row-create-card-raw-toggle");
      await app.waitFor("id:row-create-card-raw-body");

      // Long prompt is capped with Show more and expands on click.
      await app.waitFor("id:row-create-card-prompt-toggle");
      await app.press("id:row-create-card-prompt-toggle");
      await app.waitFor("Show less");

      // Live status reacts to store mutation without re-creating the tool call.
      await app.press("Set agent idle");
      await app.waitFor("Idle");

      // Open button triggers opening the target agent's tab.
      await app.press("id:row-create-card-open-agent");
      await app.waitFor("text:opened:agent:s1/ag-sub-1");
    } finally {
      app.dispose();
    }
  });

  test("agent_list rows open the clicked agent and browser_screenshot displays the screenshot image", async () => {
    const app = await open("./tool-cards.fixture.tsx", OPEN);
    try {
      await app.waitFor("Diff Review");
      await app.press("Diff Review");
      await app.waitFor("text:opened:agent:s1/ag-sub-2");

      await app.waitFor("id:row-shot-card-screenshot");
    } finally {
      app.dispose();
    }
  });
});
