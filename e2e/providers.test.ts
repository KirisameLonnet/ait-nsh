// Run by `node scripts/e2e.mjs providers`: toggles a provider's enabled state against a real
// temporary daemon and verifies the change survives re-reading from the daemon.

import { describe, open, test } from "nsh/test";

import env from "./env-providers.generated";

describe("providers settings against a real daemon", () => {
  test("toggling a provider's enabled switch persists on the daemon", async () => {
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

    await step("add the host", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
    });

    await step("open Providers settings", async () => {
      await app.press("label:Settings");
      await app.waitFor("Providers", slow);
      await app.press("Providers");
      await app.waitFor("label:Enable Codex", slow);
    });

    await step("toggle Codex off and confirm disabled state", async () => {
      await app.press("label:Enable Codex");
      await app.waitFor("text:disabled", slow);
    });

    await step("reopen settings and confirm Codex is still disabled", async () => {
      await app.press("label:Back");
      await app.waitFor("Seeded space", slow);
      await app.press("Seeded space");
      await app.press("label:Settings");
      await app.waitFor("Providers", slow);
      await app.press("Providers");
      await app.waitFor("label:Enable Codex", slow);
      await app.waitFor("text:disabled", slow);
    });
  }, 300_000);
});
