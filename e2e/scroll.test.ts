// Run by `node scripts/e2e.mjs scroll`: a long conversation on a real daemon whose Claude Code is
// the offline peer, and a proxy between it and the app that can take the connection away.

import { type AccessibilityNode, describe, expect, open, test } from "nsh/test";

import env from "./env-scroll.generated";

const OPEN = { width: 1360, height: 700, platform: "linux" } as const;
const LIST = "id:agent-timeline";
const JUMP = "label:Scroll to bottom";
const REVIEW = "Keep this greeting";

describe("scrolling and what survives a restart", () => {
  test("keeps the reader's place, follows again after a reconnect, restores tabs and drafts", async () => {
    const { port, token, turns } = env as { port: number; token: string; turns: number };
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
    const see = (text: string) => app.waitUntil(() => app.texts().includes(text), slow);
    const selectedTabs = () => {
      const names: string[] = [];
      const visit = (node: AccessibilityNode) => {
        if (node.role === "tab" && node.selected) names.push(node.name ?? "");
        for (const child of node.children ?? []) visit(child);
      };
      visit(app.accessibility()!);
      return names;
    };
    // Which of the side pane's two "Changes" tabs is chosen: the list first, then the working diff.
    const changesTabs = () => {
      const chosen: boolean[] = [];
      const visit = (node: AccessibilityNode) => {
        if (node.role === "tab" && node.name === "Changes") chosen.push(Boolean(node.selected));
        for (const child of node.children ?? []) visit(child);
      };
      visit(app.accessibility()!);
      return chosen;
    };
    const addHost = async () => {
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
    };

    await step("open the long conversation at its end", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await addHost();
      await app.waitFor("Seeded space", slow);
      await app.press("Seeded space");
      // Opening the workspace shows its agent; leave it for the board and come back from there.
      await app.waitFor("label:New tab", slow);
      await app.press("label:New tab");
      // The menu's item: the sidebar has a row of the same name before it.
      await app.press("Task Board >> nth=1");
      await app.press("label:Open conversation");
      await see(`Claude: turn ${turns}`);
      expect(app.shows(JUMP)).toBe(false);
    });

    await step("a new message does not move a reader who scrolled up", async () => {
      await app.wheel(LIST, { x: 0, y: -900 });
      await app.waitFor(JUMP, slow);
      const anchor = app.texts().find((text) => /^Claude: turn \d+$/.test(text) && app.shows(`text:${text}`))!;
      const before = app.layout(`text:${anchor}`)!.y;
      ask("more");
      await see("More sent");
      expect(app.layout(`text:${anchor}`)!.y).toBe(before);
      expect(app.shows(JUMP)).toBe(true);
    });

    await step("the button goes back to the bottom", async () => {
      await app.press(JUMP);
      await see("Claude: one more");
      await app.waitUntil(() => !app.shows(JUMP), slow);
    });

    await step("earlier messages load near the top", async () => {
      expect(shown()).not.toContain("Claude: turn 1\n");
      await app.wheel(LIST, { x: 0, y: -100_000 });
      await app.waitUntil(() => !app.shows("text:Load earlier"), slow);
      await app.wheel(LIST, { x: 0, y: -100_000 });
      await see("Claude: turn 1");
    });

    await step("still follows after the connection is lost and back", async () => {
      await app.press(JUMP);
      await see("Claude: one more");
      ask("missed");
      await see("Claude: while away");
      expect(app.shows(JUMP)).toBe(false);
      ask("later");
      await see("Claude: after reconnect");
      expect(app.shows(JUMP)).toBe(false);
    });

    await step("a review comment and two more tabs", async () => {
      await app.press("label:New tab");
      await app.press("Changes");
      await app.waitFor("text:hello.txt", slow);
      await app.press("text:hello.txt");
      await app.waitUntil(() => shown().includes("a second line"), slow);
      await app.hover("text:a second line");
      await app.press("label:Comment on line");
      await app.type("label:Review comment", REVIEW);
      await app.press("text:Add comment");
      await see(REVIEW);
    });

    await step("tabs, the selection and the draft are back after a restart", async () => {
      expect(changesTabs()).toEqual([false, true]);
      const storage = app.storage();
      app.dispose();
      app = await open("../App.tsx", { ...OPEN, storage });
      // No system key store here, so the saved host asks for its password again.
      await app.waitUntil(() => shown().includes("HTTP 401"), slow);
      // The tabs are there before the Host answers, the working diff still the chosen one.
      expect(changesTabs()).toEqual([false, true]);
      // The conversation has the other pane to itself, named by its kind until the Host answers.
      expect(selectedTabs()).toContain("Agent");
      await app.press("label:Settings");
      await app.waitFor("role:combobox >> nth=0", slow);
      await app.press("role:combobox >> nth=0");
      await app.press("Add host");
      await addHost();
      await app.waitUntil(() => !shown().includes("HTTP 401"), slow);
      // The dialog says it is connected before it leaves.
      await app.waitUntil(() => !shown().includes("Probe & Connect"), slow);
      await app.press("label:Back");
      await app.waitFor("text:hello agent", slow);
      await app.press("text:hello agent");
      await see("Claude: after reconnect");
      await app.waitUntil(() => app.shows("text:Claude: after reconnect") && !app.shows(JUMP), slow);
      // The working diff is the second of the two.
      await app.press("text:Changes >> nth=1");
      await see(REVIEW);
      await app.waitUntil(() => shown().includes("a second line"), slow);
    });
    app.dispose();
  }, 300_000);
});
