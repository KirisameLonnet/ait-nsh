import { describe, expect, test } from "nsh/test";

import { start } from "./test-support";

describe("access rules", () => {
  test("shows the Host's rules, adds one and removes it", async () => {
    const { app, log, logged } = await start("ready", "access-rules");
    await app.waitFor("Demo project");
    // Nothing is made up: a Host without rules lists none.
    expect(app.shows("label:Remove · All guests can’t write in all shares")).toBe(false);
    await app.press("text:Add rule");
    await app.waitFor("text:Save rule");
    await app.press("text:Save rule");
    await logged("rules [");
    expect(log()).toContain('"subject":"everyone"');
    expect(log()).toContain('"operation":"write"');
    expect(log()).toContain('"shareId":null');
    expect(log()).toContain('"when":"night"');
    expect(log()).toContain('"allow":false');
    await app.waitFor("All guests can’t write in all shares");
    await app.press("label:Remove · All guests can’t write in all shares");
    await logged("rules []");
    await app.waitUntil(() => !app.shows("All guests can’t write in all shares"));
    app.dispose();
  });

  test("offline and unreadable Hosts say so", async () => {
    const offline = await start("offline", "access-rules");
    await offline.app.waitFor("This Host is unavailable. Connect to it to manage sharing.");
    offline.app.dispose();
    const unreadable = await start("unreadable", "access-rules");
    await unreadable.app.waitFor("Could not load sharing settings. the Host refused the read");
    unreadable.app.dispose();
  });

  test("a refused change says why and lists no new rule; a lost one is unknown and sent once", async () => {
    const refused = await start("refused", "access-rules");
    await refused.app.waitFor("Demo project");
    await refused.app.press("text:Add rule");
    await refused.app.waitFor("text:Save rule");
    await refused.app.press("text:Save rule");
    await refused.app.waitFor("Could not update sharing: disk is full");
    expect(refused.app.shows("All guests can’t write in all shares")).toBe(false);
    refused.app.dispose();

    const lost = await start("lost", "access-rules");
    await lost.app.waitFor("Demo project");
    await lost.app.press("text:Add rule");
    await lost.app.waitFor("text:Save rule");
    await lost.app.press("text:Save rule");
    await lost.logged("rules [");
    await lost.app.waitFor("text:Reload");
    expect(lost.log().split("rules [").length).toBe(2);
    await lost.app.press("text:Reload");
    await lost.app.waitUntil(() => !lost.app.shows("text:Reload"));
    lost.app.dispose();
  });

  test("restores Edit in Shared entry and shows custom and legacy full access warnings directly", async () => {
    const { app, logged } = await start("legacyCustom", "access-rules");
    await app.waitFor("Legacy node");
    await app.waitFor("Custom project");
    expect(app.shows("Global rules can only restrict custom permissions.")).toBe(true);
    expect(
      app
        .texts()
        .some(
          (text) =>
            text.includes("Guests with legacy full Host access can still update, restart or stop the service.") &&
            text.includes("Read and write rules do not restrict these three actions."),
        ),
    ).toBe(true);

    await app.press("label:Sharing actions");
    await app.waitFor("label:Edit in Shared");
    await app.press("label:Edit in Shared");
    await logged('openSettings "sharing" "s1"');
    app.dispose();
  });
});
