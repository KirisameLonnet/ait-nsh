// Run by `node scripts/e2e.mjs bot`: the workspace Bot against a real daemon whose Claude Code is
// the offline peer. No chat platform and no Hub exist: a webhook is refused as such, and the
// channel that is created is a disabled one that connects nowhere.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-bot.generated";

const OPEN = { width: 1360, height: 6000, platform: "linux" } as const;

describe("the workspace Bot against a real daemon", () => {
  test("is set up, talked to, changed, restarted and removed", async () => {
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
    const shown = () => app.texts().join("\n");
    // The sidebar has a Settings button of its own; the Bot panel's comes after it.
    const botSettings = "label:Settings >> nth=1";
    const see = (text: string) => app.waitUntil(() => shown().includes(text), slow);
    const confirm = async () => {
      await app.press("label:Confirm");
      await app.waitUntil(() => !app.shows("label:Confirm"), slow);
    };
    const channelType = async (kind: string) => {
      await app.press("text:Add channel");
      await app.press("label:Channel type");
      await app.press(`text:${kind}`);
    };

    await step("open the Bot tab of the seeded workspace", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
      await app.press("Seeded space");
      // The tab menu belongs to the tab bar, which an empty workspace does not have yet.
      await app.press("text:New agent");
      await app.waitFor("label:New tab", slow);
      await app.press("label:New tab");
      await app.press("text:Bot");
      await app.waitFor("label:Enable Bot", slow);
    });
    await step("set up the Bot", async () => {
      await app.press("label:Enable Bot");
      await app.waitUntil(() => app.shows("text:Set up Bot") && app.enabled("text:Set up Bot"), slow);
      await app.press("text:Set up Bot");
      await see("Send a message to start a conversation.");
    });
    await step("send a message and get the reply", async () => {
      await app.waitUntil(() => app.enabled("label:Message"), slow);
      await app.type("label:Message", "hello bot");
      await app.waitUntil(() => app.enabled("text:Send"), slow);
      await app.press("text:Send");
      await see("Claude:");
      await app.waitUntil(() => !app.shows("label:Stop turn"), slow);
    });
    await step("the Bots page lists it and leads back to its tab", async () => {
      await app.press("text:Bots");
      await app.waitFor("label:Open the Bot in Seeded space", slow);
      await see("Active");
      await app.press("label:Open the Bot in Seeded space");
      await app.waitUntil(() => !app.shows("label:Open the Bot in Seeded space"), slow);
      await see("Claude:");
    });
    await step("send a picture and read it back from the Host", async () => {
      const picture = new URL("../src/panels/bots/fixtures/dot.png", import.meta.url).href;
      await app.paste("label:Message", { files: [picture] });
      await app.waitFor("dot.png ×", slow);
      await app.waitUntil(() => app.enabled("text:Send"), slow);
      await app.press("text:Send");
      // The thumbnail appears once the file the turn names is read through the daemon.
      await app.waitFor("label:Open image", slow);
      await app.waitUntil(() => !app.shows("label:Stop turn"), slow);
    });
    await step("the Bot and its history are there after a daemon restart", async () => {
      console.log("@@restart");
      // The new title reaches only a reconnected app.
      await app.waitUntil(() => shown().includes("After restart"), { timeout: 100_000 });
      await see("hello bot");
      await see("Claude:");
      expect(app.shows(botSettings)).toBe(true);
    });
    await step("change the permissions", async () => {
      await app.press(botSettings);
      await app.waitFor("text:Observe", slow);
      await app.press("text:Observe");
      await see("Permission changes take effect");
      // Read back from the daemon: leaving and returning shows the saved level.
      await app.press("label:Chat");
      await app.press(botSettings);
      await see("Answers questions about agents and schedules. Changes nothing.");
    });
    await step("a webhook needs the Hub, which this daemon has not", async () => {
      await channelType("Webhook");
      await app.press("text:Create webhook");
      await see("This host is not connected to Ait Hub.");
      await app.press("text:Cancel");
    });
    await step("add, restrict and delete a channel", async () => {
      await channelType("Telegram");
      await app.press("text:Use an environment variable instead");
      await app.type("label:Bot token reference", "env:AIT_SERVER_CREDENTIAL_E2E_TELEGRAM");
      await app.press("text:Add channel");
      await app.waitFor("text:Delete channel", slow);
      await app.press("text:Chat only");
      await see("Senders can only talk with the Bot");
      await app.press("text:Delete channel");
      await confirm();
      await app.waitUntil(() => !app.shows("text:Delete channel"), slow);
    });
    await step("pause and resume", async () => {
      await app.press("label:Enable Bot");
      await see("Resume the Bot to make changes.");
      await app.press("label:Enable Bot");
      await app.waitUntil(() => !shown().includes("Resume the Bot to make changes."), slow);
    });
    await step("remove the Bot", async () => {
      await app.press("text:Remove Bot");
      await confirm();
      await app.waitUntil(() => !app.shows("text:Remove Bot") && app.shows("label:Enable Bot"), slow);
    });
    app.dispose();
  }, 300_000);
});
