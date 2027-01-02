// Run by `node scripts/e2e.mjs adopt`: a daemon already holds the app's data directory.

import { open, test } from "nsh/test";

test(
  "adopts a running daemon and leaves it alone",
  async () => {
    const ask = (request: string) => console.log(`@@${request}`);
    const app = await open("../App.tsx", { width: 1360, height: 2400, platform: "linux" });
    const slow = { timeout: 40_000 };
    const shown = () => app.texts().join("\n");
    const see = (text: string) => app.waitUntil(() => shown().includes(text), slow);
    try {
      await app.waitFor("This computer", slow);
      ask("seed-local");
      await app.waitFor("Local space", slow);
      await app.press("Local space");
      await app.press("label:Settings");
      await app.waitFor("Overview", slow);
      await app.press("Overview");
      await see("Attached to an existing daemon");
      ask(`daemon-pid ${shown().match(/PID (\d+)/)?.[1]}`);
      app.onDialog(() => "Stop daemon");
      await app.press("label:Stop daemon");
      await see("will not be stopped");
      await see("Running · PID");
    } catch (error) {
      console.log(JSON.stringify(app.texts()));
      throw error;
    }
  },
  120_000,
);
