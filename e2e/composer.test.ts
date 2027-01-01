// Run by `node scripts/e2e.mjs composer`: the composer against a real daemon whose Claude Code is
// the offline peer, through a proxy that counts what the app sends and can lose a confirmation.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-composer.generated";

// Tall enough for the list to show every row.
const OPEN = { width: 1360, height: 6000, platform: "linux" } as const;

describe("the composer against a real daemon", () => {
  test("completes, attaches, queues and never creates or sends twice", async () => {
    const { port, token } = env as { port: number; token: string };
    // `scripts/e2e.mjs` acts on a line that starts with `@@`.
    const ask = (request: string) => console.log(`@@${request}`);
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
    const times = (text: string) => shown().split(text).length - 1;
    const see = (text: string) => app.waitUntil(() => shown().includes(text), slow);
    const idle = () => app.waitUntil(() => !app.shows("label:Stop turn"), slow);
    // The button is disabled while the message before it still waits for its receipt.
    const ready = (button: string) =>
      app.waitUntil(() => app.shows(button) && app.enabled(button), slow);
    const send = async (text: string) => {
      await app.type("label:Message", text);
      await ready("label:Send");
      await app.press("label:Send");
    };

    await step("a draft's first message leaves one tab, the agent's", async () => {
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
      expect(times("New Agent") > 0).toBe(true);
      await send("first draft message");
      await see("Claude: first draft message");
      await idle();
      expect(times("New Agent")).toBe(0);
      expect(times("Claude: first draft message")).toBe(1);
    });
    await step("@ completes a real file of the workspace", async () => {
      await app.type("label:Message", "read @hel");
      await app.waitFor("label:Suggestion hello.txt", slow);
      await app.keyboard.press("enter");
      await app.waitUntil(() => app.value("label:Message")?.includes("hello.txt") === true, slow);
      const completed = app.value("label:Message") ?? "";
      await app.press("label:Send");
      await see(`Claude: ${completed.trim()}`);
      await idle();
      console.log(`completed and sent: ${JSON.stringify(completed)}`);
    });
    await step("/ completes a command", async () => {
      await app.type("label:Message", "/rev");
      await app.waitFor("label:Suggestion /review", slow);
      await app.keyboard.press("enter");
      await app.waitUntil(() => app.value("label:Message") === "/review ", slow);
      await send("hello.txt");
      await see("Claude: /review hello.txt");
      await idle();
    });
    await step("a picked file goes with the message", async () => {
      app.onPick(() => [{ name: "notes.txt", data: new TextEncoder().encode("attached notes\n") }]);
      await app.press("label:Attach");
      await app.press("Files…");
      await app.waitFor("label:Remove notes.txt", slow);
      await app.type("label:Message", "with a file");
      await app.waitUntil(() => app.enabled("label:Send"), slow);
      await app.press("label:Send");
      // The daemon got the file: the prompt it gave the provider names the stored upload.
      await see("Claude: with a file Uploaded file: notes.txt");
      await idle();
      expect(app.shows("label:Remove notes.txt")).toBe(false);
    });
    await step("a pasted image and a dropped file go too", async () => {
      const png = new URL("./pixel.png", import.meta.url).href;
      await app.paste("label:Message", { files: [png] });
      await app.waitFor("label:Remove pixel.png", slow);
      await app.type("label:Message", "with an image");
      await app.waitUntil(() => app.enabled("label:Send"), slow);
      await app.press("label:Send");
      await see("[Image attachment]");
      await idle();
      await app.dropFiles("label:Message", [png]);
      await app.waitFor("label:Remove pixel.png", slow);
      await app.press("label:Remove pixel.png");
      await app.waitUntil(() => !app.shows("label:Remove pixel.png"), slow);
    });
    await step("queued messages are edited, withdrawn, sent now and drained in order", async () => {
      await send("tool-hold");
      await see("Running tool");
      await app.waitFor("label:Stop turn", slow);
      for (const text of ["queued one", "queued two", "queued three", "absorb-steer"]) {
        await app.type("label:Message", text);
        await ready("label:Steer");
        await app.keyboard.press("mod+enter");
        await app.waitUntil(() => app.value("label:Message") === "", slow);
      }
      await app.waitFor("4 queued", slow);
      await app.press("4 queued");
      await app.press("label:Edit queued message >> nth=0");
      await app.clear("label:Queued message");
      await app.type("label:Queued message", "queued edited");
      await app.press("Save");
      await see("queued edited");
      await app.press("label:Withdraw to draft >> nth=1");
      await app.waitUntil(() => app.value("label:Message") === "queued two", slow);
      await app.clear("label:Message");
      await app.waitFor("3 queued", slow);
      // The last one now: the held turn takes it, ends, and the others follow in order.
      await app.press("label:Send now >> nth=2");
      await see("Claude: absorbed absorb-steer");
      await see("Claude: queued three");
      await idle();
      const rows = app.texts().filter((text) => /^Claude: (absorbed |queued )/.test(text));
      expect(rows).toEqual([
        "Claude: absorbed absorb-steer",
        "Claude: queued edited",
        "Claude: queued three",
      ]);
      console.log(`replies after the held turn: ${JSON.stringify(rows)}`);
    });
    await step("a lost receipt keeps the text and sends nothing again", async () => {
      ask("lose-send-reply");
      await send("lost receipt words");
      await see("it may have been sent");
      expect(app.value("label:Message")).toBe("lost receipt words");
      // Back online by itself; the reply is there once and the field still holds the words.
      await see("Claude: lost receipt words");
      await idle();
      expect(times("Claude: lost receipt words")).toBe(1);
      expect(app.value("label:Message")).toBe("lost receipt words");
      await app.clear("label:Message");
    });
    await step("a connection lost while creating still makes one agent", async () => {
      await app.press("label:New tab");
      await app.waitFor("text:New agent", slow);
      await app.press("text:New agent");
      await app.waitUntil(() => times("New Agent") > 0, slow);
      ask("lose-create-reply");
      await send("second agent");
      await see("Claude: second agent");
      await idle();
      expect(times("New Agent")).toBe(0);
      expect(times("Claude: second agent")).toBe(1);
    });
    app.dispose();
  }, 300_000);
});
