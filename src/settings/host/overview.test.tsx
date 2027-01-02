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

  test("switching serverId rebuilds overview page and resets in-progress host edit", async () => {
    const { app } = await start("ready", "host");
    await app.waitFor("Host One");
    await app.press("label:Edit label");
    await app.waitFor("Save name");
    await app.press("text:switch host");
    await app.waitFor("Host Two");
    expect(app.texts()).not.toContain("Save name");
    app.dispose();
  });

  test("ConnectionsPage remove confirmation stays bound to the host it opened on", async () => {
    const { app, logged } = await start("ready", null);
    // On `s2`: `s1` is this computer's daemon, which is removed differently.
    await app.press("text:switch host");
    await app.press("text:direct connections");
    await app.waitFor("Remove host");
    // The page moves to `s1` while it asks.
    await app.press("text:switch on confirm");
    app.onDialog(() => "Remove Host");
    await app.press("text:Remove");
    await app.waitFor("Remove localhost connection");
    await logged('removeHost "s2"');
    app.dispose();
  });

  test("ConnectionsPage updates shared count badge cleanly when switching hosts", async () => {
    const { app } = await start("ready", null);
    await app.press("text:direct connections");
    await app.waitFor("1 shared");
    await app.press("text:switch host");
    await app.waitUntil(() => !app.texts().includes("1 shared"));
    await app.press("text:switch host");
    await app.waitFor("1 shared");
    app.dispose();
  });
});
