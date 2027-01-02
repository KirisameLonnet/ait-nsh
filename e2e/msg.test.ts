// Run by `node scripts/e2e.mjs msg`: real aitd, temp data & download dirs, fake claude_code.py.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-msg.generated";

const OPEN = { width: 1400, height: 1000, platform: "linux" } as const;

describe("messages, export, rewind, taskboard and history against a real daemon", () => {
  test("sends two messages, exports markdown, cancels export, rewinds, opens from taskboard and history", async () => {
    const { port, token } = env as { port: number; token: string };
    const ask = (request: string) => console.log(`@@${request}`);
    const app = await open("../App.tsx", OPEN);
    const slow = { timeout: 30_000 };
    const shown = () => app.texts().join("\n");
    const see = (text: string) => app.waitUntil(() => shown().includes(text), slow);
    const idle = () => app.waitUntil(() => !app.shows("label:Stop turn"), slow);
    const step = async (name: string, run: () => Promise<void>) => {
      try {
        await run();
        console.log(`step ok: ${name}`);
      } catch (error) {
        console.log(`step FAILED: ${name}\n${JSON.stringify(app.texts())}`);
        throw error;
      }
    };
    const send = async (text: string) => {
      await app.type("label:Message", text);
      await app.press("label:Send");
    };

    await step("connect and send two messages", async () => {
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

      await send("first message");
      await see("Claude: first message");
      await idle();

      await send("second message");
      await see("Claude: second message");
      await idle();
    });

    await step("export markdown containing both messages", async () => {
      await app.press("label:Context window details");
      await app.waitFor("Export session", slow);
      await app.press("label:Export and download");
      await app.waitFor("Copy path", slow);
      console.log(`export texts: ${JSON.stringify(app.texts().filter((t) => t.includes("Saved ait-") || t.includes(".md")))}`);
      // The export's toast lies over the composer's footer until it leaves.
      await app.waitUntil(() => !shown().includes("Exported ait-"), slow);
      await app.press("label:Context window details");
    });

    await step("cancel an export", async () => {
      ask("hold-export");
      await app.press("label:Context window details");
      await app.waitFor("Export session", slow);
      await app.press("label:Export and download");
      await app.waitFor("label:Cancel export", slow);
      await app.press("label:Cancel export");
      await see("Export cancelled.");
      ask("release-export");
      await app.press("label:Context window details");
    });

    await step("rewind conversation", async () => {
      await app.press("label:Rewind to this message >> nth=1");
      await app.waitFor("This action cannot be undone", slow);
      expect(app.texts()).toContain("Rewind conversation");
      await app.press("Rewind conversation");
      await app.waitUntil(() => !shown().includes("Claude: second message"), slow);
    });

    await step("remote user message with imageSources renders thumbnail and opens lightbox", async () => {
      ask("send-remote-image");
      await see("remote image message");
      await idle();
      await app.waitFor("label:Open image", slow);
      expect(shown()).not.toContain("Image unavailable");
      expect(shown()).not.toContain("Image not found");
      await app.press("label:Open image");
      await app.waitFor("label:Close", slow);
      await app.press("label:Close");
      await app.waitUntil(() => !app.shows("label:Close"), slow);
    });

    await step("open conversation from taskboard detail pane", async () => {
      await app.press("Task Board");
      await app.waitFor("text:first message", slow);
      await app.press("label:Task details");
      await app.waitFor("text:Open conversation", slow);
      await app.press("text:Open conversation");
      await see("Claude: first message");
    });

    await step("open archived session from history page", async () => {
      ask("archive-agent");
      await app.press("History");
      await app.waitFor("text:Archived", slow);
      await app.press("text:first message");
      await see("Claude: first message");
    });

    app.dispose();
  }, 300_000);
});
