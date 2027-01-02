import { describe, expect, test } from "nsh/test";

import { start } from "./test-support";

describe("agents", () => {
  test("switches and the system prompt write the Host's configuration", async () => {
    const { app, log, logged } = await start("ready", "agents");
    await app.waitFor("Enable Ait tools");
    // Not in this Host's configuration, so not offered.
    expect(app.shows("Suggest a follow-up prompt")).toBe(false);
    await app.press("label:Let agents on your other hosts use this host");
    await logged('patch {"mcp":{"acceptPeers":true}}');
    await app.press("label:Enable browser tools");
    await logged('patch {"browserTools":{"enabled":true}}');
    await app.press("label:Edit system prompt");
    await app.clear("label:Append system prompt");
    await app.type("label:Append system prompt", "Be brief.");
    await app.press("text:Save");
    await logged('patch {"appendSystemPrompt":"Be brief."}');
    expect(log().split("patch ").length).toBe(4);
    app.dispose();
  });

  test("a new latency sample does not read the configuration again", async () => {
    const { app, log } = await start("ready", "agents");
    await app.waitFor("Enable Ait tools");
    await app.press("text:sample hosts");
    await app.press("text:sample hosts");
    await app.waitFor("Enable Ait tools");
    expect(log().split("read config").length).toBe(2);
    app.dispose();
  });

  test("offline, unreadable, refused and lost each say so", async () => {
    const offline = await start("offline", "agents");
    await offline.app.waitFor("Connect to this host to manage agents");
    offline.app.dispose();
    const unreadable = await start("unreadable", "agents");
    await unreadable.app.waitFor("the Host refused the read");
    await unreadable.app.waitFor("text:Retry");
    unreadable.app.dispose();
    const refused = await start("refused", "agents");
    await refused.app.waitFor("Enable Ait tools");
    await refused.app.press("label:Enable browser tools");
    await refused.app.waitFor("Unable to save: disk is full");
    expect(refused.app.shows("text:Reload")).toBe(false);
    refused.app.dispose();
    const lost = await start("lost", "agents");
    await lost.app.waitFor("Enable Ait tools");
    await lost.app.press("label:Enable browser tools");
    await lost.app.waitFor("text:Reload");
    expect(lost.log().split("patch ").length).toBe(2);
    lost.app.dispose();
  });
});

describe("workspaces and metadata", () => {
  test("auto-archive writes, and manual metadata selection saves only once a model is chosen", async () => {
    const { app, log, logged } = await start("ready", "workspaces");
    await app.press("label:Archive merged PR workspaces");
    await logged('patch {"autoArchiveAfterMerge":true}');
    await app.press("text:page metadata");
    await app.waitFor("Ait picks a fast available model");
    await app.press("text:Manual");
    await app.waitFor("If it is unavailable, Ait falls back to another available model");
    expect(log().includes("metadataGeneration")).toBe(false);
    await app.press("text:Automatic");
    await logged('patch {"metadataGeneration":{"providers":[]}}');
    app.dispose();
  });
});

describe("terminal profiles", () => {
  test("adds, reorders and removes, keeping what it does not edit", async () => {
    const { app, log, logged } = await start("ready", "terminals");
    await app.waitFor("sh -l");
    await app.press("text:Add terminal profile");
    await app.press("text:Save");
    await app.waitFor("Name is required");
    await app.type("label:Profile name", "Three");
    await app.type("label:Profile command", "zsh");
    await app.type("label:Profile arguments", "-i  -l");
    await app.press("text:Save");
    await logged('"name":"Three","command":"zsh","args":["-i","-l"]');
    expect(log()).toContain('"icon":"claude"');
    await app.waitFor("zsh -i -l");
    await app.waitUntil(() => !app.shows("label:Profile name"));
    await app.press("label:Actions for One");
    await app.press("label:Move down One");
    await logged('patch {"terminalProfiles":[{"id":"two"');
    // The removal waits for the user's answer.
    app.onDialog(() => "Remove");
    await app.press("label:Actions for Two");
    await app.press("label:Remove Two");
    await app.waitUntil(() => !app.shows("text:Two"));
    expect(app.dialogs()[0]).toMatchObject({ title: "Remove profile?", message: 'Remove "Two"?' });
    app.dispose();
  });
});
