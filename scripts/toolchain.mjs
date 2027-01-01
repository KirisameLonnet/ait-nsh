// Puts the isolated Rust toolchain and the `nsh` command first on PATH when they are installed;
// elsewhere, as in CI, the caller's PATH is used as it is.
//
//   node scripts/toolchain.mjs <command> [args…]   run a command with that PATH
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The environment for `cargo` and `nsh`, with the installed toolchain directories first. */
export function toolchainEnv({ env = process.env, home = homedir(), exists = existsSync } = {}) {
  const directories = [
    path.join(home, ".local", "share", "rustup-nsh", "bin"),
    path.join(home, ".local", "bin"),
  ].filter(exists);
  return { ...env, PATH: [...directories, env.PATH].filter(Boolean).join(path.delimiter) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, ...args] = process.argv.slice(2);
  if (!command) {
    console.error("usage: node scripts/toolchain.mjs <command> [args…]");
    process.exitCode = 2;
  } else {
    const result = spawnSync(command, args, { stdio: "inherit", env: toolchainEnv() });
    if (result.error) console.error(result.error.message);
    process.exitCode = result.status ?? 1;
  }
}
