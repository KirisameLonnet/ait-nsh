// Run by `node scripts/e2e.mjs terminal`: a real daemon with its real shell, and a proxy between it
// and the app that can cut the connection.

import { describe, expect, open, test } from "nsh/test";

import env from "./env-terminal.generated";

const OPEN = { width: 1360, height: 900, platform: "linux" } as const;

describe("terminals against a real daemon", () => {
  test("types, resizes, survives a lost connection and ends its shells", async () => {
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
    const lines = () => app.texts().flatMap((text) => text.split("\n"));
    const shown = () => app.texts().join("\n");
    const times = (text: string) => shown().split(text).length - 1;
    const tabs = () => app.count("text:/^Terminal \\d/");
    const see = (text: string) => app.waitUntil(() => shown().includes(text), slow);
    const run = async (command: string) => {
      await app.type("label:Terminal", command);
      await app.keyboard.press("enter");
    };
    // What `stty size` reports now; `n` tells the answers apart.
    let asked = 0;
    const size = async () => {
      asked += 1;
      const tag = `size${asked}=`;
      await run(`echo ${tag.slice(0, -1)}""= $(stty size)`);
      const answer = new RegExp(`${tag} (\\d+) (\\d+)`);
      await app.waitUntil(() => answer.test(shown()), slow);
      const [, rows, cols] = answer.exec(shown()) as RegExpExecArray;
      return { rows: Number(rows), cols: Number(cols) };
    };

    await step("open the workspace's terminal", async () => {
      await app.waitFor("Welcome to Ait", slow);
      await app.press("Direct connection");
      await app.clear("id:add-host-port");
      await app.type("id:add-host-port", String(port));
      await app.type("id:add-host-password", token);
      await app.press("Probe & Connect");
      await app.waitFor("Seeded space", slow);
      await app.press("Seeded space");
      await app.keyboard.press("mod+shift+t");
      await app.waitFor("label:Terminal", slow);
    });
    // The quotes keep the typed line apart from what the shell prints.
    await step("a. echo shows its output", async () => {
      await run('echo out""put-one');
      await see("output-one");
    });
    await step("b. the shell sees a new size", async () => {
      const before = await size();
      // A terminal opens in the side pane, whose width a window resize keeps: its height follows.
      await app.setViewport(OPEN.width, 600);
      // The size reaches the shell after the view laid out again: ask until it did.
      let after = await size();
      for (let i = 0; i < 20 && after.rows === before.rows; i += 1) after = await size();
      console.log(`stty size: ${before.rows}x${before.cols} -> ${after.rows}x${after.cols}`);
      expect(after.rows).toBeLessThan(before.rows);
      expect(after.cols).toBe(before.cols);
      await app.setViewport(OPEN.width, OPEN.height);
    });
    await step("c. shell keys stay in the terminal", async () => {
      await app.type("label:Terminal", 'echo kept""-word junk');
      await app.keyboard.press("ctrl+w");
      await run("tail");
      await see("kept-word tail");
      expect(app.shows("label:Terminal")).toBe(true);
    });
    await step("d. a pasted block runs line by line", async () => {
      await app.paste("label:Terminal", { text: 'echo pas""ted-first\necho pas""ted-second\n' });
      await app.keyboard.press("enter");
      await see("pasted-first");
      await see("pasted-second");
    });
    await step("scrolled back, earlier lines are there again", async () => {
      // Far more than a tab shows: the list also builds the lines just outside the view.
      await run('seq 1 400 | sed s/^/row-/');
      await see("row-400");
      expect(lines()).not.toContain("row-2");
      await app.wheel("label:Terminal", { y: -50_000 });
      await app.waitUntil(() => lines().includes("row-2"), slow);
      expect(lines()).not.toContain("row-400");
      await app.wheel("label:Terminal", { y: 50_000 });
      await app.waitUntil(() => lines().includes("row-400"), slow);
    });
    await step("a drag selects, and a press lets go", async () => {
      await app.drag("label:Terminal", { x: 120, y: 60 });
      await app.press("label:Terminal");
      await run('echo still""-here');
      await see("still-here");
    });
    await step("e. after a lost connection the screen is back, once", async () => {
      await run("clear");
      await run('echo bef""ore-cut');
      await see("before-cut");
      await run('mkfifo gate; echo wai""ting; cat gate; echo aft""er-cut');
      // Cut only once the shell has the whole line: input lost on the way is never sent again.
      await see("waiting");
      ask("offline");
      await see("Reconnecting");
      ask("missed-output");
      await see("after-cut");
      await see("printed-while-away");
      await app.waitUntil(() => !shown().includes("Reconnecting"), slow);
      expect(times("before-cut")).toBe(1);
      expect(times("printed-while-away")).toBe(1);
      expect(times("after-cut")).toBe(1);
    });
    await step("f. a second terminal, and the first comes back once", async () => {
      await app.press("label:New tab");
      await app.press("text:Terminal");
      await app.waitUntil(() => !shown().includes("before-cut"), slow);
      await run('echo sec""ond-shell');
      await see("second-shell");
      expect(tabs()).toBe(2);
      await app.press("text:Terminal 1 >> nth=0");
      await see("before-cut");
      expect(times("before-cut")).toBe(1);
      expect(times("second-shell")).toBe(0);
    });
    await step("g. exit ends the terminal and its tab", async () => {
      await run("exit");
      await app.waitUntil(() => tabs() === 1, slow);
      await see("second-shell");
    });
    await step("h. closing asks first, then ends the shell", async () => {
      app.onDialog(() => "Close");
      await app.press("label:/^Close Terminal \\d/");
      await app.waitUntil(() => app.dialogs().length > 0, slow);
      expect(app.dialogs()[0]).toMatchObject({ title: "Close terminal?" });
      await app.waitUntil(() => tabs() === 0, slow);
    });
  }, 180_000);
});
