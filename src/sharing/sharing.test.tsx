import { describe, expect, test } from "nsh/test";
import { open } from "nsh/test";

const OPEN = { width: 900, height: 1800, platform: "linux" } as const;

async function start(scenario: string, view: string) {
  const app = await open("sharing.fixture.tsx", OPEN);
  await app.press(`text:scenario ${scenario}`);
  await app.press(`text:view ${view}`);
  const log = () => app.texts("label:log").join("\n");
  const logged = (text: string) => app.waitUntil(() => log().includes(text));
  return { app, log, logged };
}

describe("ShareResourceSheet", () => {
  test("creates a direct share, generates an invitation link, and requires confirmation to stop", async () => {
    const { app, log, logged } = await start("ready", "sheet");
    await app.waitFor("Core Team");
    await app.press("label:Share with people");
    await logged("setShare people viewer");
    await app.waitFor("Generate invitation link");

    await app.type("label:Email or username", "bob@example.com");
    await app.press("text:Generate invitation link");
    await logged("createInvitation");
    await app.waitFor(`text:https://hub.ait-app.com/dash/share-invite#${"b".repeat(64)}`);

    await app.press("label:Copy link");
    await app.waitFor("Copied");

    // Cancelling the confirmation does not stop sharing.
    app.onDialog(() => "Cancel");
    await app.press("label:Share with people");
    await app.waitUntil(() => app.dialogs().some((d) => d.title === "Stop sharing?"));
    expect(log()).not.toContain("removeShare");

    // Confirming stops sharing.
    app.onDialog(() => "Stop sharing");
    await app.press("label:Share with people");
    await logged("removeShare people");
    app.dispose();
  });

  test("offline, guest, and unsupported states explain why sharing is unavailable", async () => {
    const offline = await start("offline", "sheet");
    await offline.app.waitFor("This Host is unavailable. Connect to it to manage sharing.");
    offline.app.dispose();

    const guest = await start("guest", "sheet");
    await guest.app.waitFor(
      "Only the node owner can manage sharing. Resources shared with you cannot be shared again.",
    );
    guest.app.dispose();

    const unsupported = await start("unsupported", "sheet");
    await unsupported.app.waitFor(
      "This node does not support sharing management. Update the node and try again.",
    );
    unsupported.app.dispose();
  });

  test("lost write shows Check status and never resends automatically", async () => {
    const { app, log, logged } = await start("lost", "sheet");
    await app.waitFor("Core Team");
    await app.press("label:Share with people");
    await logged("setShare people viewer");
    await app.waitFor("text:Check status");
    expect(log().split("setShare people viewer").length).toBe(2);
    await app.press("text:Check status");
    await app.waitUntil(() => !app.shows("text:Check status"));
    app.dispose();
  });
});

describe("SharedWithMePage", () => {
  test("shows viewer-only incoming hosts, outgoing shares, and validates invitation links", async () => {
    const { app, log, logged } = await start("seeded", "page");
    await app.waitFor("Bob's Studio");
    await app.waitFor("Viewer");
    await app.waitFor("Main Workspace");

    // Invitation link preview validates URL without faking acceptance or role.
    const viewerCountBefore = app.texts("text:Viewer").length;
    await app.type(
      "label:Invitation link or code",
      `https://hub.ait-app.com/dash/share-invite#${"c".repeat(64)}`,
    );
    await app.waitFor("hub.ait-app.com · Token cccccccc… · Sign in on the web to accept.");
    expect(app.texts("text:Viewer").length).toBe(viewerCountBefore);

    // Read-only incoming host has no outgoing share controls.
    expect(app.texts("label:Stop sharing").length).toBe(1);

    // Hiding a shared host requires confirmation and persists to Storage.
    app.onDialog(() => "Cancel");
    await app.press("label:Show Bob's Studio in Hosts");
    await app.waitUntil(() => app.dialogs().some((d) => d.title === "Hide shared host?"));
    expect(log()).not.toContain("ait.sharedHostPrefs");
    app.onDialog(() => "Hide host");
    await app.press("label:Show Bob's Studio in Hosts");
    await logged("ait.sharedHostPrefs");

    // Stopping an outgoing share requires confirmation.
    app.onDialog(() => "Cancel");
    await app.press("label:Stop sharing");
    await app.waitUntil(() => app.dialogs().some((d) => d.title === "Stop sharing?"));
    expect(log()).not.toContain("removeShare");
    app.onDialog(() => "Stop sharing");
    await app.press("label:Stop sharing");
    await logged("removeShare people");
    app.dispose();
  });
});

describe("AppearanceCard", () => {
  test("persists color and badge display, renders live preview, and handles storage failures", async () => {
    const ready = await start("ready", "appearance");
    await ready.app.waitFor("Example workspace");
    await ready.app.waitFor("Owner Mac");

    await ready.app.press("label:Color, Default");
    await ready.app.press("text:Emerald");
    await ready.logged('ait.hostAppearance={"s1":{"color":"emerald","badgeDisplay":null}}');

    await ready.app.press("label:Host badge, Name");
    await ready.app.press("text:Icon");
    await ready.logged('ait.hostAppearance={"s1":{"color":"emerald","badgeDisplay":"icon"}}');
    ready.app.dispose();

    const failing = await start("storageFail", "appearance");
    await failing.app.waitFor("Example workspace");
    await failing.app.press("label:Color, Default");
    await failing.app.press("text:Sky");
    await failing.app.waitFor("Unable to save changes.");
    failing.app.dispose();
  });
});
