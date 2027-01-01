// Writes src/vectors.json: messages made by the upstream client itself, for the tests to compare.
//
//   node ext/ait-wire/tools/gen-vectors.mjs --node-modules <dir>
//
// The signatures and the keys are new on every run.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateRawSync } from "node:zlib";

const crate = resolve(import.meta.dirname, "..");
const packages = resolve(crate, "../../vendor/ait/packages");
const flag = process.argv.indexOf("--node-modules");
if (flag < 0) throw new Error("--node-modules <dir> is required");
const require = createRequire(join(resolve(process.argv[flag + 1]), "x.js"));
const hex = (bytes) => Buffer.from(bytes).toString("hex");

async function upstream() {
  const directory = mkdtempSync(join(tmpdir(), "ait-vectors-"));
  try {
    const outfile = join(directory, "upstream.mjs");
    await require("esbuild").build({
      stdin: {
        contents: `export { createDaemonConnection } from "${packages}/client/src/protocol/connection.ts";
          export { encodeHubFrame } from "${packages}/client/src/hub/frame.ts";
          export { encodeTerminalStreamFrame, encodeTerminalResizePayload } from "${packages}/protocol/src/binary-frames/terminal.ts";
          export { encodeFileTransferFrame } from "${packages}/protocol/src/binary-frames/file-transfer.ts";`,
        resolveDir: directory,
      },
      bundle: true,
      platform: "node",
      format: "esm",
      outfile,
      tsconfigRaw: "{}",
      plugins: [
        {
          name: "ait",
          setup(build) {
            build.onResolve({ filter: /^@ait\/protocol\// }, ({ path }) => ({
              path: `${packages}/protocol/src/${path.slice("@ait/protocol/".length)}.ts`,
            }));
            build.onResolve({ filter: /^zod/ }, ({ path }) => ({ path: require.resolve(path) }));
          },
        },
      ],
    });
    return await import(outfile);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

/** A connection over a transport that records what is sent. */
function connect(api, features, mode = "auto") {
  const sockets = [];
  const connection = api.createDaemonConnection(
    () => {
      const on = {};
      const socket = {
        on,
        sent: [],
        send: (data) => socket.sent.push(data),
        close() {},
        ...Object.fromEntries(
          ["Open", "Close", "Error", "Message"].map((name) => [
            `on${name}`,
            (handler) => {
              on[name] = handler;
              return () => {};
            },
          ]),
        ),
      };
      sockets.push(socket);
      return socket;
    },
    { url: "ws://127.0.0.1:7316/v1/ws", mode },
  );
  for (const socket of sockets) socket.on.Open();
  connection.send({ type: "hello", clientId: "client-1" });
  const hellos = sockets.map((socket) => socket.sent.shift());
  for (const [index, socket] of sockets.entries()) {
    const { capabilities } = JSON.parse(hellos[index]);
    socket.on.Message(
      JSON.stringify({
        type: "server_info",
        connection_id: `connection-${index}`,
        info: {
          server_id: "server-1",
          instance_id: "instance-1",
          protocol: { major: 1, minor: 0 },
          features,
          implemented_capabilities: JSON.parse(hellos[0]).capabilities,
        },
        negotiated_capabilities: capabilities,
      }),
      false,
    );
  }
  return { connection, sockets, hellos };
}

const MESSAGES = [
  { type: "agent.list.request", requestId: "r-1", limit: 5 },
  { type: "agent.permission.resolve.request", requestId: "perm-1", agentId: "a", response: { behavior: "allow" } },
  { type: "agent.side_question.ask.request", requestId: "ask-1", agentId: "a", text: "Why?" },
  { type: "terminal.input", terminalId: "t", message: { type: "input", data: "ls\r" } },
  { type: "session.events.set_subscription.request", requestId: "r-2", events: ["agent.attention.required", "project.update"] },
  { type: "browser.host.register.request", requestId: "r-3", hostKind: "nsh", workspaceScoped: true, supportedCommands: ["snapshot"] },
  { type: "browser.automation.execute.response", payload: { requestId: "call-1", ok: false, error: { code: "browser_denied", message: "No", retryable: false } } },
];

async function proof(purpose, at, nonce) {
  const { privateKey, publicKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const text = ["ait-device-v1", ...purpose, "web", at, nonce].join("\n");
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(text),
  );
  const raw = await crypto.subtle.exportKey("raw", publicKey);
  return { text, header: ["web", hex(raw), at, nonce, hex(signature)].join(".") };
}

const api = await upstream();
const envelopes = [[], ["workspace-browser-tools-v1"]].flatMap((features) => {
  const { connection, sockets } = connect(api, features);
  const all = MESSAGES.map((message) => {
    connection.send(message);
    return { features, message, wire: JSON.parse(sockets[0].sent.pop()) };
  });
  connection.close();
  return all;
});
const single = connect(api, []);
const split = connect(api, [], "split");

const chunked = connect(api, ["client-message-chunks-v1"]);
const large = { type: "agent.message.send.request", requestId: "big", agentId: "a", text: "x".repeat(1024 * 1024) };
chunked.connection.send(large);
const firstChunk = chunked.sockets[0].sent.pop();
const metadata = { mime: "text/plain", size: 5, encoding: "utf-8", modifiedAt: "2026-01-01T00:00:00Z", fileName: "a.txt" };
const upload = { opcode: 0x10, requestId: "up-1", metadata };
chunked.connection.send(api.encodeFileTransferFrame(upload));
const uploadFrame = chunked.sockets[0].sent.pop();
for (const { connection } of [single, split, chunked]) connection.close();

const hub = [
  [{ t: "hello", v: 1, resume: null, f: ["lease", "hosts"] }],
  [{ t: "hello", v: 1, resume: { link: "l", recv: 7 } }],
  [{ t: "ack", a: 3 }],
  [{ t: "state", visible: true, focus: { host: "h", agent: "a" } }],
  [{ t: "open", seq: 1, s: "s", to: { node: "n" }, share: "x", k: "download", w: 4096 }],
  [{ t: "open", seq: 2, s: "s", to: { node: "n" }, za: true }],
  [{ t: "msg", seq: 3, s: "s", pt: "binary" }, [0, 255, 1]],
  [{ t: "close", seq: 4, s: "s", code: "done" }],
].map(([header, payload = []]) => ({
  header,
  payload: hex(payload),
  frame: hex(api.encodeHubFrame(header, Uint8Array.from(payload))),
}));

const plain = "DEFLATE ".repeat(500);
const vectors = {
  hellos: { single: JSON.parse(single.hellos[0]), split: split.hellos.map((text) => JSON.parse(text)) },
  envelopes,
  chunk: { header: hex(firstChunk.subarray(0, 13)), length: firstChunk.length },
  terminal: [0x01, 0x02, 0x03, 0x04, 0x05].map((opcode) => ({
    opcode,
    frame: hex(api.encodeTerminalStreamFrame({ opcode, slot: 9, payload: "hi" })),
  })),
  resize: hex(api.encodeTerminalResizePayload({ rows: 24, cols: 80, intent: "claim" })),
  files: {
    begin: hex(api.encodeFileTransferFrame(upload)),
    data: hex(api.encodeFileTransferFrame({ opcode: 0x11, requestId: "up-1", payload: "hello" })),
    end: hex(api.encodeFileTransferFrame({ opcode: 0x12, requestId: "up-1" })),
    upload: hex(uploadFrame),
  },
  hub,
  deflate: { plain, compressed: hex(deflateRawSync(plain)) },
  proofs: {
    register: await proof(["register", "install-1", "registration-1", "My Laptop"], 1767225600, "n-1"),
    ticket: await proof(["ticket", "session-1", "bulk"], 1767225601, "n-2"),
  },
};
writeFileSync(join(crate, "src/vectors.json"), `${JSON.stringify(vectors, null, 1)}\n`);
process.exit(0);
