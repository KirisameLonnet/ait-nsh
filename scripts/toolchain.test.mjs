import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { toolchainEnv } from "./toolchain.mjs";

const home = path.join(path.sep, "home", "dev");
const isolated = path.join(home, ".local", "share", "rustup-nsh", "bin");
const local = path.join(home, ".local", "bin");
const env = { PATH: "/usr/bin", LANG: "C" };

test("installed toolchain directories come first, the isolated Rust before the rest", () => {
  const result = toolchainEnv({ env, home, exists: () => true });
  assert.equal(result.PATH, [isolated, local, "/usr/bin"].join(path.delimiter));
  assert.equal(result.LANG, "C");
});

test("a machine without them keeps its own PATH", () => {
  assert.deepEqual(toolchainEnv({ env, home, exists: () => false }), env);
  assert.equal(toolchainEnv({ env: {}, home, exists: () => false }).PATH, "");
});
