#!/usr/bin/env node
// Captures dark & light screenshots (1280px and 420px) of all major Ait views
// inside an isolated virtual X11 display via `xvfb-run` + `nsh test --target linux`.
// Never opens windows on DISPLAY=:0, never connects to 127.0.0.1:7316 or real providers.
//
// Usage:
//   node scripts/shots.mjs                     capture all scenes into target/shots/
//   node scripts/shots.mjs shell stream        capture only matching scenes

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toolchainEnv } from "./toolchain.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const shotsDir = path.join(repository, "target/shots");
mkdirSync(shotsDir, { recursive: true });

// Pass the absolute output directory to capture.test.ts via a generated TS module
// (NSH tests do not inherit process.env).
const outModule = path.join(repository, "scripts/shots/out.generated.ts");
writeFileSync(outModule, `export const SHOTS_DIR = ${JSON.stringify(shotsDir)};\n`);

const filters = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
const nshArgs = ["test", "--target", "linux", process.env.SHOTS_TEST ?? "scripts/shots/capture.test.ts"];
for (const name of filters) {
  nshArgs.push("--filter", name);
}

const sandbox = mkdtempSync(path.join(tmpdir(), "ait-shots-"));
const dataDir = path.join(sandbox, "data");
const configDir = path.join(sandbox, "config");
mkdirSync(dataDir, { recursive: true });
mkdirSync(configDir, { recursive: true });

const env = {
  ...toolchainEnv(),
  CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? "3",
  GDK_BACKEND: "x11",
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
  XDG_DATA_HOME: dataDir,
  XDG_CONFIG_HOME: configDir,
};
// Ensure nothing can accidentally target the user's desktop display.
delete env.DISPLAY;
delete env.WAYLAND_DISPLAY;

try {
  const result = spawnSync(
    "xvfb-run",
    ["-a", "-s", "-screen 0 1440x960x24", "nsh", ...nshArgs],
    {
      cwd: repository,
      env,
      stdio: "inherit",
    },
  );
  if (result.error) console.error(result.error.message);
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(outModule, { force: true });
  rmSync(sandbox, { recursive: true, force: true });
}
