// A TCP proxy between the app and the daemon that reads the client's WebSocket frames: it counts
// the answers to permissions, the messages sent and the agents created, and can lose a permission
// answer on the way in or lose the confirmation of any of them.
import { connect, createServer } from "node:net";

const RESOLVE = "agent.permission.resolve.request";
const COUNTED = [
  "agent.message.send.request",
  "agent.create.request",
  "agent.cancel.request",
  "agent.timeline.export.request",
  "agent.timeline.export.cancel.request",
];

/** Splits a WebSocket byte stream into frames: `raw` to forward, `text` when it is a text frame. */
function frames(onFrame) {
  let buffered = Buffer.alloc(0);
  let message = [];
  let opcode = 0;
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
      const masked = (buffered[1] & 0x80) !== 0;
      const start = at + (masked ? 4 : 0);
      if (buffered.length < start + length) return;
      const raw = buffered.subarray(0, start + length);
      const payload = Buffer.from(raw.subarray(start));
      if (masked) payload.forEach((byte, i) => (payload[i] = byte ^ raw[at + (i % 4)]));
      buffered = buffered.subarray(start + length);
      const final = (raw[0] & 0x80) !== 0;
      const kind = raw[0] & 0x0f;
      if (kind >= 8) {
        onFrame(raw, null);
        continue;
      }
      if (kind !== 0) opcode = kind;
      message.push(payload);
      // Fragments are only forwarded here; the whole text comes with the last one.
      onFrame(raw, final && opcode === 1 ? Buffer.concat(message).toString("utf8") : null);
      if (final) message = [];
    }
  };
}

const parse = (text) => {
  try {
    return text == null ? null : JSON.parse(text);
  } catch {
    return null;
  }
};

/** Takes the HTTP head off a stream, then hands the rest on. */
function afterHead(onHead, onRest) {
  let head = Buffer.alloc(0);
  let done = false;
  return (chunk) => {
    if (done) return onRest(chunk);
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf("\r\n\r\n");
    if (end < 0) return;
    done = true;
    onHead(head.subarray(0, end + 4));
    const rest = head.subarray(end + 4);
    if (rest.length > 0) onRest(rest);
  };
}

/**
 * `plan` says what happens to the n-th answer the app sends: `"pass"`, `"lose-request"` (the daemon
 * never gets it) or `"lose-reply"` (the daemon gets it, the app never hears back). Both losses drop
 * the connection and refuse new ones until `online()`.
 *
 * `loseReply(method)` loses the confirmation of the next such request: the daemon gets it, then the
 * connection drops and the app's first attempt to come back is refused.
 */
export function createProxy({ target, plan = [], log = () => {} }) {
  const open = new Set();
  const answers = [];
  const requests = [];
  const losing = new Set();
  const holding = new Set();
  const held = [];
  let refuse = 0;
  let offline = false;

  const cut = () => {
    for (const end of open) end();
  };

  const server = createServer((client) => {
    if (offline) return client.destroy();
    if (refuse > 0) {
      refuse -= 1;
      return client.destroy();
    }
    const daemon = connect(target(), "127.0.0.1");
    let muted = false;
    let awaiting = null;
    const end = () => {
      open.delete(end);
      client.destroy();
      daemon.destroy();
    };
    open.add(end);
    for (const socket of [client, daemon]) {
      socket.on("error", end);
      socket.on("close", end);
    }

    const fromClient = frames((raw, text) => {
      const request = parse(text);
      if (COUNTED.includes(request?.method)) {
        requests.push({ method: request.method, params: request.params });
        log(`${request.method} ${requests.filter((one) => one.method === request.method).length}`);
        if (losing.delete(request.method)) {
          muted = true;
          awaiting = request.request_id;
        }
        if (holding.delete(request.method)) {
          held.push({ daemon, raw });
          log(`holding ${request.method}`);
          return;
        }
      }
      if (request?.method !== RESOLVE) return daemon.write(raw);
      const treatment = plan[answers.length] ?? "pass";
      answers.push({ treatment, params: request.params });
      log(`answer ${answers.length} (${treatment}): ${request.params.response.behavior}`);
      if (treatment === "lose-request") {
        offline = true;
        return cut();
      }
      if (treatment === "lose-reply") {
        offline = true;
        muted = true;
        awaiting = request.request_id;
      }
      daemon.write(raw);
    });
    const fromDaemon = frames((raw, text) => {
      if (!muted) return client.write(raw);
      // The daemon has acted on the answer once its response exists.
      if (parse(text)?.request_id === awaiting) {
        log("the daemon answered; the connection drops before the app hears it");
        if (!offline) refuse = 1;
        cut();
      }
    });

    let isWebSocket = true;
    client.on(
      "data",
      afterHead(
        (head) => {
          const text = head.toString("latin1");
          isWebSocket = /upgrade:\s*websocket/i.test(text);
          // Compression would hide the frames.
          const plain = text
            .replace(/^sec-websocket-extensions:.*\r\n/gim, "")
            // The daemon only answers to its own address.
            .replace(/^(host|origin):(.*?):\d+(?=\r$)/gim, `$1:$2:${target()}`);
          daemon.write(plain, "latin1");
        },
        (chunk) => (isWebSocket ? fromClient(chunk) : daemon.write(chunk)),
      ),
    );
    daemon.on(
      "data",
      afterHead(
        (head) => client.write(head),
        (chunk) => (isWebSocket ? fromDaemon(chunk) : client.write(chunk)),
      ),
    );
  });

  return {
    answers,
    requests,
    loseReply: (method) => losing.add(method),
    holdNext: (method) => holding.add(method),
    releaseHeld() {
      while (held.length > 0) {
        const item = held.shift();
        if (!item.daemon.destroyed) item.daemon.write(item.raw);
      }
    },
    listen: (port) => new Promise((done) => server.listen(port, "127.0.0.1", done)),
    offline() {
      offline = true;
      cut();
    },
    online() {
      offline = false;
    },
    close() {
      cut();
      server.close();
    },
  };
}
