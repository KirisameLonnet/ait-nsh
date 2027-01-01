import { describe, expect, test } from "nsh/test";

import type { AccountView } from "ait-client-core";

import type { AccountPort } from "../settings/account";
import { createSharingPort, parseInvitationInput } from "./sharing";
import { recordingCore } from "./testing";

const SHARE_ID = "00000000-0000-4000-8000-000000000001";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const GROUP_ID = "22222222-2222-4222-8222-222222222222";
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
      return onRequest(method, path, body);
    },
  };
  return {
    port,
    calls,
    setView: (next: Partial<AccountView>) => {
      view = { ...view, ...next };
    },
    setHandler: (fn: typeof onRequest) => {
      onRequest = fn;
    },
  };
}

describe("sharing port", () => {
  test("sends exact protocol methods and fields for direct and group shares", async () => {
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
    await port.setShare("s1", {
      resourceKind: "node",
      resourceKey: "s1",
      audience: "group",
      groupId: GROUP_ID,
      permission: "collaborator",
      recipients: [USER_ID],
    });
    await port.removeShare("s1", { resourceKind: "workspace", resourceKey: "w1" });
    await port.removeShare("s1", {
      resourceKind: "node",
      resourceKey: "s1",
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

    // Group shares include groupId and recipients.
    expect(sent[3]!.params).toEqual({
      resourceKind: "node",
      resourceKey: "s1",
      permission: "collaborator",
      audience: "group",
      groupId: GROUP_ID,
      recipients: [USER_ID],
    });

    // Removing a direct share omits groupId; removing a group share includes it.
    expect(sent[4]!.params).toEqual({ resourceKind: "workspace", resourceKey: "w1" });
    expect(sent[5]!.params).toEqual({
      resourceKind: "node",
      resourceKey: "s1",
      groupId: GROUP_ID,
    });
  });

  test("createInvitation issues ADR-316 fragment link and validates inputs and account continuity", async () => {
    const { core } = recordingCore();
    const account = makeAccount();
    const port = createSharingPort(core, account.port);

    const byEmail = await port.createInvitation(`${CENTER}/`, SHARE_ID, " bob@example.com ");
    expect(byEmail).toBe(`https://hub.ait-app.com/dash/share-invite#${TOKEN}`);
    expect(account.calls[0]).toEqual({
      method: "POST",
      path: `/v1/shares/${SHARE_ID}/invitations`,
      body: { email: "bob@example.com" },
    });

    await port.createInvitation(CENTER, SHARE_ID, "@carol");
    expect(account.calls[1]!.body).toEqual({ username: "carol" });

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

    // Rejects if the account changes while the request is in flight (ADR-316).
    account.setHandler(async () => {
      account.setView({ userName: "mallory" });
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

  test("soleRecipient returns UUID only when exactly one recipient exists and account is unchanged", async () => {
    const { core } = recordingCore();
    const account = makeAccount();
    const port = createSharingPort(core, account.port);

    account.setHandler(async () => ({ recipients: [{ user_id: USER_ID }] }));
    expect(await port.soleRecipient(CENTER, SHARE_ID)).toBe(USER_ID);
    expect(account.calls[0]).toEqual({
      method: "GET",
      path: `/v1/shares/${SHARE_ID}/recipients`,
      body: undefined,
    });

    account.setHandler(async () => ({ recipients: [{ user_id: USER_ID }, { user_id: GROUP_ID }] }));
    expect(await port.soleRecipient(CENTER, SHARE_ID)).toBeNull();
  });

  test("does not retry a lost write", async () => {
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

  test("parseInvitationInput validates URLs and raw 64-hex tokens", () => {
    const full = `https://hub.ait-app.com/dash/share-invite#${TOKEN}`;
    expect(parseInvitationInput(full)).toEqual({
      url: full,
      host: "hub.ait-app.com",
      tokenPrefix: "aaaaaaaa",
    });
    expect(parseInvitationInput(TOKEN, CENTER)).toEqual({
      url: full,
      host: "hub.ait-app.com",
      tokenPrefix: "aaaaaaaa",
    });
    expect(parseInvitationInput("https://hub.ait-app.com/other#abc")).toBeNull();
    expect(parseInvitationInput("not-a-link")).toBeNull();
    expect(parseInvitationInput(TOKEN, null)).toBeNull();
  });
});
