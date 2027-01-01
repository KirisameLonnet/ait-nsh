// Run by `node scripts/e2e.mjs browser` on the Linux host: an agent drives a tab of this window.

import { expect, open, test } from "nsh/test";

import env from "./env-browser.generated";

test(
  "an agent lists, opens, reads and clicks a browser tab",
  async () => {
    const { port, token } = env as { port: number; token: string };
    const ask = (request: string) => console.log(`@@${request}`);
    const app = await open("../App.tsx", { width: 1360, height: 860 });
    const slow = { timeout: 40_000 };
    try {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
      await app.press("Seeded space");
      await app.press("New agent");
      await app.waitFor("label:Message", slow);
      await app.type("label:Message", "hello agent");
      await app.waitUntil(() => app.enabled("label:Send"), { timeout: 30_000 });
      await app.press("label:Send");
      await app.waitUntil(() => app.texts().join("\n").includes("Claude: hello agent"), slow);
      ask("browser");
      await app.waitUntil(() => /Browser (done|failed)/.test(app.texts().join("\n")), { timeout: 120_000 });
      expect(app.texts().join("\n")).toContain("Browser done");
    } catch (error) {
      console.log(JSON.stringify(app.texts()));
      throw error;
    }
  },
  300_000,
);
