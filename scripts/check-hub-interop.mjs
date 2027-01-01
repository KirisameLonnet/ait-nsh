#!/usr/bin/env node
// Checks the client core's Hub frames and device proofs against the upstream TypeScript client.
// `ext/ait-client-core/src/hub/vectors/rust.json` holds what Rust sends and is checked here;
// `ts.json` holds what upstream sends and is checked by the Rust tests. To renew them:
//   AIT_UPDATE_VECTORS=1 cargo test --manifest-path ext/Cargo.toml -p ait-client-core vectors
//   node scripts/check-hub-interop.mjs --update
import assert from "node:assert/strict";
import { createPublicKey, verify, webcrypto } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const root = new URL("../", import.meta.url);
const upstream = new URL("vendor/ait/packages/client/src/", root);
const vectors = new URL("ext/ait-client-core/src/hub/vectors/", root);
const update = process.argv.includes("--update");

// Loads the upstream sources as they are, without installing or building anything.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@ait/protocol/publication") {
      const stub = "data:text/javascript,export const DeviceAuthorizationSchema = null;";
      return { url: stub, shortCircuit: true };
    }
    const source = context.parentURL && new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
    if (specifier.startsWith(".") && source && existsSync(source)) {
      return { url: source.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".ts")) return next(url, context);
    const text = readFileSync(fileURLToPath(url), "utf8");
    const source = stripTypeScriptTypes(text, { mode: "transform" });
    return { format: "module", source, shortCircuit: true };
  },
});

const { decodeHubFrame, encodeHubFrame } = await import(new URL("hub/frame.ts", upstream).href);
const { inflateHubPayload } = await import(new URL("hub/inflate.ts", upstream).href);
const { AccountSessionManager } = await import(new URL("account-session.ts", upstream).href);

const read = (name) => JSON.parse(readFileSync(new URL(name, vectors), "utf8"));
const bytes = (hex) => new Uint8Array(Buffer.from(hex, "hex"));
const hex = (data) => Buffer.from(data).toString("hex");
const utf8 = (text) => new TextEncoder().encode(text);

const AT = 1_800_000_000;
const NONCE = "nonce-1";
const PROOFS = {
  register: ["/v1/nodes/register", { registration_id: "registration-1" }],
  ticket: ["/v1/node-sessions/node-session-1/hub-tickets", {}],
  bulk: ["/v1/node-sessions/node-session-1/hub-tickets", { lane: "bulk" }],
};

/** The proof header upstream builds for a request, signed by `signer`. */
async function upstreamProof(name, sign) {
  const [path, body] = PROOFS[name];
  const now = Date.now;
  Date.now = () => AT * 1000;
  try {
    const manager = new AccountSessionManager({
      randomUUID: () => NONCE,
      deviceName: "Test device",
      installationId: "installation-1",
      deviceSigner: { kind: "desktop", sign },
    });
    return (await manager.deviceProof(path, body))["X-Ait-Device-Proof"];
  } finally {
    Date.now = now;
  }
}

const EXPECTED = {
  hello: [{ t: "hello", v: 1, resume: null, f: ["lease", "credit"] }],
  resume: [{ t: "hello", v: 1, resume: { link: "link-1", recv: 7 } }],
  ack: [{ t: "ack", a: 9 }],
  ping: [{ t: "ping", n: 3 }],
  state: [{ t: "state", visible: true, focus: { host: "host-1", agent: "agent-1" } }],
  credit: [{ t: "credit", s: "s1", c: 4096 }],
  call: [{ t: "call", seq: 1, id: "c1", method: "share.subscribe" }, "{}"],
  open: [
    {
      t: "open",
      seq: 2,
      s: "s1",
      to: { node: "node-1" },
      share: "share-1",
      k: "download",
      w: 1024,
      za: true,
    },
    "token",
  ],
  msg: [{ t: "msg", seq: 3, s: "s1", pt: "text" }, "h\u00e9llo"],
  close: [{ t: "close", seq: 4, s: "s1", code: "done" }],
};

async function checkRust() {
  const rust = read("rust.json");
  assert.deepEqual(
    rust.frames.map((frame) => frame.name),
    Object.keys(EXPECTED),
  );
  for (const frame of rust.frames) {
    const [header, payload = ""] = EXPECTED[frame.name];
    const decoded = decodeHubFrame(bytes(frame.hex));
    assert.deepEqual(decoded.header, header, frame.name);
    assert.equal(hex(decoded.payload), hex(utf8(payload)), frame.name);
  }
  for (const proof of rust.proofs) {
    const [kind, publicKey, , , signature] = proof.header.split(".");
    assert.equal(kind, "desktop");
    const point = bytes(publicKey);
    const key = createPublicKey({
      format: "jwk",
      key: {
        kty: "EC",
        crv: "P-256",
        x: Buffer.from(point.subarray(1, 33)).toString("base64url"),
        y: Buffer.from(point.subarray(33)).toString("base64url"),
      },
    });
    // Upstream signs its own text: Rust's signature must be one of exactly that text.
    const header = await upstreamProof(proof.name, async (message) => {
      const options = { key, dsaEncoding: "ieee-p1363" };
      assert.ok(verify("sha256", message, options, bytes(signature)), proof.name);
      return { publicKey: point, signature: bytes(signature) };
    });
    assert.equal(header, proof.header, proof.name);
  }
  return rust.frames.length + rust.proofs.length;
}

async function upstreamVectors() {
  const welcome = {
    t: "welcome",
    v: 1,
    link: "link-1",
    resumed: false,
    recv: 0,
    resume_token: "token-1",
    node_id: "node-0",
    grace_seconds: 60,
    ping_seconds: 20,
    max_payload: 1048576,
    f: ["lease", "credit"],
    win: 1048576,
  };
  const redirect = { node: "node-1", hub_url: "wss://dp.example/v1/hub", center: "c", epoch: 1 };
  const large = "compressed ".repeat(200);
  const frames = [
    ["welcome", welcome],
    ["accept", { t: "accept", seq: 1, s: "s1", w: 65536, za: true }, "first"],
    ["msg", { t: "msg", seq: 2, s: "s1", pt: "binary" }, "\u0000\u00ff"],
    ["compressed", { t: "msg", seq: 3, s: "s1", pt: "text", z: true }, large],
    ["redirect", { t: "close", seq: 4, s: "s1", code: "redirect", redirect }],
    ["credit", { t: "credit", s: "s1", c: 12 }],
    ["ack", { t: "ack", a: 5 }],
    ["pong", { t: "pong", n: 3 }],
  ].map(([name, header, content = ""]) => {
    const payload = header.z ? deflateRawSync(utf8(content)) : utf8(content);
    return { name, hex: hex(encodeHubFrame(header, payload)), content: hex(utf8(content)) };
  });

  const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  const publicKey = new Uint8Array(await webcrypto.subtle.exportKey("raw", pair.publicKey));
  const sign = async (message) => ({
    publicKey,
    signature: new Uint8Array(
      await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message),
    ),
  });
  const proofs = [];
  for (const name of ["register", "bulk"]) {
    proofs.push({ name, header: await upstreamProof(name, sign) });
  }
  return { frames, proofs };
}

if (update) {
  writeFileSync(new URL("ts.json", vectors), `${JSON.stringify(await upstreamVectors(), null, 2)}\n`);
}
const committed = read("ts.json");
const now = await upstreamVectors();
// Signatures differ from run to run, and so would compressed bytes across zlib versions: what
// must hold is that upstream still reads the committed frames as they were made.
assert.deepEqual(
  committed.frames.map((frame) => frame.name),
  now.frames.map((frame) => frame.name),
);
for (const [index, frame] of committed.frames.entries()) {
  const decoded = decodeHubFrame(bytes(frame.hex));
  const content = decoded.header.z
    ? await inflateHubPayload(decoded.payload, 1024 * 1024)
    : decoded.payload;
  assert.equal(hex(content), frame.content, frame.name);
  assert.deepEqual(decoded.header, decodeHubFrame(bytes(now.frames[index].hex)).header, frame.name);
}
const checked = await checkRust();
console.log(`hub interop: ${checked} Rust and ${committed.frames.length} upstream vectors agree`);
