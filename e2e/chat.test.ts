// Run by `node scripts/e2e.mjs chat`: a real daemon whose Claude Code is the offline peer, and a
// proxy between it and the app. The prompt names what the peer does.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-chat.generated";

// Tall enough for the list to show every row, so that a repeated or a missing one is seen.
const OPEN = { width: 1360, height: 6000, platform: "linux" } as const;
const ROW = /^(Claude: .*|Allowed|Denied|Permission withdrawn|Running tool|permission|question|withdraw-permission|tool-hold|hold|while you were away)$/;
const EXPECTED_ROWS = [
  "Claude: hello agent",
  "permission",
  "Allowed",
  "permission",
  "Denied",
  "question",
  "Allowed",
  "withdraw-permission",
  "Permission withdrawn",
  "permission",
  "Allowed",
  "permission",
  "Allowed",
  "tool-hold",
  "Running tool",
  "hold",
  "while you were away",
  "Claude: while you were away",
];

describe("a conversation against a real daemon", () => {
  test("sends, answers permissions and questions, stops and survives lost connections", async () => {
    const { port, token } = env as { port: number; token: string };
    // `scripts/e2e.mjs` acts on a line that starts with `@@`.
    const ask = (request: string) => console.log(`@@${request}`);
    let app = await open("../App.tsx", OPEN);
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
    // The prompts and replies of the timeline, in order: a repeated or a missing one shows.
    const rows = () => app.texts().filter((text) => ROW.test(text));
    const gone = (text: string) => app.waitUntil(() => !shown().includes(text), slow);
    const send = async (text: string) => {
      await app.type("label:Message", text);
      // Disabled while the Host's providers are still arriving.
      await app.waitUntil(() => app.enabled("label:Send"), slow);
      await app.press("label:Send");
    };
    const idle = () => app.waitUntil(() => !app.shows("label:Stop turn"), slow);

    await step("add the host and open a draft", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Add host");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
      await app.press("Seeded space");
      await app.press("New agent");
      await app.waitFor("label:Message", slow);
    });
    await step("a. create an agent and get a streamed reply", async () => {
      await send("hello agent");
      await see("Claude: hello agent");
      await idle();
      expect(times("Claude: hello agent")).toBe(1);
    });
    await step("b. allow a permission", async () => {
      await send("permission");
      await app.waitFor("text:Allow once", slow);
      // Why the provider asks is never hidden.
      await see("Fixture safety check");
      // Nor is what is being approved.
      await see("echo fixture");
      await app.press("text:Allow once");
      await see("Allowed");
      await app.waitUntil(() => !app.shows("text:Allow once"), slow);
      await idle();
    });
    await step("b. deny a permission", async () => {
      await send("permission");
      await app.waitFor("text:Deny", slow);
      await app.press("text:Deny");
      await see("Denied");
      await idle();
      expect(app.shows("text:Deny")).toBe(false);
    });
    await step("c. answer a question", async () => {
      await send("question");
      await see("Which color?");
      expect(app.enabled("text:Submit")).toBe(false);
      await app.press("text:Blue");
      await app.press("text:Submit");
      await app.waitUntil(() => times("Allowed") === 2, slow);
      await gone("Dismiss");
      await idle();
    });
    await step("d. a withdrawn permission takes its card away", async () => {
      await send("withdraw-permission");
      await see("Permission withdrawn");
      await idle();
      await app.waitUntil(() => !app.shows("text:Allow once") && !app.shows("text:Deny"), slow);
    });
    await step("f. the confirmation is lost: locked, not resent, gone once the host is heard", async () => {
      await send("permission");
      await app.waitFor("text:Allow once", slow);
      await app.press("text:Allow once");
      await app.waitFor("text:Check status", slow);
      expect(app.enabled("text:Allow once")).toBe(false);
      expect(app.enabled("text:Deny")).toBe(false);
      expect(shown()).not.toContain("Retry");
      // A press on a locked button sends nothing: the proxy's count at the end says so.
      await app.press("text:Allow once").catch(() => {});
      ask("online");
      await app.waitUntil(() => !app.shows("text:Check status"), slow);
      await app.waitUntil(() => times("Allowed") === 3, slow);
      await idle();
    });
    await step("f. the answer is lost: check status, then the host is still waiting", async () => {
      await send("permission");
      await app.waitFor("text:Allow once", slow);
      await app.press("text:Allow once");
      await app.waitFor("text:Check status", slow);
      expect(app.enabled("text:Allow once")).toBe(false);
      // A check that cannot reach the host unlocks nothing.
      await app.press("text:Check status");
      expect(app.enabled("text:Allow once")).toBe(false);
      // The new title reaches only a reconnected app: even then the card waits to be asked.
      ask("online-renamed");
      await see("Back online");
      expect(app.enabled("text:Allow once")).toBe(false);
      await app.press("text:Check status");
      await app.waitUntil(() => !app.shows("text:Check status"), slow);
      expect(app.enabled("text:Allow once")).toBe(true);
      await app.press("text:Allow once");
      await app.waitUntil(() => times("Allowed") === 4, slow);
      await idle();
    });
    await step("e. a running tool shows as running, and stop ends the turn", async () => {
      await send("tool-hold");
      await see("Running tool");
      await app.waitFor("label:Stop turn", slow);
      // The compact row is a button, so a screen reader and this test can read its state.
      await app.setViewport(390, OPEN.height);
      await app.waitFor("label:Inspect Ran command, running", slow);
      await app.setViewport(OPEN.width, OPEN.height);
      await app.press("label:Stop turn");
      // The turn is over. The tool call itself stays as the daemon left it: it reports no end
      // for a tool it interrupted, and the original client shows that the same way.
      await idle();
    });
    await step("e. a held turn stops", async () => {
      await send("hold");
      await app.waitFor("label:Stop turn", slow);
      await app.press("label:Stop turn");
      await idle();
    });
    await step("g. a turn missed while offline shows once", async () => {
      ask("offline");
      ask("missed-turn");
      await see("Claude: while you were away");
      await idle();
      await see("Claude: hello agent");
      expect(rows()).toEqual(EXPECTED_ROWS);
    });
    await step("g. the history is there after the app restarts", async () => {
      const storage = app.storage();
      app.dispose();
      // With no workspace to hold a tab, settings still opens: the password is typed there.
      const { "ait.selection": _, ...unselected } = storage;
      app = await open("../App.tsx", { ...OPEN, storage: unselected });
      await see("HTTP 401");
      await app.press("label:Settings");
      await app.waitFor("label:Close Settings", slow);
      await app.press("role:combobox >> nth=0");
      await app.press("+ Add host");
      await app.waitFor("id:add-host-password", slow);
      app.dispose();
      app = await open("../App.tsx", { ...OPEN, storage });
      // This run has no system key store (no session bus), so by design the password lived in
      // memory only: the saved host comes back and asks for it again.
      await see("HTTP 401");
      await app.press("label:Settings");
      await app.press("role:combobox >> nth=0");
      await app.press("+ Add host");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await gone("HTTP 401");
      await app.press("label:Close Settings");
      // Open tabs are not kept between runs yet: the session is opened again from the new tab.
      await app.press("New agent");
      await app.press("label:New tab");
      // The sidebar has a `Task Board` entry too; the new-tab menu's comes after it.
      await app.press("Task Board >> nth=1");
      await app.waitFor("text:hello agent", slow);
      await app.press("label:Open conversation");
      await see("Claude: while you were away");
      await see("Claude: hello agent");
      expect(rows()).toEqual(EXPECTED_ROWS);
      console.log(`timeline rows after restart: ${JSON.stringify(rows())}`);
    });
    app.dispose();
  }, 300_000);
});
