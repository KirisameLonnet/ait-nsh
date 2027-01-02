// A local account center and `ait-hub-v1` Hub for the `sharing` e2e suite.
//
// Unlike `e2e-center.mjs` (which connects directly to aitd as the owner), this center lets a real
// `aitd` log in (`aitd login`), register as a serve node, publish its own `ShareBook` via
// `hub.shares.publish`, and accept real guest sessions bridged from another account's access link
// with a verified `visitor` header. Every `server_info` and RPC passes through untouched so real
// `aitd` Cedar policies and `implemented_capabilities` filtering are exercised end to end.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";

export const OWNER_USER_ID = "11111111-1111-4111-8111-111111111111";
export const GUEST_USER_ID = "22222222-2222-4222-8222-222222222222";
export const HOST_NODE = "33333333-3333-4333-8333-333333333333";
export const HOST_ID = "44444444-4444-4444-8444-444444444444";
export const GRANT_ID = "55555555-5555-4555-8555-555555555555";
export const GUEST_NODE = "66666666-6666-4666-8666-666666666666";
export const ENROLL_TOKEN = "e2e-enroll-token";

const SERVE_FEATURES = ["lease", "credit", "download", "bulk"];
const ACCESS_FEATURES = ["lease", "hosts", "state", "credit", "download", "bulk"];

const hex = (bytes) => randomBytes(bytes).toString("hex");
const base64url = (value) => Buffer.from(value).toString("base64url");

/** One server-side WebSocket frame, unmasked. */
function wsFrame(opcode, payload) {
  const head =
    payload.length < 126
      ? Buffer.from([0x80 | opcode, payload.length])
      : payload.length < 65536
        ? Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff])
        : Buffer.concat([
            Buffer.from([0x80 | opcode, 127, 0, 0, 0, 0]),
            Buffer.from([24, 16, 8, 0].map((shift) => (payload.length >>> shift) & 0xff)),
          ]);
  return Buffer.concat([head, payload]);
}

/** Reads client-masked WebSocket frames into whole messages. */
function wsReader(onMessage, onPing = () => {}) {
  let buffered = Buffer.alloc(0);
  let parts = [];
  return (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    for (;;) {
      if (buffered.length < 2) return;
      let length = buffered[1] & 0x7f;
      let at = 2;
      if (length === 126) {
        if (buffered.length < 4) return;
        length = buffered.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buffered.length < 10) return;
        length = Number(buffered.readBigUInt64BE(2));
        at = 10;
      }
      if (buffered.length < at + 4 + length) return;
      const mask = buffered.subarray(at, at + 4);
      const payload = Buffer.from(buffered.subarray(at + 4, at + 4 + length));
      payload.forEach((byte, i) => (payload[i] = byte ^ mask[i % 4]));
      const final = (buffered[0] & 0x80) !== 0;
      const opcode = buffered[0] & 0x0f;
      buffered = buffered.subarray(at + 4 + length);
      if (opcode >= 8) {
        if (opcode === 8) onMessage(null);
        else if (opcode === 9) onPing(payload);
        continue;
      }
      parts.push(payload);
      if (final) {
        onMessage(Buffer.concat(parts));
        parts = [];
      }
    }
  };
}

const hubFrame = (header, payload = Buffer.alloc(0)) => {
  const json = Buffer.from(JSON.stringify(header));
  return Buffer.concat([Buffer.from([json.length >> 8, json.length & 0xff]), json, payload]);
};

export function createSharingCenter({ log = () => {} } = {}) {
  // Accounts & credentials
  const guestTokens = new Set();
  const ownerTokens = new Set();
  const hostAccessTokens = new Set();
  const hostRefreshTokens = new Set();
  const tickets = new Map(); // ticket -> { role: "serve" | "access", ... }
  const codes = new Map(); // OIDC auth code -> code_challenge

  // Enrolled daemon metadata
  let hostServerId = null;
  let hostName = "Owner box";
  let guestRegistrations = 0;

  // Share state published by real aitd
  const settingToShareId = new Map(); // settingId -> shareId
  let publishedShares = new Map(); // shareId -> published share record
  const invitations = new Map(); // token -> { shareId, email }
  const acceptedRecipients = new Map(); // shareId -> Set<userId>

  // Connected Hub links and active guest sessions
  let serveLink = null;
  const accessLinks = new Set();
  const sessions = new Map(); // sessionId -> { accessLink, shareId }
  const probes = new Map(); // sessionId -> { resolve }
  const sockets = new Set();

  // Event log and waiters
  const events = [];
  const waiting = [];
  const happened = (name) => {
    events.push(name);
    log(name);
    for (const one of waiting.splice(0)) {
      if (one.name === name) one.done();
      else waiting.push(one);
    }
  };

  function issueHostTokens() {
    const access = `ait_host_${hex(16)}`;
    const refresh = `ait_refresh_${hex(32)}`; // 12 + 64 = 76 chars
    hostAccessTokens.add(access);
    hostRefreshTokens.add(refresh);
    return {
      token_type: "Bearer",
      access_token: access,
      access_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      refresh_token: refresh,
      refresh_expires_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
      node_id: HOST_NODE,
      host_id: HOST_ID,
      server_id: hostServerId,
      grant_id: GRANT_ID,
    };
  }

  function issueOwnerToken() {
    const token = `owner_${hex(16)}`;
    ownerTokens.add(token);
    return token;
  }

  function issueGuestLogin() {
    const seconds = 3600;
    const claims = {
      sub: GUEST_USER_ID,
      oidc_session: "oidc-guest-1",
      exp: Math.floor(Date.now() / 1000) + seconds,
      serial: hex(4),
    };
    const token = `h.${base64url(JSON.stringify(claims))}.sig`;
    guestTokens.add(token);
    return {
      access_token: token,
      expires_in: seconds,
      user: {
        id: GUEST_USER_ID,
        display_name: "Guest E2E",
        email: "guest@example.invalid",
      },
    };
  }

  function issueTicket(meta) {
    const value = hex(32);
    tickets.set(value, meta);
    return value;
  }

  function guestShareList() {
    const list = [];
    for (const share of publishedShares.values()) {
      if (acceptedRecipients.get(share.shareId)?.has(GUEST_USER_ID)) {
        list.push({
          shareId: share.shareId,
          hostId: HOST_ID,
          nodeId: HOST_NODE,
          hostName,
          resourceKind: share.resourceKind,
          resourceKey: share.resourceKey,
          displayName: share.displayName ?? hostName,
          projectName: share.projectName ?? null,
          permission: "operate",
          state: "online",
        });
      }
    }
    return list;
  }

  function broadcastShares() {
    const payload = Buffer.from(JSON.stringify({ shares: guestShareList() }));
    for (const link of accessLinks) {
      if (link.subscribed) {
        link.push({ t: "share_presence" }, payload);
      }
    }
  }

  function route(method, path, body, request) {
    // --- Daemon device login / refresh / revoke ---
    if (method === "POST" && path === "/v1/auth/device/enroll") {
      if (body.token !== ENROLL_TOKEN) {
        return [401, { error: { code: "unauthorized", message: "Bad enrollment token." } }];
      }
      hostServerId = body.machine?.server_id;
      if (body.machine?.display_name) hostName = body.machine.display_name;
      happened("daemon-enrolled");
      return [200, issueHostTokens()];
    }
    if (method === "POST" && path === "/v1/auth/device/refresh") {
      if (!hostRefreshTokens.has(body.refresh_token)) {
        return [401, { error: { code: "unauthorized", message: "Unknown refresh token." } }];
      }
      return [200, issueHostTokens()];
    }
    if (method === "POST" && path === "/v1/auth/device/revoke") {
      return [200, {}];
    }

    // --- Guest OIDC login ---
    if (method === "GET" && path === "/v1/auth/providers") {
      return [200, { authing_enabled: true, native_login_enabled: true, session_refresh_enabled: false }];
    }
    if (method === "POST" && path === "/v1/auth/client/exchange") {
      const challenge = codes.get(body.code);
      codes.delete(body.code);
      const proven =
        challenge &&
        createHash("sha256").update(body.code_verifier ?? "").digest("base64url") === challenge;
      if (!proven) return [400, { error: { code: "invalid_grant", message: "Unknown code." } }];
      happened("guest-exchange");
      return [200, issueGuestLogin()];
    }

    const bearer = request.headers.authorization?.replace(/^Bearer /, "");

    // --- Owner HTTP endpoints (for issuing invitations) ---
    if (ownerTokens.has(bearer)) {
      const inviteMatch = path.match(/^\/v1\/shares\/([^/]+)\/invitations$/);
      if (method === "POST" && inviteMatch) {
        const shareId = inviteMatch[1];
        if (!publishedShares.has(shareId)) {
          return [404, { error: { code: "not_found", message: "Unknown share." } }];
        }
        const token = hex(32);
        invitations.set(token, { shareId, email: body.email ?? null });
        happened(`invitation-created ${shareId}`);
        return [200, { token }];
      }
      return [404, { error: { code: "not_found", message: path } }];
    }

    // --- Daemon node registration & serve tickets ---
    if (hostAccessTokens.has(bearer)) {
      if (method === "POST" && path === "/v1/nodes/register") {
        const nodeSessionId = randomUUID();
        const ticket = issueTicket({ role: "serve", nodeId: HOST_NODE });
        happened("daemon-registered");
        return [
          200,
          {
            node_id: HOST_NODE,
            host_id: HOST_ID,
            server_id: hostServerId,
            node_session_id: nodeSessionId,
            lease_duration_seconds: 60,
            renew_after_seconds: 30,
            hub_features: SERVE_FEATURES,
            hub_ep: "serve",
            hub_path: "/v1/hub",
            hub_ticket: ticket,
            hub_expires_in_seconds: 30,
          },
        ];
      }
      if (method === "POST" && path.endsWith("/hub-tickets")) {
        const ticket = issueTicket({ role: "serve", nodeId: HOST_NODE });
        return [
          200,
          {
            hub_ticket: ticket,
            hub_path: "/v1/hub",
            protocol: "ait-hub-v1",
            hub_features: SERVE_FEATURES,
          },
        ];
      }
      if (method === "POST" && path.endsWith("/renew")) {
        return [200, { lease_until: new Date(Date.now() + 60_000).toISOString() }];
      }
      if (method === "DELETE" && path.startsWith("/v1/node-sessions/")) {
        return [204, null];
      }
      return [404, { error: { code: "not_found", message: path } }];
    }

    // --- Guest authenticated endpoints ---
    if (!guestTokens.has(bearer)) {
      return [401, { error: { code: "unauthorized", message: "Sign in again." } }];
    }
    if (method === "GET" && path === "/v1/me") {
      return [
        200,
        {
          id: GUEST_USER_ID,
          email: "guest@example.invalid",
          display_name: "Guest E2E",
          expires_at: null,
        },
      ];
    }
    if (method === "POST" && path === "/v1/share-invitations/accept") {
      const invite = invitations.get(body.token);
      if (!invite || !publishedShares.has(invite.shareId)) {
        return [404, { error: { code: "not_found", message: "Invalid invitation." } }];
      }
      invitations.delete(body.token);
      let set = acceptedRecipients.get(invite.shareId);
      if (!set) {
        set = new Set();
        acceptedRecipients.set(invite.shareId, set);
      }
      set.add(GUEST_USER_ID);
      happened(`invitation-accepted ${invite.shareId}`);
      broadcastShares();
      return [200, { share_id: invite.shareId }];
    }
    if (path === "/v1/nodes/register" || path.endsWith("/hub-tickets")) {
      if (!request.headers["x-ait-device-proof"]) {
        return [403, { error: { code: "bad_proof", message: "No device proof." } }];
      }
    }
    if (method === "POST" && path === "/v1/nodes/register") {
      guestRegistrations += 1;
      happened("guest-registered");
      const ticket = issueTicket({ role: "access", userId: GUEST_USER_ID, nodeId: GUEST_NODE });
      return [
        200,
        {
          node_id: GUEST_NODE,
          node_session_id: `ns-guest-${guestRegistrations}`,
          host_id: null,
          control_required: false,
          hub_features: ACCESS_FEATURES,
          hub_ticket: ticket,
          hub_path: "/v1/hub",
          hub_ep: "access",
          hub_expires_in_seconds: 30,
        },
      ];
    }
    if (method === "POST" && path.endsWith("/hub-tickets")) {
      const ticket = issueTicket({ role: "access", userId: GUEST_USER_ID, nodeId: GUEST_NODE });
      return [
        200,
        {
          hub_ticket: ticket,
          hub_path: "/v1/hub",
          protocol: "ait-hub-v1",
          hub_features: ACCESS_FEATURES,
        },
      ];
    }
    if (method === "POST" && path.endsWith("/renew")) return [200, {}];
    if (method === "DELETE" && path.startsWith("/v1/node-sessions/")) return [204, null];
    if (method === "GET" && path === "/v1/nodes") {
      return [200, [{ id: GUEST_NODE, display_name: "Guest laptop", platform: "linux", host_id: null }]];
    }
    return [404, { error: { code: "not_found", message: path } }];
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://center");
    const path = url.pathname.replace(/^\/api/, "");
    if (path === "/v1/auth/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri"));
      back.searchParams.set("state", url.searchParams.get("state"));
      const code = hex(32);
      codes.set(code, url.searchParams.get("code_challenge"));
      back.searchParams.set("code", code);
      response.writeHead(302, { location: back.href });
      return response.end();
    }
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      const [status, answer] = route(request.method, path, body, request);
      response.writeHead(status, { "content-type": "application/json" });
      response.end(answer === null ? undefined : JSON.stringify(answer));
    });
  });

  server.on("upgrade", (request, socket) => {
    const credential = request.headers.authorization?.replace(/^Bearer /, "");
    const meta = tickets.get(credential);
    if (!request.url.endsWith("/v1/hub") || !meta) {
      return socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    }
    tickets.delete(credential);
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sockets.add(socket);
    if (meta.role === "serve") handleServeLink(socket);
    else handleAccessLink(socket);
  });

  /** Serves the real `aitd` daemon's Hub serve link. */
  function handleServeLink(socket) {
    let sent = 0;
    let linked = false;
    const write = (header, payload = Buffer.alloc(0)) => {
      if (!socket.destroyed) socket.write(wsFrame(2, hubFrame(header, payload)));
    };
    const push = (header, payload = Buffer.alloc(0)) => write({ ...header, seq: ++sent }, payload);
    const pingTimer = setInterval(() => {
      if (!socket.destroyed) socket.write(wsFrame(9, Buffer.alloc(0)));
    }, 20_000);
    pingTimer.unref();

    const link = { push, write };
    const end = () => {
      clearInterval(pingTimer);
      sockets.delete(socket);
      if (serveLink === link) serveLink = null;
      for (const [sid, session] of [...sessions.entries()]) {
        sessions.delete(sid);
        session.accessLink.push({ t: "close", s: sid, code: "peer_gone" });
      }
      socket.destroy();
    };
    socket.on("error", end);
    socket.on("close", end);

    socket.on(
      "data",
      wsReader(
        (message) => {
          if (message === null) return end();
          const length = message.readUInt16BE(0);
          const header = JSON.parse(message.subarray(2, 2 + length).toString("utf8"));
          const payload = message.subarray(2 + length);
          if (header.seq !== undefined) write({ t: "ack", a: header.seq });
          if (!linked) {
            if (header.t !== "hello") return end();
            if (header.resume) {
              write({ t: "error", code: "resume_expired" });
              return end();
            }
            linked = true;
            serveLink = link;
            write({
              t: "welcome",
              link: randomUUID(),
              resumed: false,
              recv: 0,
              resume_token: hex(32),
              grace_seconds: 60,
              f: (header.f ?? []).filter((one) => SERVE_FEATURES.includes(one)),
              center_methods: ["hub.shares.publish", "agent-shares-v1", "verified-clients-v1"],
            });
            happened("daemon-hub-online");
            return;
          }
          if (header.t === "call") {
            if (header.method === "hub.shares.publish") {
              const params = JSON.parse(payload.toString("utf8"));
              const nextShares = new Map();
              const accepted = [];
              for (const entry of params.shares ?? []) {
                let shareId = settingToShareId.get(entry.settingId);
                if (!shareId) {
                  shareId = randomUUID();
                  settingToShareId.set(entry.settingId, shareId);
                }
                nextShares.set(shareId, {
                  shareId,
                  settingId: entry.settingId,
                  resourceKind: entry.resourceKind,
                  resourceKey: entry.resourceKey ?? "",
                  groupId: entry.groupId ?? null,
                  displayName: entry.displayName ?? null,
                  projectName: entry.projectName ?? null,
                });
                accepted.push({
                  shareId,
                  resourceKind: entry.resourceKind,
                  resourceKey: entry.resourceKey ?? "",
                  groupId: entry.groupId ?? null,
                  settingId: entry.settingId,
                  missingRecipients: [],
                });
              }
              const removed = [...publishedShares.keys()].filter((id) => !nextShares.has(id));
              publishedShares = nextShares;
              push(
                { t: "reply", id: header.id },
                Buffer.from(
                  JSON.stringify({
                    result: {
                      revision: params.revision,
                      accepted,
                      rejected: [],
                      denied: [],
                      groups: [],
                    },
                  }),
                ),
              );
              for (const sid of removed) {
                acceptedRecipients.delete(sid);
                for (const [sessionId, session] of [...sessions.entries()]) {
                  if (session.shareId === sid) {
                    sessions.delete(sessionId);
                    session.accessLink.push({ t: "close", s: sessionId, code: "share_revoked" });
                  }
                }
              }
              broadcastShares();
              happened(`shares-published:${publishedShares.size}`);
            } else {
              push({ t: "reply", id: header.id }, Buffer.from('{"result":{}}'));
            }
          } else if (header.t === "accept") {
            const probe = probes.get(header.s);
            if (probe) {
              probes.delete(header.s);
              push({ t: "close", s: header.s, code: "closed" });
              probe.resolve({ accepted: true, payload: payload.toString("utf8") });
              return;
            }
            const session = sessions.get(header.s);
            if (!session) return;
            let role = "unknown";
            try {
              const info = JSON.parse(payload.toString("utf8"));
              const perm = info.share_permission;
              role = typeof perm === "string" ? perm : perm?.custom ? "custom" : "none";
            } catch {
              // Forward raw payload untouched regardless.
            }
            happened(`guest-accepted:${role}`);
            session.accessLink.push(
              { t: "accept", s: header.s, ...(header.w !== undefined ? { w: header.w } : {}) },
              payload,
            );
          } else if (header.t === "msg") {
            const session = sessions.get(header.s);
            if (!session) return;
            session.accessLink.push({ t: "msg", s: header.s, pt: header.pt }, payload);
          } else if (header.t === "credit") {
            const session = sessions.get(header.s);
            if (!session) return;
            session.accessLink.write({ t: "credit", s: header.s, c: header.c });
          } else if (header.t === "close") {
            const probe = probes.get(header.s);
            if (probe) {
              probes.delete(header.s);
              probe.resolve({ accepted: false, code: header.code ?? "closed" });
              return;
            }
            const session = sessions.get(header.s);
            if (!session) return;
            sessions.delete(header.s);
            happened(`daemon-closed:${header.code ?? "closed"}`);
            session.accessLink.push({ t: "close", s: header.s, code: header.code ?? "closed" });
          }
        },
        (pingPayload) => {
          if (!socket.destroyed) socket.write(wsFrame(10, pingPayload));
        },
      ),
    );
  }

  /** Serves the guest app's Hub access link. */
  function handleAccessLink(socket) {
    let sent = 0;
    let linked = false;
    const write = (header, payload = Buffer.alloc(0)) => {
      if (!socket.destroyed) socket.write(wsFrame(2, hubFrame(header, payload)));
    };
    const push = (header, payload = Buffer.alloc(0)) => write({ ...header, seq: ++sent }, payload);
    const link = { push, write, subscribed: false };
    accessLinks.add(link);

    const end = () => {
      sockets.delete(socket);
      accessLinks.delete(link);
      for (const [sid, session] of [...sessions.entries()]) {
        if (session.accessLink === link) {
          sessions.delete(sid);
          serveLink?.push({ t: "close", s: sid, code: "closed" });
        }
      }
      socket.destroy();
    };
    socket.on("error", end);
    socket.on("close", end);

    socket.on(
      "data",
      wsReader(
        (message) => {
          if (message === null) return end();
          const length = message.readUInt16BE(0);
          const header = JSON.parse(message.subarray(2, 2 + length).toString("utf8"));
          const payload = message.subarray(2 + length);
          if (header.seq !== undefined) write({ t: "ack", a: header.seq });
          if (!linked) {
            if (header.t !== "hello") return end();
            if (header.resume) {
              write({ t: "error", code: "resume_expired" });
              return end();
            }
            linked = true;
            write({
              t: "welcome",
              v: 1,
              link: randomUUID(),
              resumed: false,
              recv: 0,
              resume_token: hex(32),
              node_id: GUEST_NODE,
              grace_seconds: 60,
              ping_seconds: 20,
              max_payload: 1048576,
              f: (header.f ?? []).filter((one) => ACCESS_FEATURES.includes(one)),
              center_methods: ["share.subscribe"],
            });
            push({ t: "hosts", ver: 1, full: true }, Buffer.from(JSON.stringify({ hosts: [] })));
            return;
          }
          if (header.t === "ping") {
            write({ t: "pong", n: header.n });
          } else if (header.t === "call") {
            push({ t: "reply", id: header.id }, Buffer.from('{"result":{}}'));
            if (header.method === "share.subscribe") {
              link.subscribed = true;
              happened("guest-share-subscribed");
              push({ t: "share_presence" }, Buffer.from(JSON.stringify({ shares: guestShareList() })));
            }
          } else if (header.t === "open") {
            const share = header.share ? publishedShares.get(header.share) : null;
            const admitted =
              header.to?.node === HOST_NODE &&
              serveLink &&
              share &&
              acceptedRecipients.get(share.shareId)?.has(GUEST_USER_ID);
            if (!admitted) {
              return push({ t: "close", s: header.s, code: "share_revoked" });
            }
            sessions.set(header.s, { accessLink: link, shareId: share.shareId });
            serveLink.push(
              {
                t: "open",
                s: header.s,
                ...(header.w !== undefined ? { w: header.w } : {}),
                visitor: {
                  owner_id: OWNER_USER_ID,
                  user_id: GUEST_USER_ID,
                  display_name: "Guest E2E",
                  username: "guest_e2e",
                  group_id: share.groupId,
                  share_id: share.shareId,
                  resource_kind: share.resourceKind,
                  resource_key: share.resourceKey,
                  permission: "operate",
                  client: {
                    node_id: GUEST_NODE,
                    kind: "desktop",
                    name: "Guest laptop",
                  },
                },
              },
              payload,
            );
          } else if (header.t === "msg") {
            if (!sessions.has(header.s)) return;
            serveLink?.push({ t: "msg", s: header.s, pt: header.pt }, payload);
          } else if (header.t === "credit") {
            if (!sessions.has(header.s)) return;
            serveLink?.write({ t: "credit", s: header.s, c: header.c });
          } else if (header.t === "close") {
            if (sessions.delete(header.s)) {
              serveLink?.push({ t: "close", s: header.s, code: header.code ?? "closed" });
            }
          }
        },
        (pingPayload) => {
          if (!socket.destroyed) socket.write(wsFrame(10, pingPayload));
        },
      ),
    );
  }

  let port = 0;

  return {
    events,
    count: (name) => events.filter((one) => one === name).length,
    async reached(name, times = 1) {
      while (events.filter((one) => one === name).length < times) {
        await new Promise((done) => waiting.push({ name, done }));
      }
    },
    /** Returns the center-assigned shareId for a published resource, if present. */
    shareIdFor(resourceKind, resourceKey) {
      for (const share of publishedShares.values()) {
        if (share.resourceKind === resourceKind && share.resourceKey === resourceKey) {
          return share.shareId;
        }
      }
      return null;
    },
    /** Issues an invitation as the owner and accepts it as the guest over local HTTP. */
    async inviteAndAccept(shareId) {
      const ownerBearer = issueOwnerToken();
      const guestBearer = [...guestTokens][0] ?? issueGuestLogin().access_token;
      const base = `http://127.0.0.1:${port}/api`;
      const issued = await fetch(`${base}/v1/shares/${shareId}/invitations`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${ownerBearer}`,
        },
        body: JSON.stringify({ email: "guest@example.invalid" }),
      });
      if (!issued.ok) throw new Error(`invite failed: ${issued.status}`);
      const { token } = await issued.json();
      const accepted = await fetch(`${base}/v1/share-invitations/accept`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${guestBearer}`,
        },
        body: JSON.stringify({ token }),
      });
      if (!accepted.ok) throw new Error(`accept failed: ${accepted.status}`);
      return accepted.json();
    },
    /**
     * Probes real `aitd` directly on its serve link with a visitor for `shareId` to prove `aitd`
     * itself refuses a revoked share even if a Hub still tried to forward `open`.
     */
    probeVisitor(shareId, resourceKind, resourceKey) {
      if (!serveLink) return Promise.reject(new Error("daemon serve link not connected"));
      const sid = randomUUID();
      const hello = JSON.stringify({
        type: "hello",
        client_id: "ait-e2e-revoke-probe",
        protocol: { major: 1, min_minor: 0, max_minor: 0 },
        capabilities: ["connection.ping"],
        required_capabilities: ["connection.single.v1"],
      });
      return new Promise((resolve) => {
        probes.set(sid, { resolve });
        serveLink.push(
          {
            t: "open",
            s: sid,
            visitor: {
              owner_id: OWNER_USER_ID,
              user_id: GUEST_USER_ID,
              display_name: "Guest E2E",
              username: "guest_e2e",
              group_id: null,
              share_id: shareId,
              resource_kind: resourceKind,
              resource_key: resourceKey,
              permission: "operate",
              client: { node_id: GUEST_NODE, kind: "desktop", name: "Guest laptop" },
            },
          },
          Buffer.from(hello, "utf8"),
        );
      });
    },
    listen: () =>
      new Promise((done) =>
        server.listen(0, "127.0.0.1", () => {
          port = server.address().port;
          done(port);
        }),
      ),
    close() {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      server.close();
    },
  };
}
