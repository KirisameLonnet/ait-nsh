// What the desktop and browser suites of `scripts/e2e.mjs` need beside the daemon: a home of
// their own, a temporary `sshd` with keys made for this run, a page server and an MCP client.
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { userInfo } from "node:os";
import path from "node:path";

function script(file, text) {
  writeFileSync(file, `#!/bin/sh\n${text}\n`);
  chmodSync(file, 0o755);
  return file;
}

/**
 * The app's `SHELL` and `PATH`: a shell that reads none of the user's files and gives `home` as the
 * `HOME` of what the app starts, and an `ssh` that reads only the configuration of this run
 * (OpenSSH ignores `HOME`). The app and the build tools keep their own `HOME`.
 */
export function appShell(root, home, searchPath) {
  const bin = path.join(root, "bin");
  mkdirSync(bin, { recursive: true });
  const config = path.join(root, "ssh_config");
  writeFileSync(config, "");
  script(path.join(bin, "ssh"), `exec /usr/bin/ssh -F '${config}' "$@"`);
  const shell = script(path.join(bin, "fake-sh"), `export HOME='${home}'\nshift 2\nexec /bin/sh -c "$1"`);
  return { SHELL: shell, PATH: `${bin}:${searchPath}`, config };
}

function keygen(file) {
  const made = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  if (made.status !== 0) throw new Error(`ssh-keygen: ${made.stderr}`);
  return file;
}

const user = userInfo().username;

/**
 * `sshd` on `port` of the loopback for this run's key alone. The configuration names three hosts:
 * `e2e-remote` works, `e2e-unknown` has no known host key, `e2e-denied` has a key `sshd` refuses.
 */
export async function startSshd(root, port, config) {
  const directory = path.join(root, "ssh");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = (name) => path.join(directory, name);
  const host = keygen(file("host_key"));
  const identity = keygen(file("identity"));
  const other = keygen(file("other"));
  writeFileSync(file("authorized_keys"), readFileSync(`${identity}.pub`), { mode: 0o600 });
  writeFileSync(file("known_hosts"), `[127.0.0.1]:${port} ${readFileSync(`${host}.pub`, "utf8")}`);
  writeFileSync(file("no_hosts"), "");
  writeFileSync(
    file("sshd_config"),
    [
      `Port ${port}`,
      "ListenAddress 127.0.0.1",
      `HostKey ${host}`,
      `AuthorizedKeysFile ${file("authorized_keys")}`,
      "PasswordAuthentication no",
      "KbdInteractiveAuthentication no",
      "UsePAM no",
      "StrictModes no",
      "PidFile none",
    ].join("\n"),
  );
  const alias = (name, key, hosts) =>
    [
      `Host ${name}`,
      "  HostName 127.0.0.1",
      `  Port ${port}`,
      `  User ${user}`,
      `  IdentityFile ${key}`,
      "  IdentitiesOnly yes",
      "  IdentityAgent none",
      `  UserKnownHostsFile ${hosts}`,
      "  GlobalKnownHostsFile /dev/null",
      "  StrictHostKeyChecking yes",
    ].join("\n");
  writeFileSync(
    config,
    [
      alias("e2e-remote", identity, file("known_hosts")),
      alias("e2e-unknown", identity, file("no_hosts")),
      alias("e2e-denied", other, file("known_hosts")),
    ].join("\n"),
  );
  const server = spawn("/usr/bin/sshd", ["-D", "-e", "-f", file("sshd_config")], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  await new Promise((resolve, reject) => {
    let said = "";
    server.stderr.on("data", (chunk) => {
      said += chunk;
      if (said.includes("Server listening")) resolve();
    });
    server.once("exit", () => reject(new Error(`sshd did not start: ${said}`)));
  });
  return server;
}

/** The processes whose command line contains `text`, as `[pid, command]`. */
export function processes(text) {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .flatMap((name) => {
      try {
        const command = readFileSync(`/proc/${name}/cmdline`, "utf8").replaceAll("\0", " ");
        const stat = readFileSync(`/proc/${name}/stat`, "utf8");
        const state = stat.slice(stat.lastIndexOf(")") + 2)[0];
        return command.includes(text) && state !== "Z" ? [[Number(name), command]] : [];
      } catch {
        return [];
      }
    });
}

export const alive = (pid) => processes("").some(([one]) => one === pid);

/** Resolves once `condition` holds; this script's own waiting, for other processes. */
export async function until(condition, what, milliseconds = 20_000) {
  const deadline = Date.now() + milliseconds;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`never: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The page the browser tests open: a button that says it was pressed. */
export function pageServer(port) {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html", connection: "close" });
    response.end(
      `<!doctype html><title>E2E page</title><h1>Marker ${port}</h1>` +
        `<button onclick="document.getElementById('out').textContent='pressed by the agent'">Press me</button>` +
        `<p id="out">not pressed</p>`,
    );
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

/** Calls one tool of the daemon's MCP endpoint as the Agent `agentId`. */
export async function mcp(port, token, agentId, name, args) {
  const response = await fetch(`http://127.0.0.1:${port}/mcp/agents`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-ait-agent-id": agentId,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await response.text();
  const answer = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((one) => one.startsWith("data:")).slice(5));
  if (!answer.result || answer.result.isError) throw new Error(`${name}: ${text.slice(0, 600)}`);
  return answer.result;
}
