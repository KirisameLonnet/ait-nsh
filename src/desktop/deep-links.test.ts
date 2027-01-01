import { describe, expect, test } from "nsh/test";

import {
  buildAgentDeepLink,
  buildWorkspaceDeepLink,
  DeepLinkInbox,
  dispatchDeepLinkRoute,
  openShareInvitation,
  parseDeepLink,
  parseDeepLinkFromArgv,
  redactDeepLinkForLog,
  registerShareInvitationHandler,
  type ShareInvitationLink,
} from "./deep-links";

describe("desktop deep links", () => {
  test("parses valid agent, workspace, usage, and auth callback links", () => {
    const agentUrl = buildAgentDeepLink("srv-1", "agent/2");
    expect(parseDeepLink(agentUrl)).toEqual({
      kind: "agent",
      serverId: "srv-1",
      agentId: "agent/2",
    });

    const wsUrl = buildWorkspaceDeepLink("srv-1", "wks-9");
    expect(parseDeepLink(wsUrl)).toEqual({
      kind: "workspace",
      serverId: "srv-1",
      workspaceId: "wks-9",
    });

    expect(parseDeepLink("ait://usage")).toEqual({ kind: "usage" });
    expect(parseDeepLink("ait://usage/")).toEqual({ kind: "usage" });

    const authUrl = "ait://auth/callback?code=secret-code&state=abc123";
    expect(parseDeepLink(authUrl)).toEqual({ kind: "auth_callback", url: authUrl });
  });

  test("rejects malicious, malformed, or write-injecting links", () => {
    const invalid = [
      "",
      "javascript:alert(1)",
      "data:text/html,<script>",
      "file:///etc/passwd",
      "https://evil.example/h/s1/agent/a1",
      "ait://user:pass@h/s1/agent/a1",
      "ait://h:8080/s1/agent/a1",
      "ait://h/s1/agent/a1?cmd=delete",
      "ait://h/s1/agent/a1#frag",
      "ait://h/../agent/a1",
      "ait://h/s1/agent/..",
      "ait://h/s1/delete/a1",
      "ait://h/s1/agent/%E0%A4%A",
      "ait://h/s1/agent/a1\n",
      "ait://auth/callback?code=abc#frag",
      "http://evil.example/dash/share-invite#tok",
      `ait://h/s1/agent/${"a".repeat(5_000)}`,
    ];
    for (const url of invalid) {
      expect(parseDeepLink(url)).toBe(null);
    }
  });

  test("parses share invitations without fabricating a page when no receiver is registered", () => {
    const parsed = parseDeepLink("https://aitapp.cn/dash/share-invite#tok_secret_123");
    expect(parsed).toEqual({
      kind: "share_invitation",
      invitation: {
        url: "https://aitapp.cn/dash/share-invite#tok_secret_123",
        origin: "https://aitapp.cn",
        token: "tok_secret_123",
      },
    });
    const schemeParsed = parseDeepLink("ait://share/invite#tok_xyz");
    expect(schemeParsed?.kind).toBe("share_invitation");

    registerShareInvitationHandler(null);
    if (parsed?.kind !== "share_invitation") throw new Error("expected invitation");
    expect(openShareInvitation(parsed.invitation)).toEqual({
      handled: false,
      reason: "no_handler",
    });

    const received: ShareInvitationLink[] = [];
    registerShareInvitationHandler((inv) => {
      received.push(inv);
    });
    try {
      expect(openShareInvitation(parsed.invitation)).toEqual({ handled: true });
      expect(received).toEqual([parsed.invitation]);
    } finally {
      registerShareInvitationHandler(null);
    }
  });

  test("redacts tokens and queries before logging", () => {
    expect(redactDeepLinkForLog("ait://auth/callback?code=supersecret&state=xyz")).toBe(
      "ait://auth/callback?[redacted]",
    );
    expect(redactDeepLinkForLog("https://aitapp.cn/dash/share-invite#secret-tok")).toBe(
      "https://aitapp.cn/dash/share-invite#[redacted]",
    );
    expect(redactDeepLinkForLog("ait://share/invite?token=secret-tok")).toBe(
      "ait://share/invite#[redacted]",
    );
    expect(redactDeepLinkForLog("not-a-url")).toBe("[invalid-url]");
  });

  test("queues cold-start navigation links and flushes on ready", () => {
    const inbox = new DeepLinkInbox(2);
    const r1 = parseDeepLink("ait://h/s1/agent/a1")!;
    const r2 = parseDeepLink("ait://h/s1/workspace/w2")!;
    const auth = parseDeepLink("ait://auth/callback?code=1&state=2")!;

    // Auth callback bypasses queue so login validation completes immediately.
    expect(inbox.receive(auth)).toEqual(auth);
    // Navigation links wait until UI ready.
    expect(inbox.receive(r1)).toBe(null);
    expect(inbox.receive(r2)).toBe(null);
    expect(inbox.markReady()).toEqual([r1, r2]);
    // After ready, routes deliver immediately.
    expect(inbox.receive(r1)).toEqual(r1);
    expect(parseDeepLinkFromArgv(["--flag", "ait://usage"])).toEqual({ kind: "usage" });

    const seen: string[] = [];
    const handlers = {
      onAuthCallback: () => seen.push("auth"),
      onAgent: (s: string, a: string) => seen.push(`agent:${s}/${a}`),
      onWorkspace: (s: string, w: string) => seen.push(`ws:${s}/${w}`),
      onUsage: () => seen.push("usage"),
    };
    dispatchDeepLinkRoute(r1, handlers);
    dispatchDeepLinkRoute(r2, handlers);
    expect(seen).toEqual(["agent:s1/a1", "ws:s1/w2"]);
  });
});
