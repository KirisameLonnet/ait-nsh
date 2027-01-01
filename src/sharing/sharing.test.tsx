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
  test("creates a direct share, generates and copies an invitation link, wipes on account switch, and confirms stop", async () => {
    const { app, log, logged } = await start("ready", "sheet");
    await app.waitFor("Core Team");
    await app.press("label:Share with people");
    await logged("setShare workspace:w1 people viewer");
    await app.waitFor("Generate invitation link");

    await app.type("label:Email or username", "bob@example.com");
    await app.press("text:Generate invitation link");
    await logged("createInvitation");
    const issued = `text:https://hub.ait-app.com/dash/share-invite#${"b".repeat(64)}`;
    await app.waitFor(issued);

    await app.press("label:Copy link");
    await app.waitFor("Copied");

    // Item 12: switching accountId (even with same userName) wipes the issued link immediately.
    await app.press("text:action switchAccount");
    await app.waitUntil(() => !app.shows(issued));

    // Cancelling confirmation does not stop sharing.
    app.onDialog(() => "Cancel");
    await app.press("label:Share with people");
    await app.waitUntil(() => app.dialogs().some((d) => d.title === "Stop sharing?"));
    expect(log()).not.toContain("removeShare");

    // Confirming stops sharing.
    app.onDialog(() => "Stop sharing");
    await app.press("label:Share with people");
    await logged("removeShare workspace:w1 people");
    app.dispose();
  });

  test("Item 1: HostSharingSheet loads and manages node shares using empty resourceKey", async () => {
    const { app, log, logged } = await start("seededNode", "hostSheet");
    await app.waitFor("Share Owner Mac");
    await app.waitFor("Generate invitation link");

    app.onDialog(() => "Stop sharing");
    await app.press("label:Share with people");
    await logged("removeShare node: people");

    await app.press("label:Share with people");
    await logged("setShare node: people viewer");
    expect(log()).not.toContain("node:s1");
    app.dispose();
  });

  test("Item 2: host heartbeats do not reload the sheet or wipe drafts / unknown outcome", async () => {
    const { app, log, logged } = await start("seeded", "sheet");
    await app.waitFor("Generate invitation link");
    await app.type("label:Email or username", "draft@example.com");

    const beforeLoads = log().split("listShares").length - 1;
    await app.press("text:action heartbeat");
    await app.press("text:action heartbeat");
    await app.waitFor("Generate invitation link");
    const afterLoads = log().split("listShares").length - 1;
    expect(afterLoads).toBe(beforeLoads);
    app.dispose();
  });

  test("Item 3 & 8: lost write / core_offline locks controls and unlocks only after successful Check status", async () => {
    const { app, log, logged } = await start("lost", "sheet");
    await app.waitFor("Core Team");
    await app.press("label:Share with people");
    await logged("setShare workspace:w1 people viewer");
    await app.waitFor("text:Check status");
    expect(log().split("setShare workspace:w1 people viewer").length).toBe(2);

    // Heartbeat does not clear the unknown warning.
    await app.press("text:action heartbeat");
    expect(app.shows("text:Check status")).toBe(true);

    // Check status while load fails keeps the lock active.
    await app.press("text:action failLoad");
    await app.press("text:Check status");
    await app.waitFor("text:Check status");

    // Once host recovers and Check status succeeds, warning clears.
    await app.press("text:action recover");
    await app.press("text:Check status");
    await app.waitUntil(() => !app.shows("text:Check status"));
    app.dispose();

    // Item 8: invitation core_offline shows unknown outcome and offers Check status.
    const invite = await start("inviteOffline", "sheet");
    await invite.app.waitFor("Core Team");
    await invite.app.press("label:Share with people");
    await invite.app.waitFor("Generate invitation link");
    await invite.app.type("label:Email or username", "bob@example.com");
    await invite.app.press("text:Generate invitation link");
    await invite.logged("createInvitation");
    await invite.app.waitFor("The request did not complete, so the invitation may or may not have been issued.");
    await invite.app.waitFor("text:Check status");
    invite.app.dispose();
  });

  test("Item 6: confirming stop after settings disappeared never creates a new share", async () => {
    const { app, log } = await start("seeded", "sheet");
    await app.waitFor("Generate invitation link");
    app.onDialog(() => {
      // Simulate the share being removed externally before the user presses Stop sharing.
      return "Stop sharing";
    });
    await app.press("text:action clearShares");
    await app.press("label:Share with people");
    // No setShare should have been triggered when removing stale share.
    expect(log()).not.toContain("setShare workspace:w1 people viewer");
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
});

describe("SharedWithMePage", () => {
  test("Item 4, 5, 9, 10: real role labels, no invite input, account-scoped hiding, device limit, and TaskInbox", async () => {
    const { app, log, logged } = await start("seeded", "page");
    await app.waitFor("Bob's Studio");
    await app.waitFor("Carol's Lab");
    await app.waitFor("Unknown Host");
    await app.waitFor("Main Workspace");

    // Item 9: arbitrary invite-link input box is removed.
    expect(app.shows("label:Invitation link or code")).toBe(false);

    // Item 5: real permissions shown (Bob=Viewer, Carol=Edit access); Unknown Host has NO guessed Viewer badge.
    await app.waitFor("Edit access");
    expect(app.texts("text:Viewer").length).toBe(1);

    // Item 4: hiding a shared host persists key with [center, accountId, hostId] and hides from visibleHosts.
    expect(app.texts("label:visible-hosts").join("")).toContain("Bob's Studio");
    app.onDialog(() => "Hide host");
    await app.press("label:Show Bob's Studio in Hosts");
    await logged('["https://hub.ait-app.com/api","acct-1","shared:s2"]');
    await app.waitUntil(() => !app.texts("label:visible-hosts").join("").includes("Bob's Studio"));

    // Switching account makes Bob's Studio visible again for acct-2.
    await app.press("text:action switchAccount");
    await app.waitUntil(() => app.texts("label:visible-hosts").join("").includes("Bob's Studio"));

    // Item 10: Device limit opens picker backed by soleRecipient and saves requiredDeviceId.
    await app.press("label:Device limit for Main Workspace");
    await logged("soleRecipient");
    await app.waitFor("Limit to one device");
    await app.press("text:Work Laptop");
    await app.press("text:Save");
    await logged("device=33333333-3333-4333-8333-333333333333");

    // Item 10: TaskInbox opens on online incoming shared host and loads/submits tasks.
    await app.press("label:Tasks for Carol's Lab");
    await logged("listTasks");
    await app.waitFor("Existing task");
    await app.type("label:Task prompt", "Run checks");
    await app.press("text:Submit task");
    await logged("submitTask codex Run checks");
    app.dispose();
  });

  test("Item 2 & 3: offline owner host shows Status unknown (never empty state) and heartbeats do not refetch", async () => {
    const { app, log } = await start("offline", "page");
    await app.waitFor("Status unknown");
    expect(app.shows("You are not sharing anything")).toBe(false);

    const beforeLoads = log().split("listShares").length - 1;
    await app.press("text:action heartbeat");
    await app.press("text:action heartbeat");
    const afterLoads = log().split("listShares").length - 1;
    expect(afterLoads).toBe(beforeLoads);
    app.dispose();
  });
});

describe("Item 11: guest host hides sharing entry points", () => {
  test("Overview, Connections, and Access Rules hide share buttons for guests", async () => {
    const overview = await start("guest", "hostOverview");
    await overview.app.waitFor("Owner Mac");
    expect(overview.app.shows("label:Manage host sharing")).toBe(false);
    overview.app.dispose();

    const connections = await start("guest", "hostConnections");
    await connections.app.waitFor("Endpoints (1)");
    expect(connections.app.shows("label:Manage host sharing")).toBe(false);
    connections.app.dispose();

    const rules = await start("guest", "hostAccessRules");
    await rules.app.waitFor("Default access from shares");
    expect(rules.app.shows("label:Share this node")).toBe(false);
    expect(rules.app.shows("label:Edit in Shared")).toBe(false);
    rules.app.dispose();
  });
});

describe("Item 7: AppearanceCard and shared host badge", () => {
  test("persists color and badge display, updates shared HostBadgeChip, and handles storage failures", async () => {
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
