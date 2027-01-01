// Run by `node scripts/e2e.mjs deskint`: real aitd, temp data & download dirs.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-deskint.generated";

describe("desktop integrations against a real daemon", () => {
  test("downloads a file via fs.file.download_token.request", async () => {
    const { port, token } = env as { port: number; token: string };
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

    await step("connect to temp daemon", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
    });

    await step("download hello.txt from the real daemon", async () => {
      await app.press("Seeded space");
      await app.press("New agent");
      await app.press("label:Toggle explorer");
      await app.waitFor("Files", slow);
      await app.press("Files");
      await app.waitFor("hello.txt", slow);
      // The row's own label reads the same as its text: name the content, which holds the menu.
      await app.rightClick("id:file:hello.txt");
      await app.waitFor("Download", slow);
      await app.press("Download");
      await app.waitFor("Download complete", slow);
      expect(app.texts().join("\n")).toContain("hello.txt");
    });
  }, 300_000);
});
