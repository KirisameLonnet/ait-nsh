import { describe, expect, open, test } from "nsh/test";

const OPEN = { width: 820, height: 520, platform: "linux", clock: {} } as const;

describe("ToolCallRow interactive behavior", () => {
  test("renders Ait, Shell, and third-party MCP rows cleanly without internal prefixes", async () => {
    const app = await open("./tool-row.fixture.tsx", OPEN);
    try {
      await app.waitFor("Create agent");
      await app.waitFor("Theme typography audit");
      await app.waitFor("nsh test src/stream/work-details.test.ts");
      await app.waitFor("GitHub · List pull requests");
      await app.waitFor("acme/workspace");
      await app.waitFor("Build desktop client bundle");

      const allText = app.texts().join("\n");
      expect(allText).not.toContain("mcp__ait__");
      expect(allText).not.toContain("mcp__github__");
      expect(allText).not.toContain("export PATH=");
    } finally {
      app.dispose();
    }
  });

  test("running tool shimmers, counts elapsed past 3s, and smoothly settles on completion", async () => {
    const app = await open("./tool-row.fixture.tsx", OPEN);
    try {
      await app.waitFor("id:row-live-text-shimmer");
      expect(app.layout("id:row-shell-clean-text-shimmer")).toBeNull();
      expect(app.layout("id:row-live-meta")).toBeNull();

      // Advance 4s in virtual time: live elapsed label appears (>= 3s threshold).
      await app.wait(4_000); // virtual time
      await app.waitFor("text:4s");

      // Complete the running tool: shimmer fades out smoothly and unmounts, final duration shows.
      await app.press("Finish running");
      await app.wait(350); // virtual time
      await app.waitUntil(() => app.layout("id:row-live-text-shimmer") === null);
      await app.waitFor("text:4.2s");
    } finally {
      app.dispose();
    }
  });

  test("swaps leading icon to chevron on hover and expand without changing row height", async () => {
    const app = await open("./tool-row.fixture.tsx", OPEN);
    try {
      await app.waitFor("id:row-shell-clean");
      const idleBox = app.layout("id:row-shell-clean")!;
      expect(app.layout("id:row-shell-clean-chevron")).toBeNull();

      await app.hover("id:row-shell-clean");
      await app.waitFor("id:row-shell-clean-chevron");
      const hoveredBox = app.layout("id:row-shell-clean")!;
      expect(hoveredBox.height).toBe(idleBox.height);

      await app.press("id:row-shell-clean");
      await app.waitFor("All tests passed.");
      const expandedRowBox = app.layout("id:row-shell-clean")!;
      expect(expandedRowBox.height).toBe(idleBox.height);
    } finally {
      app.dispose();
    }
  });
});
