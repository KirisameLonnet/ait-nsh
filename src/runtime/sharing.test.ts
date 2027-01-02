import { describe, expect, test } from "nsh/test";

import type { AccountView } from "ait-client-core";

import type { AccountPort } from "../settings/account";
import { createMockAitStore, type HostProfile } from "@/contracts";
import { createHostAppearanceStore } from "@/hosts/appearance";
import { isReadOnly } from "@/panels/files/access";
import {
  createSharedHostPrefsStore,
  hideSharedHosts,
  isGuestHost,
  leaveHiddenHost,
  mayWrite,
  setActiveSharedAccount,
  setSharedHostPrefsStore,
  sharedHostPrefKey,
} from "@/hosts/shared-prefs";

import { isUnknownShareOutcome } from "../sharing/state";
import { createSharingPort, parseInvitationInput } from "./sharing";
import { recordingCore } from "./testing";

const SHARE_ID = "00000000-0000-4000-8000-000000000001";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const GROUP_ID = "22222222-2222-4222-8222-222222222222";
const ACCT_A = "aaaa1111-1111-4111-8111-111111111111";
const ACCT_B = "bbbb2222-2222-4222-8222-222222222222";
const TOKEN = "a".repeat(64);
const CENTER = "https://hub.ait-app.com/api";

function makeAccount(initial?: Partial<AccountView>) {
  let view: AccountView = {
    phase: "online",
    center: { kind: "global" },
    centerUrl: CENTER,
    userName: "alice",
    deviceVerified: true,
    credentialPersistenceUnavailable: false,
    error: null,
    ...initial,
  };
  let meId = ACCT_A;
  const calls: { method: string; path: string; body: unknown }[] = [];
  let onRequest: (method: string, path: string, body: unknown) => Promise<unknown> = async () => ({
    token: TOKEN,
  });
  const port: AccountPort = {
    view: () => view,
    onChange: () => () => {},
    setCenter: async () => {},
    beginLoopbackLogin: async () => ({ url: "", expiresAtMs: 0 }),
    beginLogin: async () => ({ url: "", expiresAtMs: 0 }),
    completeLogin: async () => {},
    cancelLogin: () => {},
    logout: async () => {},
    nodes: async () => [],
    removeNode: async () => {},
    request: async (method, path, body) => {
      calls.push({ method, path, body });
      if (path === "/v1/me") return { id: meId };
      return onRequest(method, path, body);
    },
  };
  return {
    port,
    calls,
    setMeId: (id: string) => {
      meId = id;
    },
    setView: (next: Partial<AccountView>) => {
      view = { ...view, ...next };
    },
    setHandler: (fn: typeof onRequest) => {
      onRequest = fn;
    },
  };
}

describe("sharing port", () => {
  test("sends exact protocol methods and fields for direct, group, and node shares", async () => {
    const { core, sent } = recordingCore();
    const account = makeAccount();
    const port = createSharingPort(core, account.port);

    await port.listShares("s1");
    await port.listGroups("s1");
    await port.setShare("s1", {
      resourceKind: "workspace",
      resourceKey: "w1",
      audience: "people",
      groupId: GROUP_ID,
      permission: "viewer",
      recipients: [USER_ID],
      displayName: "Main",
      projectName: "demo",
    });
    // Node shares must use empty resourceKey (vendor/ait/crates/model/src/share.rs:196).
    await port.setShare("s1", {
      resourceKind: "node",
      resourceKey: "",
      audience: "group",
      groupId: GROUP_ID,
      permission: "collaborator",
      recipients: [USER_ID],
    });
    await port.removeShare("s1", { resourceKind: "workspace", resourceKey: "w1" });
    await port.removeShare("s1", {
      resourceKind: "node",
      resourceKey: "",
      groupId: GROUP_ID,
    });
    await port.listTasks("s1");
    await port.submitTask("s1", { prompt: "Fix bug", provider: "codex", workspaceId: "w1" });

    expect(sent.map((one) => one.method)).toEqual([
      "share.list.request",
      "share.groups.list.request",
      "share.set.request",
      "share.set.request",
      "share.remove.request",
      "share.remove.request",
      "share.task.list.request",
      "share.task.submit.request",
    ]);

    // Direct shares omit groupId and send empty recipients (ADR-315).
    expect(sent[2]!.params).toEqual({
      resourceKind: "workspace",
      resourceKey: "w1",
      permission: "viewer",
      audience: "people",
      recipients: [],
      displayName: "Main",
      projectName: "demo",
    });
    expect("groupId" in sent[2]!.params).toBe(false);

    // Node shares send resourceKey: "" and groupId when scoped to a group.
    expect(sent[3]!.params).toEqual({
      resourceKind: "node",
      resourceKey: "",
      permission: "collaborator",
      audience: "group",
      groupId: GROUP_ID,
      recipients: [USER_ID],
    });
    expect(sent[5]!.params).toEqual({
      resourceKind: "node",
      resourceKey: "",
      groupId: GROUP_ID,
    });
  });

  test("names resources by the Host's id on the way out and by the core's key on the way in", async () => {
    const { core, sent } = recordingCore();
    const port = createSharingPort(core, makeAccount().port);
    const project = "remote:github.com/acme/repo";
    for (const resourceKey of [`s1/${project}`, project]) {
      await port.removeShare("s1", { resourceKind: "project", resourceKey });
    }
    await port.removeShare("s1", { resourceKind: "node", resourceKey: "" });
    expect(sent.map((one) => one.params.resourceKey)).toEqual([project, project, ""]);

    const listing = {
      ...core,
      host: () => ({
        implements: () => true,
        request: async () => ({
          shares: [
            { resourceKind: "project", resourceKey: project },
            { resourceKind: "node", resourceKey: "" },
          ],
          groups: [],
        }),
      }),
    } as unknown as typeof core;
    const listed = await createSharingPort(listing, makeAccount().port).listShares("s1");
    expect(listed.shares.map((one) => one.resourceKey)).toEqual([`s1/${project}`, ""]);
  });

  test("rejects non-empty resourceKey for node shares and empty key for workspace/project/agent", async () => {
    const { core, sent } = recordingCore();
    const account = makeAccount();
    const port = createSharingPort(core, account.port);

    await expect(
      port.setShare("s1", {
        resourceKind: "node",
        resourceKey: "s1",
        audience: "people",
        permission: "viewer",
      }),
    ).rejects.toThrow("empty resourceKey");
    await expect(
      port.removeShare("s1", { resourceKind: "node", resourceKey: "s1" }),
    ).rejects.toThrow("empty resourceKey");
    await expect(
      port.setShare("s1", {
        resourceKind: "workspace",
        resourceKey: "   ",
        audience: "people",
        permission: "viewer",
      }),
    ).rejects.toThrow("must not be empty");
    expect(sent.length).toBe(0);
  });

  test("createInvitation issues ADR-316 fragment link and checks stable account ID continuity", async () => {
    const { core } = recordingCore();
    const account = makeAccount();
    const port = createSharingPort(core, account.port);

    const byEmail = await port.createInvitation(`${CENTER}/`, SHARE_ID, " bob@example.com ");
    expect(byEmail).toBe(`https://hub.ait-app.com/dash/share-invite#${TOKEN}`);
    const inviteCall = account.calls.find((c) => c.path === `/v1/shares/${SHARE_ID}/invitations`);
    expect(inviteCall).toEqual({
      method: "POST",
      path: `/v1/shares/${SHARE_ID}/invitations`,
      body: { email: "bob@example.com" },
    });

    await port.createInvitation(CENTER, SHARE_ID, "@carol");
    const inviteCalls = account.calls.filter((c) => c.path === `/v1/shares/${SHARE_ID}/invitations`);
    expect(inviteCalls[1]!.body).toEqual({ username: "carol" });

    // Rejects mismatched center, invalid share ID, and empty/@ contact.
    await expect(port.createInvitation("https://other.test/api", SHARE_ID, "bob")).rejects.toThrow(
      "The account service changed",
    );
    await expect(port.createInvitation(CENTER, "bad-id", "bob")).rejects.toThrow("Invalid share ID.");
    await expect(port.createInvitation(CENTER, SHARE_ID, "@")).rejects.toThrow(
      "Enter an email address or username.",
    );

    // Rejects invalid token format.
    account.setHandler(async () => ({ token: "not-hex" }));
    await expect(port.createInvitation(CENTER, SHARE_ID, "bob")).rejects.toThrow(
      "invalid invitation",
    );

    // Rejects if stable account ID changes in flight EVEN WHEN userName stays identical.
    account.setHandler(async () => {
      account.setMeId(ACCT_B);
      return { token: TOKEN };
    });
    await expect(port.createInvitation(CENTER, SHARE_ID, "bob")).rejects.toThrow(
      "The account changed",
    );

    // Rejects when signed out.
    account.setView({ phase: "signedOut", userName: null, centerUrl: null });
    await expect(port.createInvitation(CENTER, SHARE_ID, "bob")).rejects.toThrow(
      "Sign in to AIT",
    );
  });

  test("soleRecipient returns UUID only when exactly one recipient exists and account ID is unchanged", async () => {
    const { core } = recordingCore();
    const account = makeAccount();
    const port = createSharingPort(core, account.port);

    account.setHandler(async () => ({ recipients: [{ user_id: USER_ID }] }));
    expect(await port.soleRecipient(CENTER, SHARE_ID)).toBe(USER_ID);

    account.setHandler(async () => ({ recipients: [{ user_id: USER_ID }, { user_id: GROUP_ID }] }));
    expect(await port.soleRecipient(CENTER, SHARE_ID)).toBeNull();

    // Account ID switch in flight invalidates the answer.
    account.setHandler(async () => {
      account.setMeId(ACCT_B);
      return { recipients: [{ user_id: USER_ID }] };
    });
    await expect(port.soleRecipient(CENTER, SHARE_ID)).rejects.toThrow("The account changed");
  });

  test("does not retry a lost write and treats core_offline as unknown outcome", async () => {
    expect(isUnknownShareOutcome({ code: "core_connection_lost" })).toBe(true);
    expect(isUnknownShareOutcome({ code: "core_timeout" })).toBe(true);
    expect(isUnknownShareOutcome({ code: "core_offline" })).toBe(true);
    expect(isUnknownShareOutcome({ code: "forbidden" })).toBe(false);

    const { core, sent } = recordingCore();
    const originalHost = core.host.bind(core);
    let attempts = 0;
    const flakyCore = {
      ...core,
      host: (serverId: string) => ({
        ...originalHost(serverId),
        request: async (method: string, params: unknown) => {
          attempts += 1;
          sent.push({ method, params: (params ?? {}) as Record<string, unknown> });
          throw Object.assign(new Error("connection lost"), { code: "core_connection_lost" });
        },
      }),
    } as unknown as typeof core;
    const account = makeAccount();
    const port = createSharingPort(flakyCore, account.port);
    await expect(
      port.setShare("s1", {
        resourceKind: "workspace",
        resourceKey: "w1",
        audience: "people",
        permission: "viewer",
      }),
    ).rejects.toThrow("connection lost");
    expect(attempts).toBe(1);
  });

  test("parseInvitationInput accepts ONLY https URLs on the exact same origin as current center", () => {
    const full = `https://hub.ait-app.com/dash/share-invite#${TOKEN}`;
    expect(parseInvitationInput(full, CENTER)).toEqual({
      url: full,
      host: "hub.ait-app.com",
      tokenPrefix: "aaaaaaaa",
    });
    // Rejects http, foreign origins, raw tokens, and missing center URL.
    expect(parseInvitationInput(`http://hub.ait-app.com/dash/share-invite#${TOKEN}`, CENTER)).toBeNull();
    expect(parseInvitationInput(`https://evil.test/dash/share-invite#${TOKEN}`, CENTER)).toBeNull();
    expect(parseInvitationInput(TOKEN, CENTER)).toBeNull();
    expect(parseInvitationInput(full, null)).toBeNull();
    expect(parseInvitationInput(full, "http://hub.ait-app.com/api")).toBeNull();
    expect(parseInvitationInput("https://hub.ait-app.com/other#abc", CENTER)).toBeNull();
    expect(parseInvitationInput("not-a-link", CENTER)).toBeNull();
  });
});

const memory = (initial: Record<string, string>) => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: async (name: string) => map.get(name) ?? null,
    setItem: async (name: string, value: string) => {
      map.set(name, value);
    },
  };
};
const settle = () => Promise.resolve().then(() => {}).then(() => {}).then(() => {});

describe("the Host in use is hidden", () => {
  const account = { centerUrl: CENTER, accountId: ACCT_A };
  const guest: HostProfile = {
    id: "guest-1",
    name: "Bob",
    isLocal: false,
    preferredKind: "shared",
    sharePermission: "view",
    endpoints: [],
  };

  test("its open panels go, its files are not writable and another Host is used", async () => {
    const prefs = createSharedHostPrefsStore(memory({}));
    setSharedHostPrefsStore(prefs);
    setActiveSharedAccount(account);
    const mock = createMockAitStore();
    const workspace = { ...mock.workspaces()[0]!, id: "guest-1/w1", serverId: "guest-1" };
    const panel = { ...mock.openPanels(mock.workspaces()[0]!.id)[0]!, serverId: "guest-1" };
    const selected: string[] = [];
    const inner = {
      ...mock,
      hosts: () => [guest, ...mock.hosts()],
      workspaces: () => [workspace, mock.workspaces()[0]!],
      workspaceById: () => workspace,
      activeServerId: () => "guest-1",
      activeWorkspaceId: () => workspace.id,
      activeWorkspace: () => workspace,
      openPanels: () => [panel],
      selectWorkspace: (serverId: string) => void selected.push(serverId),
    };
    const store = hideSharedHosts(inner);
    expect(store.openPanels(workspace.id).length).toBe(1);
    leaveHiddenHost(inner);
    expect(selected).toEqual([]);

    await prefs.setEnabled(account, "guest-1", false);

    expect(store.openPanels(workspace.id)).toEqual([]);
    expect(store.activeWorkspace()).toBeUndefined();
    expect(store.activeWorkspaceId()).toBeNull();
    expect(store.activeServerId()).toBe(mock.hosts()[0]!.id);
    expect(isReadOnly(store, workspace.id, "fs.file.write.request")).toBe(true);
    leaveHiddenHost(inner);
    expect(selected).toEqual([mock.hosts()[0]!.id]);
  });

  test("a Host that is not listed counts as a guest's", () => {
    expect(isGuestHost(undefined)).toBe(true);
  });
});

describe("what a guest may write", () => {
  // The writes the UI offers, and what aitd's policy leaves each grant.
  const writes = [
    "agent.message.send.request",
    "agent.create.request",
    "agent.import.request",
    "fs.file.write.request",
    "fs.entry.create.request",
    "checkout.commit.request",
    "checkout.push.request",
    "terminal.input",
    "terminal.create.request",
    "workspace.title.set.request",
    "workspace.archive.request",
  ];
  const collaborator = writes.filter((one) => one !== "checkout.push.request");
  const grants = [
    { name: "viewer", viewerOnly: true, allows: [] },
    { name: "collaborator", viewerOnly: false, allows: collaborator },
    // The core holds a custom grant view-only as a whole; its methods open one by one.
    { name: "custom, own agents", viewerOnly: true, allows: ["agent.message.send.request"] },
    // The core hands an unknown role no methods.
    { name: "unknown role", viewerOnly: true, allows: [] },
  ];

  for (const grant of grants) {
    test(`${grant.name}: every write entry follows the methods of the grant`, () => {
      const host: HostProfile = {
        id: "guest-1",
        name: "Bob",
        isLocal: false,
        preferredKind: "shared",
        sharePermission: "view",
        share: {
          resourceKind: "node",
          resourceKey: "",
          displayName: "Bob",
          canSendMessage: grant.allows.includes("agent.message.send.request"),
          allows: grant.allows,
        },
        endpoints: [],
      };
      const workspace = {
        ...createMockAitStore().workspaces()[0]!,
        id: "guest-1/w1",
        serverId: "guest-1",
        isolation: "worktree" as const,
        viewerOnly: grant.viewerOnly,
      };
      const store = { ...createMockAitStore(), hosts: () => [host], workspaces: () => [workspace] };
      for (const method of writes) {
        const allowed = grant.allows.includes(method);
        expect([method, mayWrite(store, workspace, method)]).toEqual([method, allowed]);
        expect([method, isReadOnly(store, workspace.id, method)]).toEqual([method, !allowed]);
      }
    });
  }
});

describe("what is known at startup", () => {
  test("the account ID is resolved before any sharing view asks", async () => {
    const { core } = recordingCore();
    const keys: (string | null)[] = [];
    createSharingPort(core, makeAccount().port, {
      onAccountKey: (key) => keys.push(key.accountId),
    });
    await settle();
    await settle();
    expect(keys.at(-1)).toBe(ACCT_A);
  });

  test("a hidden shared Host and its contents leave every list of the store", async () => {
    const account = { centerUrl: CENTER, accountId: ACCT_A };
    const prefs = createSharedHostPrefsStore(
      memory({ "ait.sharedHostPrefs": JSON.stringify([sharedHostPrefKey(account, "guest-1")]) }),
    );
    setSharedHostPrefsStore(prefs);
    setActiveSharedAccount(account);
    const mock = createMockAitStore();
    const guest: HostProfile = {
      id: "guest-1",
      name: "Bob",
      isLocal: false,
      preferredKind: "shared",
      sharePermission: "view",
      endpoints: [],
    };
    const store = hideSharedHosts({
      ...mock,
      hosts: () => [...mock.hosts(), guest],
      workspaces: () => [...mock.workspaces(), { ...mock.workspaces()[0]!, serverId: "guest-1" }],
    });
    // Nobody called `load`: asking starts it.
    store.hosts();
    await settle();

    expect(store.hosts().map((host) => host.id)).not.toContain("guest-1");
    expect(store.workspaces().map((one) => one.serverId)).not.toContain("guest-1");
    expect(store.allHosts!().map((host) => host.id)).toContain("guest-1");
    // Another account has not hidden it.
    setActiveSharedAccount({ centerUrl: CENTER, accountId: ACCT_B });
    expect(store.hosts().map((host) => host.id)).toContain("guest-1");
  });

  test("a saved Host color is read by the first badge that asks", async () => {
    const appearance = createHostAppearanceStore(
      memory({ "ait.hostAppearance": '{"s1":{"color":"emerald","badgeDisplay":null}}' }),
    );
    appearance.get("s1");
    await settle();
    expect(appearance.get("s1").color).toBe("emerald");
  });
});
