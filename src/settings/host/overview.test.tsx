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
});
