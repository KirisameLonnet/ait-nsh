// Run by `node scripts/e2e.mjs files`, against two isolated real daemons and temporary files.
import { describe, expect, open, test } from "nsh/test";

import env from "./env-files.generated";

describe("assistant file links against real Hosts", () => {
  test("opens another worktree's Markdown, edits its source, watches changes and preserves Host refusals", async () => {
    const app = await open("./files.fixture.tsx", { width: 1360, height: 860, platform: "linux" });
    const slow = { timeout: 30_000 };
    const captureDir = (env as { captureDir?: string }).captureDir;
    const capture = async (view: string) => {
      if (!captureDir) return;
      for (const scheme of ["light", "dark"] as const) {
        await app.setColorScheme(scheme);
        await app.screenshot(`${captureDir}/${view}-${scheme}.png`);
      }
    };
    try {
      await app.waitFor("Connected to two test Hosts", slow);
      await app.press("text:Workspace file");
      await app.waitUntil(() => app.texts().join("\n").includes("hello from the real daemon"), slow);

      await app.press("text:Other worktree report");
      await app.waitFor("text:External report", slow);
      await app.waitFor("text:Worktree report", slow);
      expect(app.shows("Access outside of workspace is not allowed")).toBe(false);
      await capture("external-preview");
      await app.press("text:Source");
      await app.waitFor("label:report.md", slow);
      await app.waitUntil(() => app.texts().join("\n").includes("# External report"), slow);
      await capture("external-source");
      await app.press("text:Preview");
      await app.waitFor("text:External report", slow);

      console.log("@@file-external-change");
      await app.waitUntil(() => app.texts().join("\n").includes("Updated outside the editor."), slow);
      await app.press("text:Report line");
      await app.waitFor("label:report.md", slow);
      await app.waitUntil(() => app.texts().join("\n").includes("# External report"), slow);
      await app.type("label:report.md", "Saved through the owning Host\n");
      await app.keyboard.press("mod+s");
      await app.waitUntil(() => !app.shows("label:Unsaved changes"), slow);

      await app.press("text:Relative escape");
      await app.waitFor("text:Access outside of workspace is not allowed", slow);
      await app.press("text:Daemon state");
      await app.waitFor("text:Access to daemon state is not allowed", slow);
      expect(app.texts().join("\n").includes("must stay hidden")).toBe(false);

      await app.press("text:Host-scoped file");
      await app.waitFor("text:Visible on the first Host", slow);
      await app.press("text:Primary Host");
      await app.waitFor("text:Peer Host");
      await app.press("text:Host-scoped file");
      await app.waitFor("text:Access to daemon state is not allowed", slow);
      expect(app.texts().join("\n").includes("Visible on the first Host")).toBe(false);
      await app.press("text:Retry");
      await app.waitFor("text:Access to daemon state is not allowed", slow);
      expect(app.openedUrls()).toEqual([]);
    } catch (error) {
      console.log(`file-link failure on screen ${JSON.stringify(app.texts())}`);
      throw error;
    } finally {
      app.dispose();
    }
  }, 300_000);
});
