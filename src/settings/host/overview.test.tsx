import { describe, expect, test } from "nsh/test";

import { start } from "./test-support";

describe("host overview", () => {
  test("a Host restarts only after the user agrees", async () => {
    const { app, log, logged } = await start("ready", "host");
    await app.press("label:Restart daemon");
    await app.waitUntil(() => app.dialogs().length === 1);
    expect(log().includes("restart")).toBe(false);
    app.onDialog(() => "Restart");
    await app.press("label:Restart daemon");
    await logged("restart");
    await app.waitFor("Restarting...");
    app.dispose();
  });

  test("the built-in daemon card shows only where there is an aitd to run", async () => {
    const without = await start("ready", "host");
    await without.app.waitFor("label:Restart daemon");
    expect(without.app.texts()).not.toContain("Manage built-in daemon");
    without.app.dispose();

    const bundled = await start("ready", null);
    await bundled.app.press("text:bundle aitd");
    await bundled.app.press("text:page host");
    await bundled.app.waitFor("Manage built-in daemon");
    bundled.app.dispose();
  });
});
