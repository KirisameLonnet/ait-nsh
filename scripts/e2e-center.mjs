// A local account center for the `account` suite: the HTTP API, the browser's authorization page
// and an `ait-hub-v1` Hub that carries sessions to one temporary aitd. It knows no real service.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const OWN_NODE = "00000000-0000-4000-8000-000000000001";
const PHONE_NODE = "00000000-0000-4000-8000-000000000002";
const HOST_NODE = "00000000-0000-4000-8000-000000000003";
const FEATURES = ["lease", "hosts", "state", "credit", "download"];

const hex = (bytes) => randomBytes(bytes).toString("hex");
const base64url = (value) => Buffer.from(value).toString("base64url");

/** One server-side WebSocket message, unmasked. */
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

/** Reads the client's masked frames into whole messages. */
function wsReader(onMessage) {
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

/**
 * `host` is the daemon the Hub reaches: `{ port(), token, serverId, name }`. `events` counts what
 * happened, and `next(name)` resolves with the next time `name` happens.
 */
export function createCenter({ host, log = () => {} }) {
  const tokens = new Set();
  const tickets = new Set();
  const codes = new Map();
  const events = [];
  const waiting = [];
  const sockets = new Set();
  let nodes = [
    { id: OWN_NODE, display_name: "This computer", platform: "linux", host_id: null },
    { id: PHONE_NODE, display_name: "Old phone", platform: "ios", host_id: null },
    { id: HOST_NODE, display_name: host.name, platform: "linux", host_id: "h-1" },
  ];
  let registrations = 0;

  const happened = (name) => {
    events.push(name);
    log(name);
    for (const one of waiting.splice(0)) {
      if (one.name === name) one.done();
      else waiting.push(one);
    }
  };

  function login(refreshed) {
    // Inside the 7 days in which the app renews, so it renews at once.
    const seconds = 3600;
    const claims = { sub: "user-1", oidc_session: "oidc-1", exp: Math.floor(Date.now() / 1000) + seconds + (refreshed ? 60 : 0), serial: hex(4) };
    const token = `h.${base64url(JSON.stringify(claims))}.sig`;
    if (refreshed) tokens.clear();
    tokens.add(token);
    return { access_token: token, expires_in: seconds, user: { id: "u-1", display_name: "Ada E2E", email: "ada@example.invalid" } };
  }

  const ticket = () => {
    const value = hex(32);
    tickets.add(value);
    return value;
  };
  const grant = () => ({ hub_ticket: ticket(), hub_path: "/v1/hub", protocol: "ait-hub-v1", hub_features: [...FEATURES, "bulk"] });

  function route(method, path, body, request) {
    if (method === "GET" && path === "/v1/auth/providers") {
      return [200, { authing_enabled: true, native_login_enabled: true, session_refresh_enabled: true }];
    }
    if (method === "POST" && path === "/v1/auth/client/exchange") {
      const challenge = codes.get(body.code);
      codes.delete(body.code);
      const proven = challenge && createHash("sha256").update(body.code_verifier ?? "").digest("base64url") === challenge;
      if (!proven) return [400, { error: { code: "invalid_grant", message: "Unknown code." } }];
      happened("exchange");
      return [200, login(false)];
    }
    const bearer = request.headers.authorization?.replace(/^Bearer /, "");
    if (!tokens.has(bearer)) return [401, { error: { code: "unauthorized", message: "Sign in again." } }];
    if (method === "POST" && path === "/v1/auth/refresh") {
      const answer = login(true);
      happened("refresh");
      return [200, answer];
    }
    if (method === "GET" && path === "/v1/me") return [200, { email: "ada@example.invalid", display_name: "Ada E2E", expires_at: null }];
    if (path === "/v1/nodes/register" || path.endsWith("/hub-tickets")) {
      if (!request.headers["x-ait-device-proof"]) return [403, { error: { code: "bad_proof", message: "No device proof." } }];
    }
    if (method === "POST" && path === "/v1/nodes/register") {
      registrations += 1;
      happened("register");
      return [200, {
        node_id: OWN_NODE, node_session_id: `ns-${registrations}`, host_id: null, control_required: false,
        hub_features: [...FEATURES, "bulk"], hub_ticket: ticket(), hub_path: "/v1/hub", hub_ep: "access", hub_expires_in_seconds: 30,
      }];
    }
    if (method === "POST" && path.endsWith("/hub-tickets")) {
      happened("ticket");
      return [200, grant()];
    }
    if (method === "POST" && path.endsWith("/renew")) return [200, {}];
    if (method === "DELETE" && path.startsWith("/v1/node-sessions/")) {
      happened("release");
      return [204, null];
    }
    if (method === "GET" && path === "/v1/nodes") return [200, nodes];
    if (method === "DELETE" && path.startsWith("/v1/nodes/")) {
      const id = path.slice("/v1/nodes/".length);
      nodes = nodes.filter((node) => node.id !== id);
      happened(`remove-node ${id}`);
      return [204, null];
    }
    return [404, { error: { code: "not_found", message: path } }];
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://center");
    const path = url.pathname.replace(/^\/api/, "");
    // The page the system browser would show: it sends the browser back at once.
    if (path === "/v1/auth/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri"));
      back.searchParams.set("state", url.searchParams.get("state"));
      if (url.searchParams.has("fail")) back.searchParams.set("error", "authing_unavailable");
      else {
        const code = hex(32);
        codes.set(code, url.searchParams.get("code_challenge"));
        back.searchParams.set("code", code);
      }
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
    if (!request.url.endsWith("/v1/hub") || !tickets.delete(credential)) {
      return socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    }
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    serveLink(socket);
  });

  /** One link: no resume, so a lost one is made again with a new ticket. */
  function serveLink(socket) {
    const sessions = new Map();
    let sent = 0;
    let linked = false;
    const write = (header, payload) => {
      if (!socket.destroyed) socket.write(wsFrame(2, hubFrame(header, payload)));
    };
    const push = (header, payload) => write({ ...header, seq: ++sent }, payload);
    const end = () => {
      sockets.delete(socket);
      for (const session of sessions.values()) session.daemon.close();
      sessions.clear();
      socket.destroy();
    };
    socket.on("error", end);
    socket.on("close", end);

    function open(header, payload) {
      if (header.to?.node !== HOST_NODE) return push({ t: "close", s: header.s, code: "peer_gone" });
      const daemon = new WebSocket(`ws://127.0.0.1:${host.port()}/v1/ws`, { headers: { authorization: `Bearer ${host.token}` } });
      daemon.binaryType = "arraybuffer";
      const session = { daemon, received: 0, accepted: false, early: [] };
      sessions.set(header.s, session);
      daemon.onopen = () => {
        daemon.send(payload.toString("utf8"));
        for (const one of session.early.splice(0)) daemon.send(one);
        happened("session");
      };
      daemon.onmessage = ({ data }) => {
        const text = typeof data === "string";
        const bytes = Buffer.from(data);
        if (!session.accepted) {
          session.accepted = true;
          push({ t: "accept", s: header.s, w: 1024 * 1024 }, bytes);
        } else push({ t: "msg", s: header.s, pt: text ? "text" : "binary" }, bytes);
      };
      daemon.onclose = () => {
        if (sessions.delete(header.s)) push({ t: "close", s: header.s, code: "peer_gone" });
      };
    }

    socket.on(
      "data",
      wsReader((message) => {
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
            t: "welcome", v: 1, link: `link-${hex(4)}`, resumed: false, recv: 0, resume_token: hex(16), node_id: OWN_NODE,
            grace_seconds: 60, ping_seconds: 20, max_payload: 1048576, f: header.f.filter((one) => FEATURES.includes(one)), center_methods: [],
          });
          const hosts = [{
            host_id: "h-1", node_id: HOST_NODE, server_id: host.serverId, instance_id: "i-1", name: host.name,
            platform: "linux", state: "online", offline_since: null, f: ["download"],
          }];
          return push({ t: "hosts", ver: 1, full: true }, Buffer.from(JSON.stringify({ hosts })));
        }
        if (header.t === "ping") write({ t: "pong", n: header.n });
        else if (header.t === "call") push({ t: "reply", id: header.id }, Buffer.from('{"result":{}}'));
        else if (header.t === "open") open(header, payload);
        else if (header.t === "msg") {
          const session = sessions.get(header.s);
          if (!session) return;
          const data = header.pt === "text" ? payload.toString("utf8") : Buffer.from(payload);
          if (session.daemon.readyState === WebSocket.OPEN) session.daemon.send(data);
          else session.early.push(data);
          session.received += payload.length;
          write({ t: "credit", s: header.s, c: session.received });
        } else if (header.t === "close") {
          const session = sessions.get(header.s);
          sessions.delete(header.s);
          session?.daemon.close();
        }
      }),
    );
  }

  return {
    events,
    count: (name) => events.filter((one) => one === name).length,
    /** Resolves once `name` has happened at least `times`. */
    async reached(name, times = 1) {
      while (events.filter((one) => one === name).length < times) {
        await new Promise((done) => waiting.push({ name, done }));
      }
    },
    /** Cuts every Hub link. */
    cut() {
      for (const socket of sockets) socket.destroy();
    },
    listen: () => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port))),
    close() {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      server.close();
    },
  };
}
