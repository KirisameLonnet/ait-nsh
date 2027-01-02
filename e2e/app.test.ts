// Run by `node scripts/e2e.mjs`, which starts the daemon and tells where it is.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-app.generated";

describe("the app against a real daemon", () => {
  test("adds a host, shows its data, changes it and survives a restart", async () => {
    const { port, token } = env as { port: number; token: string };
    // `scripts/e2e.mjs` acts on a line that starts with `@@`.
    const ask = (request: string) => console.log(`@@${request}`);
    const app = await open("../App.tsx", { width: 1360, height: 860, platform: "linux" });
    const slow = { timeout: 30_000 };
    const step = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
        console.log(`step ok: ${name}`);
      } catch (error) {
        console.log(`step FAILED: ${name}\n${JSON.stringify(app.texts())}`);
        throw error;
      }
    };

    await step("no host yet", () => app.waitFor("Welcome to Ait", slow));
    await step("add the host", async () => {
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
    });
    await step("project and workspace in the sidebar", async () => {
      await app.waitFor("Seeded space", slow);
      expect(app.texts()).toContain("project-e2e");
    });
    await step("files panel reads the file", async () => {
      await app.press("Seeded space");
      // No tab is open yet, so the tab bar (and its explorer toggle) is not there: a draft tab brings it.
      await app.press("New agent");
      await app.press("label:Toggle explorer");
      // Panels and menus take a moment to come in; a loaded machine shows it.
      await app.waitFor("Files", slow);
      await app.press("Files");
      await app.waitFor("hello.txt", slow);
      await app.press("hello.txt");
      await app.waitUntil(() => app.texts().join("\n").includes("hello from the real daemon"), slow);
    });
    await step("rename and pin", async () => {
      await app.press("label:Workspace actions");
      await app.waitFor("Pin to top", slow);
      await app.press("Pin to top");
      await app.press("label:Workspace actions");
      await app.waitFor("Unpin", slow);
      await app.press("Rename workspace");
      await app.clear("id:rename-workspace");
      await app.type("id:rename-workspace", "Renamed space");
      await app.submit("id:rename-workspace");
      await app.waitFor("Renamed space", slow);
      // The dialog leaves with an animation; presses reach the panel only after it.
      await app.waitUntil(() => !app.texts().includes("Rename workspace"), slow);
    });
    await step("diff panel shows the change", async () => {
      ask("modify");
      await app.press("Changes");
      // The row of the changed-files tree, then the added line in the diff itself.
      await app.waitFor("label:modified, 1 added, 0 deleted", slow);
      await app.waitUntil(() => app.texts().join("\n").includes("a second line"), slow);
    });
    await step("recovers after a daemon restart", async () => {
      ask("restart");
      await app.waitFor("After restart", slow);
      // And it can act again.
      await app.press("label:Workspace actions");
      await app.waitFor("Unpin", slow);
      await app.press("Unpin");
      await app.press("label:Workspace actions");
      await app.waitFor("Pin to top", slow);
    });
  }, 300_000);
});
