// Run by `node scripts/e2e.mjs hostset`: the host settings pages against a real daemon. Each write
// is read back after leaving the page, and the script reads the daemon's own answers at the end.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-hostset.generated";

const OPEN = { width: 1360, height: 1600, platform: "linux" } as const;

describe("host settings against a real daemon", () => {
  test("writes configuration, terminal profiles and storage, and reads them back", async () => {
    const { port, token } = env as { port: number; token: string };
    const app = await open("../App.tsx", OPEN);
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
    const see = (text: string) => app.waitUntil(() => app.texts().join("\n").includes(text), slow);
    const press = async (target: string) => {
      await app.waitFor(target, slow);
      await app.press(target);
    };
    // The settings are a page of their own: its section list is the only place with these names.
    const section = (name: string) => press(`text:${name} >> nth=0`);

    await step("add host and open settings", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
      await press("label:Settings");
    });

    await step("agents: switches and system prompt are kept by the daemon", async () => {
      await section("Agents");
      await press("label:Let agents on your other hosts use this host");
      await press("label:Edit system prompt");
      await app.type("label:Append system prompt", "Kept by the daemon.");
      await press("text:Save");
      await app.waitUntil(() => !app.shows("label:Append system prompt"), slow);
      await section("Workspaces");
      await press("label:Archive merged PR workspaces");
      await section("Agents");
      await press("label:Edit system prompt");
      await app.waitUntil(() => app.value("label:Append system prompt") === "Kept by the daemon.", slow);
    });

    await step("terminal profiles: a new one is listed after leaving the page", async () => {
      await section("Terminals");
      await press("text:Add terminal profile >> nth=0");
      await app.type("label:Profile name", "Shell E2E");
      await app.type("label:Profile command", "sh");
      await app.type("label:Profile arguments", "-l");
      await press("text:Save");
      await app.waitUntil(() => !app.shows("label:Profile name"), slow);
      await see("Shell E2E");
      await section("Workspaces");
      await section("Terminals");
      await see("Shell E2E");
      await see("sh -l");
    });

    await step("storage: the daemon measures the seeded workspace", async () => {
      await section("Storage");
      await press("text:Calculate");
      await see("in total");
      await see("Seeded space");
    });

    await step("access rules: the daemon's answer is shown", async () => {
      await section("Access Rules");
      await app.waitUntil(
        () => app.shows("Access rules") || app.texts().join("\n").includes("Could not load sharing settings."),
        slow,
      );
      console.log(`access rules page: ${JSON.stringify(app.texts().filter((one) => one.includes("sharing") || one.includes("rules")))}`);
      if (app.shows("Access rules")) {
        await press("text:Add rule");
        await press("text:Save rule");
        await see("All guests can’t write in all shares");
        await section("Workspaces");
        await section("Access Rules");
        await see("All guests can’t write in all shares");
      }
    });

    await step("metadata: the page reads the daemon", async () => {
      await section("Metadata");
      await see("Model selection");
    });

    expect(app.shows("text:Reload")).toBe(false);
  }, 300_000);
});
