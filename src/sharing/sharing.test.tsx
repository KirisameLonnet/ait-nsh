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
    await app.openWithUrl("ait://test/switchAccount");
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

  test("Item 2: host heartbeats do not reload the sheet or wipe drafts", async () => {
    const { app, log } = await start("seeded", "sheet");
    await app.waitFor("Generate invitation link");
    await app.type("label:Email or username", "draft@example.com");

    const loads = () => log().split("listShares").length - 1;
    const before = loads();
    await app.openWithUrl("ait://test/heartbeat");
    await app.openWithUrl("ait://test/heartbeat");
    expect(loads()).toBe(before);
    expect(app.value("label:Email or username")).toBe("draft@example.com");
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
    await app.openWithUrl("ait://test/heartbeat");
    expect(app.shows("text:Check status")).toBe(true);

    // Check status while load fails keeps the lock active.
    await app.openWithUrl("ait://test/failLoad");
    await app.press("text:Check status");
    await app.waitFor("text:Check status");

    // Once host recovers and Check status succeeds, warning clears.
    await app.openWithUrl("ait://test/recover");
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
    await invite.app.waitFor("The request did not complete, so the invitation may or may not have been issued. Check status before creating another link.");
    await invite.app.waitFor("text:Check status");
    invite.app.dispose();
  });

  test("Item 6: confirming stop after the share disappeared never creates a new share", async () => {
    const { app, log } = await start("seeded", "sheet");
    await app.waitFor("Generate invitation link");
    await app.openWithUrl("ait://test/staleOnConfirm");
    app.onDialog(() => "Stop sharing");
    await app.press("label:Share with people");
    await app.waitFor(
      "text:Could not stop sharing: Sharing settings changed. Check status and try again.",
    );
    expect(log()).not.toContain("setShare");
    expect(log()).not.toContain("removeShare");
    app.dispose();
  });

  test("Item 3: an offline Host or a failed re-read keeps write controls locked", async () => {
    const { app, logged } = await start("seeded", "sheet");
    await app.waitFor("Generate invitation link");
    expect(app.enabled("label:Share with people")).toBe(true);
    await app.openWithUrl("ait://test/goOffline");
    await app.waitFor("This Host is unavailable. Connect to it to manage sharing.");
    expect(app.enabled("label:Share with people")).toBe(false);

    await app.openWithUrl("ait://test/failLoad");
    await app.openWithUrl("ait://test/goOnline");
    await app.waitUntil(() => app.texts().some((t) => t.startsWith("Could not load sharing")));
    await logged("listShares");
    expect(app.enabled("label:Share with people")).toBe(false);
    app.dispose();
  });

  test("Item 8: a lost invitation stays locked until the share is read again", async () => {
    const { app } = await start("inviteOffline", "sheet");
    await app.waitFor("Core Team");
    await app.press("label:Share with people");
    await app.waitFor("Generate invitation link");
    await app.type("label:Email or username", "bob@example.com");
    await app.press("text:Generate invitation link");
    await app.waitFor("text:Check status");

    await app.openWithUrl("ait://test/failLoad");
    await app.press("text:Check status");
    expect(app.shows("text:Check status")).toBe(true);
    expect(app.enabled("text:Generate invitation link")).toBe(false);

    await app.openWithUrl("ait://test/recover");
    await app.press("text:Check status");
    await app.waitUntil(() => !app.shows("text:Check status"));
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
    await app.waitFor("Submitter");
    // Bob's badge and the role select of the outgoing share; a guess for Unknown Host would be a third.
    expect(app.texts("text:Viewer").length).toBe(2);

    // Item 4: hiding a shared host persists key with [center, accountId, hostId] and hides from visibleHosts.
    expect(app.texts("label:visible-hosts").join("")).toContain("Bob's Studio");
    app.onDialog(() => "Hide host");
    await app.press("label:Show Bob's Studio in Hosts");
    await logged('\\"https://hub.ait-app.com/api\\",\\"acct-1\\",\\"shared:s2\\"');
    await app.waitUntil(() => !app.texts("label:visible-hosts").join("").includes("Bob's Studio"));

    // Switching account makes Bob's Studio visible again for acct-2.
    await app.openWithUrl("ait://test/switchAccount");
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
    const offline = await start("offline", "page");
    await offline.app.waitFor("Status unknown");
    expect(offline.app.shows("You are not sharing anything")).toBe(false);
    // Item 5: without a handshake the read-only hold of the core is not shown as a role.
    expect(offline.app.shows("text:Viewer")).toBe(false);
    offline.app.dispose();

    const { app, log } = await start("seeded", "page");
    await app.waitFor("Main Workspace");
    const beforeLoads = log().split("listShares").length - 1;
    await app.openWithUrl("ait://test/heartbeat");
    await app.openWithUrl("ait://test/heartbeat");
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
    await rules.app.waitFor("Shared access");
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

    await ready.app.press("label:Emerald");
    await ready.logged('ait.hostAppearance={"s1":{"color":"emerald","badgeDisplay":null}}');

    await ready.app.press("label:Host badge, Name");
    await ready.app.press("text:Icon");
    await ready.logged('ait.hostAppearance={"s1":{"color":"emerald","badgeDisplay":"icon"}}');
    await ready.app.waitFor("Preview");

    await ready.app.press("label:Host badge, Icon");
    await ready.app.press("text:Hidden");
    await ready.logged('ait.hostAppearance={"s1":{"color":"emerald","badgeDisplay":"hidden"}}');
    expect(ready.app.shows("text:Preview")).toBe(false);
    expect(ready.app.shows("text:Example workspace")).toBe(false);
    ready.app.dispose();

    const failing = await start("storageFail", "appearance");
    await failing.app.waitFor("Example workspace");
    await failing.app.press("label:Sky");
    await failing.app.waitFor("Unable to save changes.");
    failing.app.dispose();
  });
});

/** Looks a command up the way a pointer does: the sidebar's Search row, then the palette. */
async function findCommand(app: Awaited<ReturnType<typeof open>>, title: string) {
  await app.press("text:Search");
  await app.waitFor("label:Command center");
  await app.type("Search files and commands", title);
  // The list has followed the query once a command it does not match is gone.
  await app.waitUntil(() => app.count("text:Toggle settings") === 0);
}

describe("Item 10 & 11: Share entries in the shell", () => {
  const shell = () => open("entries.fixture.tsx", { width: 1360, height: 860, platform: "linux" });
  const offered = (app: Awaited<ReturnType<typeof shell>>) =>
    (app.menu() ?? []).some((entry) => JSON.stringify(entry).includes("Share…")) ||
    app.shows("text:Share…");

  test("an owner can share a project, a workspace and a session", async () => {
    const app = await shell();
    await app.press("label:Project actions for ait-nsh");
    expect(offered(app)).toBe(true);
    await app.press("text:Share…");
    await app.waitFor("Share ait-nsh");
    app.dispose();

    const session = await shell();
    await findCommand(session, "Share agent");
    expect(session.count("text:No results")).toBe(0);
    session.dispose();

    const rows = await shell();
    await rows.rightClick("text:NSH UI Foundation >> nth=0");
    expect(offered(rows)).toBe(true);
    rows.dispose();
  });

  test("a guest is offered none of them", async () => {
    const app = await shell();
    await app.press("text:become guest");
    await app.press("label:Project actions for ait-nsh");
    expect(app.shows("text:Open project settings")).toBe(true);
    expect(offered(app)).toBe(false);
    app.dispose();

    const session = await shell();
    await session.press("text:become guest");
    await findCommand(session, "Share agent");
    await session.waitFor("text:No results");
    session.dispose();

    const rows = await shell();
    await rows.press("text:become guest");
    await rows.rightClick("text:NSH UI Foundation >> nth=0");
    expect(offered(rows)).toBe(false);
    rows.dispose();
  });
});

describe("writes a guest is not granted are not in the menus", () => {
  test("pin, labels, removal and new workspaces", async () => {
    const menuOf = async (guest: boolean, open_: (app: Awaited<ReturnType<typeof open>>) => Promise<void>) => {
      const app = await open("entries.fixture.tsx", { width: 1360, height: 860, platform: "linux" });
      if (guest) await app.press("text:become guest");
      await open_(app);
      const plus = app.count("label:Create a new workspace for ait-nsh") > 0 ? "\nproject plus" : "";
      const listed = JSON.stringify(app.menu() ?? []) + app.texts().join("\n") + plus;
      app.dispose();
      return listed;
    };
    const workspace = (app: Awaited<ReturnType<typeof open>>) => app.rightClick("text:NSH UI Foundation >> nth=0");
    const project = (app: Awaited<ReturnType<typeof open>>) => app.press("label:Project actions for ait-nsh");

    const ownerRow = await menuOf(false, workspace);
    const guestRow = await menuOf(true, workspace);
    const owner = ownerRow + (await menuOf(false, project));
    const guest = guestRow + (await menuOf(true, project));
    for (const entry of ["Labels", "Mark as", "project plus", "Remove project"]) {
      expect([entry, owner.includes(entry)]).toEqual([entry, true]);
      expect([entry, guest.includes(entry)]).toEqual([entry, false]);
    }
    // Pinning a project is the reader's own view; pinning a workspace writes to the Host.
    expect(/^(Pin to top|Unpin)$/m.test(ownerRow)).toBe(true);
    expect(/^(Pin to top|Unpin)$/m.test(guestRow)).toBe(false);
  });
});

describe("incoming shares", () => {
  test("the task inbox is offered only to a submitter on a wider share", async () => {
    const { app } = await start("seeded", "page");
    await app.waitFor("label:Tasks for Carol's Lab");
    expect(app.shows("label:Tasks for Bob's Studio")).toBe(false);
    expect(app.shows("label:Tasks for Unknown Host")).toBe(false);
    expect(app.shows("label:Tasks for Dan's Mac")).toBe(false);
    app.dispose();
  });

  test("a custom role is named Custom, never Viewer", async () => {
    const { app } = await start("customRole", "page");
    await app.waitFor("Bob's Studio");
    expect(app.shows("text:Custom")).toBe(true);
    // Dan's viewer badge and the role select of the outgoing share.
    expect(app.texts("text:Viewer").length).toBe(2);
    app.dispose();
  });

  test("a Host cannot be hidden before the account ID is known", async () => {
    const { app } = await start("seeded", "page");
    await app.waitFor("Bob's Studio");
    expect(app.enabled("label:Show Bob's Studio in Hosts")).toBe(true);
    await app.openWithUrl("ait://test/accountUnknown");
    await app.waitUntil(() => !app.enabled("label:Show Bob's Studio in Hosts"));
    app.dispose();
  });

  test("a shared session shows its messages, older pages and sends a reply", async () => {
    const { app, log, logged } = await start("seeded", "page");
    await app.press("label:Open Fix the build");
    await app.waitFor("A missing file.");
    expect(app.shows("text:hidden tool output")).toBe(false);
    expect(app.shows("text:Owner")).toBe(true);
    await app.press("text:Load older");
    await app.waitFor("An older question");
    await app.type("label:Message", "/compact");
    expect(app.enabled("text:Send")).toBe(false);
    await app.clear("label:Message");
    await app.type("label:Message", "Try again");
    await app.press("text:Send");
    await logged("sendShared agent-7 Try again ");
    expect(log()).toContain("sharedTimeline agent-7 before=5");
    app.dispose();
  });

  test("a viewer's shared session is read-only", async () => {
    const { app } = await start("customRole", "page");
    await app.press("label:Open Fix the build");
    await app.waitFor("A missing file.");
    expect(app.shows("text:Read-only")).toBe(true);
    expect(app.shows("label:Message")).toBe(false);
    app.dispose();
  });
});

describe("an open share stays current", () => {
  const openSession = async () => {
    const opened = await start("seeded", "page");
    await opened.app.press("label:Open Fix the build");
    await opened.app.waitFor("A missing file.");
    return opened;
  };

  test("a role taken away makes the session read-only at once", async () => {
    const { app } = await openSession();
    await app.openWithUrl("ait://test/demoteDan");
    await app.waitFor("Read-only");
    expect(app.shows("label:Message")).toBe(false);
    app.dispose();
  });

  test("a stopped share takes its messages away", async () => {
    const { app } = await openSession();
    await app.openWithUrl("ait://test/revokeDan");
    await app.waitFor("This share is no longer available.");
    expect(app.shows("text:A missing file.")).toBe(false);
    app.dispose();
  });

  test("a message of unknown outcome keeps its id after leaving and coming back", async () => {
    const { app, log, logged } = await openSession();
    await app.openWithUrl("ait://test/sendLost");
    await app.type("label:Message", "Try again");
    await app.press("text:Send");
    await app.waitUntil(() => app.texts().some((t) => t.includes("may not have been sent")));
    await app.press("text:Back");
    await app.press("label:Open Fix the build");
    await app.waitFor("A missing file.");
    await app.openWithUrl("ait://test/sendWorks");
    await app.press("text:Send");
    await logged("sendShared");
    const ids = [...log().matchAll(/sendShared agent-7 Try again (\S{36})/g)].map((found) => found[1]);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    app.dispose();
  });

  test("a refused message is said to be refused", async () => {
    const { app } = await openSession();
    await app.openWithUrl("ait://test/sendRefused");
    await app.type("label:Message", "Try again");
    await app.press("text:Send");
    await app.waitUntil(() => app.texts().some((t) => t.startsWith("The Host refused the message.")));
    expect(app.texts().some((t) => t.includes("may not have been sent"))).toBe(false);
    app.dispose();
  });
});

describe("a share stopped elsewhere", () => {
  const collaborator = async (app: Awaited<ReturnType<typeof start>>["app"], label: string) => {
    await app.press(`label:${label}`);
    await app.press("text:Collaborator");
    await app.waitUntil(() => app.texts().some((t) => t.includes("stopped elsewhere")));
  };

  test("is not created again by a role change in the sheet", async () => {
    const { app, log } = await start("seeded", "sheet");
    await app.waitFor("Generate invitation link");
    await app.openWithUrl("ait://test/clearShares");
    await collaborator(app, "Direct share permission");
    expect(log()).not.toContain("setShare");
    app.dispose();
  });

  test("is not created again by a role change on the Shared page", async () => {
    const { app, log } = await start("seeded", "page");
    await app.waitFor("Main Workspace");
    await app.openWithUrl("ait://test/clearShares");
    await collaborator(app, "Permission for Main Workspace");
    expect(log()).not.toContain("setShare");
    app.dispose();
  });
});

describe("a role change writes what the Host lists now", () => {
  for (const [view, control, shown] of [
    ["page", "Permission for Main Workspace", "Main Workspace"],
    ["sheet", "Permission for Core Team", "Core Team"],
  ] as const) {
    test(`a recipient removed elsewhere stays removed (${view})`, async () => {
      const { app, log, logged } = await start("grouped", view);
      await app.waitFor(shown);
      await app.openWithUrl("ait://test/dropRecipient");
      await app.press(`label:${control}`);
      await app.press("text:Collaborator");
      await logged("setShare");
      expect(log()).toContain("collaborator recipients=u-a");
      expect(log()).not.toContain("u-b");
      app.dispose();
    });
  }
});

describe("the share count of a Host", () => {
  test("is the number the Host lists, and absent when unread", async () => {
    const read = await start("seeded", "hostConnections");
    await read.app.waitFor("1 shared");
    read.app.dispose();

    const unread = await start("unsupported", "hostConnections");
    await unread.app.waitFor("Host sharing");
    expect(unread.app.texts().some((t) => t.endsWith(" shared"))).toBe(false);
    unread.app.dispose();
  });
});

describe("Share entries send the Host's own keys", () => {
  const shell = () => open("entries.fixture.tsx", { width: 1360, height: 860, platform: "linux" });
  const sentKey = async (app: Awaited<ReturnType<typeof shell>>) => {
    await app.waitFor("label:Share with people");
    await app.press("label:Share with people");
    await app.waitUntil(() => app.texts("label:sent").join("").includes("share.set.request"));
    return app.texts("label:sent").join("");
  };

  test("project, whose id contains slashes", async () => {
    const app = await shell();
    await app.press("label:Project actions for ait-nsh");
    await app.press("text:Share…");
    // The Host already lists the project's direct share: it is shown as on.
    await app.waitFor("Shared");
    await app.press("label:Core Team");
    await app.waitUntil(() => app.texts("label:sent").join("").includes("share.set.request"));
    expect(app.texts("label:sent").join("")).toContain(
      '"resourceKind":"project","resourceKey":"remote:github.com/acme/repo"',
    );
    app.dispose();
  });

  test("workspace", async () => {
    const app = await shell();
    await app.rightClick("text:NSH UI Foundation >> nth=0");
    await app.press("text:Share…");
    expect(await sentKey(app)).toContain('"resourceKind":"workspace","resourceKey":"wks-foundation"');
    app.dispose();
  });

  test("session", async () => {
    const app = await shell();
    await findCommand(app, "Share agent");
    await app.press("text:Share agent");
    expect(await sentKey(app)).toContain('"resourceKind":"agent","resourceKey":"agent-foundation"');
    app.dispose();
  });
});
