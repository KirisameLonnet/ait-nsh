// The real app against a real daemon: for each suite, starts `resources/bin/aitd` on a temporary
// directory and a free port, seeds a project and a workspace, and runs that test file. A test asks
// this script, by printing a line, to change files, cut the network or restart the daemon.
//
// Nothing of the user's is used: temporary HOME and data directories, no session bus (so no key
// store), never the default port 7316, and no real provider: the chat suite runs the offline
// Claude Code peer of `vendor/ait`, the other providers point nowhere.
//
// The `desktop` and `adopt` suites let the app keep its own daemon in a temporary directory; the
// `desktop` suite also reaches a second daemon through a temporary `sshd`. The `browser` suite runs
// on the real Linux host on a virtual display (it needs Xvfb and WebKitGTK), where pages run.
//
// `node scripts/e2e.mjs [suite]` runs one suite or all, side by side.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
  alive,
  appShell,
  mcp,
  pageServer,
  processes,
  startSshd,
  until,
} from "./e2e-desktop.mjs";
import { createCenter } from "./e2e-center.mjs";
import { createSharingCenter, ENROLL_TOKEN } from "./e2e-sharing-center.mjs";
import { createProxy } from "./e2e-proxy.mjs";
import { toolchainEnv } from "./toolchain.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const aitd = path.join(repository, "resources/bin/aitd");
const fakeClaude = path.join(
  repository,
  "vendor/ait/crates/provider/claude/tests/fixtures/claude_code.py",
);
/** Where the running suite's test reads how to reach its daemon. */
let generated;
/** What configures a daemon of the caller's, its token among it, never reaches this run. */
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^AITD?_/.test(name)),
);
/** Set per suite. */
let root, home, data, project, appData, desktopData, log;

function directories() {
  root = mkdtempSync(path.join(tmpdir(), "ait-e2e-"));
  [home, data, project, appData, desktopData] = ["home", "data", "project-e2e", "app", "desktop"].map((name) => {
    const directory = path.join(root, name);
    mkdirSync(directory);
    return directory;
  });
  log = path.join(root, "aitd.log");
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createSocket();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const git = (...args) => gitIn(project, ...args);

const gitIn = (cwd, ...args) => {
  const identity = ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid"];
  const result = spawnSync("git", [...identity, ...args], { cwd, env: { ...inherited, HOME: home } });
  if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`);
};

// The daemon's password for this run only.
const token = randomBytes(32).toString("hex");
let daemon;
let port;

let fakeProvider = false;

/** Every provider's program: only the offline peer, and only where a suite asks for it. */
function providers() {
  const names = ["ANTIGRAVITY", "CODEX", "DEEPSEEK_HARNESS", "MINIMAX_CODE", "OMP", "OPENCODE", "PI"];
  return {
    ...Object.fromEntries(names.map((name) => [`AIT_SERVER_${name}_BIN`, "/nonexistent"])),
    AIT_SERVER_CLAUDE_BIN: fakeProvider ? fakeClaude : "/nonexistent",
  };
}

async function startDaemon(extraEnv = {}) {
  daemon = spawn(aitd, ["--data-dir", data, "--listen", `127.0.0.1:${port}`, "run"], {
    env: {
      HOME: home,
      PATH: "/usr/bin:/bin",
      AIT_SERVER_TOKEN: token,
      // A channel of the bot suite names it; the channel stays disabled.
      AIT_SERVER_CREDENTIAL_E2E_TELEGRAM: "0:not-a-real-token",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
      ...providers(),
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [daemon.stdout, daemon.stderr]) stream.on("data", (chunk) => appendFileSync(log, chunk));
  // Ready when it accepts a session.
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      (await connect()).close();
      return;
    } catch (error) {
      if (daemon.exitCode !== null || Date.now() > deadline) {
        throw new Error(`aitd did not start: ${error.message}\n${readFileSync(log, "utf8").slice(-2000)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

async function stopDaemon() {
  if (!daemon || daemon.exitCode !== null) return;
  const gone = new Promise((resolve) => daemon.once("exit", resolve));
  daemon.kill("SIGTERM");
  const force = setTimeout(() => daemon.kill("SIGKILL"), 10_000);
  await gone;
  clearTimeout(force);
}

const METHODS = [
  "project.add.request",
  "workspace.create.request",
  "workspace.title.set.request",
  "agent.create.request",
  "workspace.list.request",
  "agent.list.request",
  "agent.archive.request",
  "agent.message.send.request",
  "agent.finish.wait.request",
  "daemon.config.get.request",
  "daemon.config.set.request",
  "rules.list.request",
  "provider.snapshot.get.request",
  "provider.presets.list.request",
  "provider.presets.save.request",
  "fs.explorer.request",
  "agent.model_preset.context.request",
  "share.list.request",
  "share.set.request",
  "share.remove.request",
];
let workspaceId;

/** A session of the script's own, to seed the daemon. */
function connect(at = port, bearer = token) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${at}/v1/ws`, {
      headers: { authorization: `Bearer ${bearer}` },
    });
    const pending = new Map();
    let next = 0;
    socket.onerror = () => reject(new Error("cannot connect"));
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          type: "hello",
          client_id: "ait-e2e-seed",
          protocol: { major: 1, min_minor: 0, max_minor: 0 },
          capabilities: METHODS,
          required_capabilities: ["connection.single.v1"],
        }),
      );
    socket.onmessage = ({ data: text }) => {
      if (typeof text !== "string") return;
      const message = JSON.parse(text);
      if (message.type === "server_info") {
        resolve({
          close: () => socket.close(),
          request(method, params) {
            const id = `seed-${++next}`;
            socket.send(JSON.stringify({ type: "request", request_id: id, method, params }));
            return new Promise((done, failed) => pending.set(id, { done, failed }));
          },
        });
        return;
      }
      const waiting = pending.get(message.request_id);
      if (!waiting) return;
      pending.delete(message.request_id);
      if (message.type === "error") waiting.failed(new Error(message.message));
      else waiting.done(message.result);
    };
  });
}

async function seed() {
  writeFileSync(path.join(project, "hello.txt"), "hello from the real daemon\n");
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "seed");
  const session = await connect();
  try {
    const added = await session.request("project.add.request", { cwd: project });
    if (!added.project) throw new Error(`project.add: ${added.error}`);
    const created = await session.request("workspace.create.request", {
      idempotencyKey: "e2e-workspace",
      title: "Seeded space",
      source: { kind: "directory", path: project, projectId: added.project.projectId },
    });
    if (!created.workspace) throw new Error(`workspace.create: ${created.error}`);
    workspaceId = created.workspace.id;
  } finally {
    session.close();
  }
}

/** Runs `session` requests of this script's own against the daemon. */
async function direct(work, at, bearer) {
  const session = await connect(at, bearer);
  try {
    return await work(session);
  } finally {
    session.close();
  }
}

/** How many of `proxy.requests` were for `method` and, if given, carried `text`. */
const counted = (proxy, method, text) =>
  proxy.requests.filter(
    (one) => one.method === method && (!text || (one.params.text ?? one.params.initialPrompt) === text),
  ).length;

/** Another daemon of this script, apart from the seeded one; `log` receives what it says. */
function spawnDaemon(directory, listen, logFile, environment) {
  const child = spawn(aitd, ["--data-dir", directory, "--listen", `127.0.0.1:${listen}`, "run"], {
    env: {
      HOME: home,
      PATH: "/usr/bin:/bin",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
      ...providers(),
      ...environment,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => appendFileSync(logFile, chunk));
  return child;
}

async function accepts(at) {
  for (const deadline = Date.now() + 30_000; ; ) {
    try {
      (await connect(at)).close();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/** A workspace in the app's own daemon, reached with the token it wrote. */
async function seedLocal(listen) {
  const bearer = readFileSync(path.join(desktopData, "local-api.token"), "utf8").trim();
  await direct(
    async (session) => {
      const added = await session.request("project.add.request", { cwd: project });
      await session.request("workspace.create.request", {
        idempotencyKey: "e2e-local",
        title: "Local space",
        source: { kind: "directory", path: project, projectId: added.project.projectId },
      });
    },
    listen,
    bearer,
  );
}

/** The app's own daemons of this run. */
const desktopDaemons = () => processes(`--data-dir ${desktopData}`);

async function desktopSuite(listen, shell) {
  const remoteData = path.join(root, "remote");
  const sshPort = await freePort();
  const remotePort = await freePort();
  const sshd = await startSshd(root, sshPort, shell.config);
  const remote = spawnDaemon(remoteData, remotePort, path.join(root, "remote.log"), { AIT_SERVER_TOKEN: token });
  await accepts(remotePort);
  await direct(async (session) => {
    const added = await session.request("project.add.request", { cwd: project });
    const created = await session.request("workspace.create.request", {
      idempotencyKey: "e2e-remote",
      title: "Remote space",
      source: { kind: "directory", path: project, projectId: added.project.projectId },
    });
    workspaceId = created.workspace.id;
  }, remotePort);
  const tunnels = () => processes(`-F ${shell.config}`).filter(([, command]) => command.includes(" -W "));
  return {
    values: { remotePort },
    requests: {
      "@@seed-local": () => seedLocal(listen),
      "@@daemon-running": async (pid) => {
        if (!desktopDaemons().some(([one]) => one === Number(pid))) throw new Error(`${pid} is not the app's aitd`);
        console.log(`script: aitd ${pid} runs on the temporary directory`);
      },
      "@@daemon-gone": async (pid) => {
        await until(() => !alive(Number(pid)), `aitd ${pid} exits`);
        console.log(`script: aitd ${pid} is gone`);
      },
      "@@mark-log": async () => appendFileSync(path.join(desktopData, "daemon.log"), "e2e-log-marker\n"),
      // Cuts the SSH connections; the rename afterwards is seen only over a new one.
      "@@drop-ssh": async () => {
        const before = tunnels().map(([pid]) => pid);
        if (before.length === 0) throw new Error("no SSH connection to cut");
        for (const pid of before) process.kill(pid, "SIGKILL");
        await direct(
          (session) => session.request("workspace.title.set.request", { workspaceId, title: "Back over SSH" }),
          remotePort,
        );
        console.log(`script: cut ${before.length} ssh connection(s)`);
      },
      "@@ssh-closed": async () => {
        await until(() => tunnels().length === 0, "ssh processes end after the host is removed");
        console.log("script: no ssh connection is left");
      },
    },
    close() {
      sshd.kill("SIGKILL");
      remote.kill("SIGKILL");
    },
  };
}

async function adoptSuite(listen) {
  // No token in its environment: it writes `local-api.token`, which is how the app gets in.
  mkdirSync(desktopData, { recursive: true });
  const external = spawnDaemon(desktopData, listen, path.join(desktopData, "daemon.log"), {});
  await until(
    () => existsSync(path.join(desktopData, "daemon.log")) && /listen/i.test(readFileSync(path.join(desktopData, "daemon.log"), "utf8")),
    "the external daemon listens",
    // A busy machine is slow to start it.
    60_000,
  );
  return {
    values: {},
    requests: {
      "@@seed-local": () => seedLocal(listen),
      "@@daemon-pid": async (pid) => {
        if (Number(pid) !== external.pid) throw new Error(`adopted ${pid}, not ${external.pid}`);
        console.log(`script: the app shows the external aitd ${pid}`);
      },
    },
    verify() {
      if (external.exitCode !== null || !alive(external.pid)) throw new Error("the external daemon was stopped");
      console.log("script: the external daemon still runs");
    },
    close: () => external.kill("SIGKILL"),
  };
}

/** A conversation longer than one page of history, and a change to review. */
async function scrollSuite() {
  const turns = 30;
  const send = async (session, agentId, text) => {
    await session.request("agent.message.send.request", { agentId, text, messageId: `e2e-${text}` });
    await session.request("agent.finish.wait.request", { agentId, timeoutMs: 20_000 });
  };
  const agentId = await direct(async (session) => {
    const created = await session.request("agent.create.request", {
      idempotencyKey: "e2e-scroll",
      workspaceId,
      config: { provider: "claude", cwd: project, title: "hello agent" },
    });
    if (!created.agent) throw new Error(`agent.create: ${created.error}`);
    for (let turn = 1; turn <= turns; turn += 1) await send(session, created.agent.id, `turn ${turn}`);
    return created.agent.id;
  });
  appendFileSync(path.join(project, "hello.txt"), "a second line\n");
  let proxy;
  const turn = (text) => direct((session) => send(session, agentId, text));
  return {
    values: { turns },
    useProxy: (next) => (proxy = next),
    close() {},
    requests: {
      "@@more": async () => {
        await turn("one more");
        await rename(() => true, "More sent");
      },
      // A turn the app cannot see happening.
      "@@missed": async () => {
        proxy.offline();
        await turn("while away");
        proxy.online();
      },
      "@@later": async () => turn("after reconnect"),
    },
  };
}

async function browserSuite() {
  const webPort = await freePort();
  const web = await pageServer(webPort);
  const rename = (title) =>
    direct((session) => session.request("workspace.title.set.request", { workspaceId, title }));
  async function drive() {
    const agentId = await direct(async (session) => {
      await session.request("daemon.config.set.request", { config: { browserTools: { enabled: true } } });
      const listed = await session.request("agent.list.request", {});
      return listed.entries[0].agent.id;
    });
    const call = (name, args = {}) => mcp(port, token, agentId, name, args);
    const tabs = async () => (await call("browser_list_tabs")).structuredContent;
    // The window registers itself once it sees the host.
    let first;
    for (const deadline = Date.now() + 20_000; !first; ) {
      first = await tabs().catch((error) => {
        if (Date.now() > deadline) throw error;
      });
    }
    console.log(`script: list_tabs ${JSON.stringify(first)}`);
    const opened = await call("browser_new_tab", { url: `http://127.0.0.1:${webPort}/` });
    console.log(`script: new_tab ${JSON.stringify(opened.structuredContent)}`);
    const browserId = JSON.stringify(opened.structuredContent).match(/"browserId":"([^"]+)"/)[1];
    const before = JSON.stringify(await call("browser_snapshot", { browserId }));
    if (!before.includes("not pressed") || !before.includes("Press me")) throw new Error(`snapshot: ${before}`);
    const ref = before.match(/button[^\n\[]*Press me[^\n\[]*\[ref=([^\]]+)\]/)?.[1] ?? before.match(/(@e\d+)/)?.[1];
    if (!ref) throw new Error(`no ref: ${before}`);
    console.log(`script: snapshot shows the button as ${ref}`);
    await call("browser_click", { browserId, ref });
    const after = JSON.stringify(await call("browser_snapshot", { browserId }));
    if (!after.includes("pressed by the agent")) throw new Error(`after click: ${after}`);
    console.log("script: the click changed the page");
    const listed = JSON.stringify(await tabs());
    if (!listed.includes(browserId) || !listed.includes("E2E page")) throw new Error(`tabs: ${listed}`);
    console.log("script: list_tabs shows the page");
  }
  return {
    // Without a session bus WebKitGTK cannot start its sandbox and ends the app. The only page
    // loaded is this run's own.
    env: { WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: "1" },
    values: {},
    requests: {
      "@@browser": async () => {
        try {
          await drive();
          await rename("Browser done");
        } catch (error) {
          await rename("Browser failed");
          throw error;
        }
      },
    },
    close: () => web.close(),
  };
}

/** A local center whose Hub reaches the seeded daemon; the app is told only the center's address. */
async function accountSuite() {
  const serverId = await serverIdentity();
  const center = createCenter({
    host: { port: () => port, token, serverId, name: "Relayed box" },
    log: (line) => console.log(`center: ${line}`),
  });
  const at = await center.listen();
  return {
    values: { center: `http://127.0.0.1:${at}/api` },
    requests: {
      // The system browser: follows the center's redirect to the app's listener.
      "@@browser": async (url) => {
        if (!url.startsWith(`http://127.0.0.1:${at}/`)) throw new Error("the app opened another address");
        const page = await fetch(url, { redirect: "manual" });
        const back = await fetch(page.headers.get("location"));
        console.log(`script: the callback answered ${back.status}`);
      },
      "@@connected": async () => {
        await center.reached("session");
        console.log("script: a session went through the center to aitd");
      },
      // The old token is refused by now: a new link needs a ticket asked with the new one.
      "@@refreshed": async () => {
        await center.reached("refresh");
        const tickets = center.count("ticket");
        const sessions = center.count("session");
        center.cut();
        await center.reached("ticket", tickets + 1);
        await center.reached("session", sessions + 1);
        await direct((session) => session.request("workspace.title.set.request", { workspaceId, title: "After refresh" }));
        console.log("script: reconnected with the refreshed token");
      },
      "@@signed-out": async () => {
        await center.reached("release");
        console.log("script: the node session was released");
      },
    },
    verify() {
      const removed = center.events.filter((one) => one.startsWith("remove-node"));
      console.log(`center: exchanges ${center.count("exchange")}, removed ${removed.length} node(s)`);
      if (center.count("exchange") !== 1) throw new Error("expected one code exchange");
      if (removed.join() !== "remove-node 00000000-0000-4000-8000-000000000002") {
        throw new Error("sign-out must not remove this device from the account");
      }
    },
    close: () => center.close(),
  };
}

/** The `server_id` the daemon tells a client. */
function serverIdentity() {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/ws`, { headers: { authorization: `Bearer ${token}` } });
    socket.onerror = () => reject(new Error("cannot connect"));
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          type: "hello",
          client_id: "ait-e2e-identity",
          protocol: { major: 1, min_minor: 0, max_minor: 0 },
          capabilities: METHODS,
          required_capabilities: ["connection.single.v1"],
        }),
      );
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.type !== "server_info") return;
      socket.close();
      const serverId = message.info?.server_id;
      if (serverId) resolve(serverId);
      else reject(new Error(`no server_id in ${data.slice(0, 200)}`));
    };
  });
}

/**
 * Real `aitd` enrolled in a local fake center, publishing shares to it, with another account
 * accepting invitations and connecting as a guest over the Hub.
 */
async function sharingSuite() {
  const center = createSharingCenter({ log: (line) => console.log(`center: ${line}`) });
  const at = await center.listen();
  const centerUrl = `http://127.0.0.1:${at}/api`;

  // Enroll the temporary daemon into the local center (async so this process's center can answer).
  const login = await new Promise((resolve, reject) => {
    const child = spawn(
      aitd,
      ["--data-dir", data, "login", "--token", ENROLL_TOKEN, "--name", "Owner box"],
      {
        env: {
          HOME: home,
          PATH: "/usr/bin:/bin",
          AIT_CENTER_URL: centerUrl,
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (status) => resolve({ status, stdout, stderr }));
  });
  if (login.status !== 0) {
    center.close();
    throw new Error(`aitd login failed (${login.status}): ${login.stdout}\n${login.stderr}`);
  }

  await startDaemon({ AIT_CENTER_URL: centerUrl });
  await center.reached("daemon-hub-online");
  await seed();
  // Leave an uncommitted change so the Changes panel shows a real git diff.
  appendFileSync(path.join(project, "hello.txt"), "uncommitted line\n");

  // Seed one completed owner Claude agent for single-agent sharing.
  const ownerAgentId = await direct(async (session) => {
    const created = await session.request("agent.create.request", {
      idempotencyKey: "e2e-sharing-owner-agent",
      workspaceId,
      config: { provider: "claude", cwd: project, title: "Owner session" },
    });
    if (!created.agent) throw new Error(`agent.create: ${created.error}`);
    await session.request("agent.message.send.request", {
      agentId: created.agent.id,
      text: "owner hello",
      messageId: "10000000-0000-4000-8000-000000000001",
    });
    await session.request("agent.finish.wait.request", {
      agentId: created.agent.id,
      timeoutMs: 20_000,
    });
    return created.agent.id;
  });

  // Publish a direct share of that single agent as collaborator, then invite and accept as guest.
  const publishedOne = center.count("shares-published:1");
  await direct((session) =>
    session.request("share.set.request", {
      resourceKind: "agent",
      resourceKey: ownerAgentId,
      permission: "collaborator",
      audience: "people",
      displayName: "Owner session",
    }),
  );
  await center.reached("shares-published:1", publishedOne + 1);
  const agentShareId = center.shareIdFor("agent", ownerAgentId);
  if (!agentShareId) throw new Error("agent share was not published to center");
  await center.inviteAndAccept(agentShareId);

  let workspaceShareId = null;
  let revokeProbe = null;

  return {
    values: { center: centerUrl },
    requests: {
      "@@browser": async (url) => {
        if (!url.startsWith(`http://127.0.0.1:${at}/`)) throw new Error("the app opened another address");
        const page = await fetch(url, { redirect: "manual" });
        const back = await fetch(page.headers.get("location"));
        console.log(`script: the callback answered ${back.status}`);
      },
      "@@agent-viewer": async () => {
        await direct((session) =>
          session.request("share.set.request", {
            resourceKind: "agent",
            resourceKey: ownerAgentId,
            permission: "viewer",
            audience: "people",
            displayName: "Owner session",
          }),
        );
        console.log("script: switched agent share to viewer");
      },
      "@@workspace-collaborator": async () => {
        const zeroBefore = center.count("shares-published:0");
        await direct((session) =>
          session.request("share.remove.request", {
            resourceKind: "agent",
            resourceKey: ownerAgentId,
          }),
        );
        await center.reached("shares-published:0", zeroBefore + 1);

        const oneBefore = center.count("shares-published:1");
        await direct((session) =>
          session.request("share.set.request", {
            resourceKind: "workspace",
            resourceKey: workspaceId,
            permission: "collaborator",
            audience: "people",
            displayName: "Seeded space",
          }),
        );
        await center.reached("shares-published:1", oneBefore + 1);
        workspaceShareId = center.shareIdFor("workspace", workspaceId);
        if (!workspaceShareId) throw new Error("workspace share was not published to center");
        await center.inviteAndAccept(workspaceShareId);
        console.log("script: published workspace collaborator share and accepted as guest");
      },
      "@@workspace-viewer": async () => {
        await direct((session) =>
          session.request("workspace.title.set.request", {
            workspaceId,
            title: "Seeded space (viewer)",
          }),
        );
        await direct((session) =>
          session.request("share.set.request", {
            resourceKind: "workspace",
            resourceKey: workspaceId,
            permission: "viewer",
            audience: "people",
            displayName: "Seeded space",
          }),
        );
        console.log("script: switched workspace share to viewer");
      },
      "@@workspace-custom": async () => {
        await direct((session) =>
          session.request("workspace.title.set.request", {
            workspaceId,
            title: "Seeded space (custom)",
          }),
        );
        await direct((session) =>
          session.request("share.set.request", {
            resourceKind: "workspace",
            resourceKey: workspaceId,
            permission: {
              custom: {
                files: "view",
                download: false,
                agents: "own",
                control: "own",
                create: true,
                approve: false,
                terminal: "view",
                git: "view",
              },
            },
            audience: "people",
            displayName: "Seeded space",
          }),
        );
        console.log("script: switched workspace share to custom (own agents only)");
      },
      "@@revoke": async () => {
        const zeroBefore = center.count("shares-published:0");
        await direct((session) =>
          session.request("share.remove.request", {
            resourceKind: "workspace",
            resourceKey: workspaceId,
          }),
        );
        await center.reached("shares-published:0", zeroBefore + 1);
        revokeProbe = await center.probeVisitor(workspaceShareId, "workspace", workspaceId);
        console.log(`script: revoked share; direct aitd probe=${JSON.stringify(revokeProbe)}`);
      },
    },
    verify() {
      const collab = center.count("guest-accepted:collaborator");
      const viewer = center.count("guest-accepted:viewer");
      const custom = center.count("guest-accepted:custom");
      console.log(
        `center: guest handshakes collaborator=${collab}, viewer=${viewer}, custom=${custom}, revokeProbe=${JSON.stringify(revokeProbe)}`,
      );
      if (collab < 2) throw new Error(`expected >=2 collaborator handshakes, got ${collab}`);
      if (viewer < 2) throw new Error(`expected >=2 viewer handshakes, got ${viewer}`);
      if (custom < 1) throw new Error(`expected >=1 custom handshakes, got ${custom}`);
      if (!revokeProbe || revokeProbe.accepted || revokeProbe.code !== "share_revoked") {
        throw new Error(`expected aitd to refuse revoked share with share_revoked, got ${JSON.stringify(revokeProbe)}`);
      }
    },
    close: () => center.close(),
  };
}

async function filesSuite() {
  const captureDir = process.env.E2E_FILES_CAPTURE;
  if (captureDir) mkdirSync(captureDir, { recursive: true });
  const sibling = path.join(root, "other-worktree");
  git("worktree", "add", "-q", "--detach", sibling);
  const report = path.join(sibling, "report.md");
  const reportText = "---\ntitle: Worktree report\n---\n\n# External report\n\nRead through the owning Host.\n";
  writeFileSync(report, reportText);
  const protectedFile = path.join(data, "file-test-state.md");
  writeFileSync(protectedFile, "# Private daemon state\n\nmust stay hidden\n");
  const remoteData = path.join(root, "peer-data");
  mkdirSync(remoteData);
  const hostScopedFile = path.join(remoteData, "host-scoped.md");
  writeFileSync(hostScopedFile, "# Visible on the first Host\n\nNever a fallback from the peer.\n");
  const peerPort = await freePort();
  if (peerPort === 7316) throw new Error("refusing the default port");
  const peerLog = path.join(root, "peer.log");
  const peer = spawn(aitd, ["--data-dir", remoteData, "--listen", `127.0.0.1:${peerPort}`, "run"], {
    env: {
      HOME: home,
      PATH: "/usr/bin:/bin",
      AIT_SERVER_TOKEN: token,
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
      ...providers(),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const peerClosed = new Promise((resolve) => peer.once("close", resolve));
  const stopPeer = async () => {
    if (peer.exitCode === null) peer.kill("SIGTERM");
    const force = setTimeout(() => peer.kill("SIGKILL"), 10_000);
    try {
      await peerClosed;
    } finally {
      clearTimeout(force);
    }
  };
  for (const stream of [peer.stdout, peer.stderr]) stream.on("data", (chunk) => appendFileSync(peerLog, chunk));
  try {
    await new Promise((resolve, reject) => {
      const readers = [peer.stdout, peer.stderr].map((input) => createInterface({ input }));
      const finish = (error) => {
        clearTimeout(deadline);
        for (const reader of readers) reader.close();
        peer.off("exit", exited);
        peer.off("error", finish);
        if (error) reject(error);
        else resolve();
      };
      const exited = (code, signal) => finish(new Error(`file peer exited before readiness (${code ?? signal})`));
      const deadline = setTimeout(() => finish(new Error("file peer did not report readiness")), 30_000);
      for (const reader of readers) reader.on("line", (line) => {
        if (line.includes("daemon ready")) finish();
      });
      peer.once("exit", exited);
      peer.once("error", finish);
    });
    (await connect(peerPort)).close();
    const peerWorkspaceId = await direct(async (session) => {
      const added = await session.request("project.add.request", { cwd: project });
      const created = await session.request("workspace.create.request", {
        idempotencyKey: "files-peer-workspace",
        source: { kind: "directory", path: project, projectId: added.project.projectId },
      });
      if (!created.workspace) throw new Error(`peer workspace: ${created.error}`);
      return created.workspace.id;
    }, peerPort);
    const scoped = await direct((session) => session.request("fs.explorer.request", {
      cwd: project, path: report, mode: "file",
    }));
    if (!scoped.error?.includes("Access outside of workspace")) {
      throw new Error("the original workspace scope must reject the sibling worktree");
    }
    console.log("daemon reproduced the original sibling-worktree rejection");
    return {
      values: { workspaceId, workspaceRoot: project, report, protectedFile, hostScopedFile, peerPort, peerWorkspaceId, captureDir },
      requests: {
        "@@file-external-change": async () => writeFileSync(report, `${reportText}\nUpdated outside the editor.\n`),
      },
      verify() {
        const saved = readFileSync(report, "utf8");
        if (!saved.includes("Saved through the owning Host")) throw new Error("external file edit was not saved");
        if (!readFileSync(protectedFile, "utf8").includes("must stay hidden")) {
          throw new Error("the protected test file changed");
        }
      },
      close: stopPeer,
    };
  } catch (error) {
    await stopPeer();
    throw error;
  }
}

const SUITES = {
  files: {
    file: "e2e/files.test.ts",
    setup: filesSuite,
    args: process.env.E2E_FILES_CAPTURE ? ["--target", "linux", "--headless"] : [],
  },
  account: { file: "e2e/account.test.ts", setup: accountSuite },
  sharing: { file: "e2e/sharing.test.ts", fakeProvider: true, seeded: false, setup: sharingSuite },
  shell: {
    file: "e2e/shell.test.ts",
    // Two more repositories for the app to add.
    repositories: ["alpha", "beta"],
    requests: () => ({
      "@@name-worktree": async () => rename((one) => one.workspaceKind === "worktree", "Tree space"),
      "@@name-super": async () => rename((one) => one.superWorkspace, "Super space"),
    }),
    async verify() {
      const all = await workspaces();
      const tree = all.find((one) => one.title === "Tree space");
      const grouped = all.find((one) => one.title === "Super space");
      const members = grouped?.superWorkspace?.members.map((one) => one.name);
      console.log(
        `daemon: worktree ${tree?.workspaceKind} of ${tree?.projectDisplayName}, pinned ${Boolean(tree?.pinnedAt)}; super members [${members}]`,
      );
      if (tree?.workspaceKind !== "worktree" || tree.projectDisplayName !== "alpha" || !tree.pinnedAt) {
        throw new Error("the worktree workspace is not as the test left it");
      }
      if (members?.join() !== "beta") throw new Error("expected only beta in the super workspace");
    },
  },
  desktop: { file: "e2e/desktop.test.ts", desktop: aitd, seeded: false, setup: desktopSuite },
  adopt: { file: "e2e/adopt.test.ts", desktop: aitd, seeded: false, setup: adoptSuite },
  browser: {
    file: "e2e/browser.test.ts",
    fakeProvider: true,
    args: ["--target", "linux", "--headless"],
    setup: browserSuite,
    requests: () => ({}),
  },
  hostset: {
    file: "e2e/hostset.test.ts",
    requests: () => ({}),
    async verify() {
      // What the daemon kept of what the app wrote.
      const { config } = await direct((session) => session.request("daemon.config.get.request", {}));
      const profile = config.terminalProfiles?.find((one) => one.name === "Shell E2E");
      console.log(
        `daemon: acceptPeers ${config.mcp.acceptPeers}, autoArchive ${config.autoArchiveAfterMerge}, ` +
          `prompt ${JSON.stringify(config.appendSystemPrompt)}, profile ${profile?.command} ${profile?.args}`,
      );
      if (config.mcp.acceptPeers !== true || config.autoArchiveAfterMerge !== true) throw new Error("switches not kept");
      if (config.appendSystemPrompt !== "Kept by the daemon.") throw new Error("system prompt not kept");
      if (profile?.command !== "sh" || profile.args?.join() !== "-l") throw new Error("terminal profile not kept");
    },
  },
  app: {
    file: "e2e/app.test.ts",
    requests: () => ({
      "@@modify": async () => appendFileSync(path.join(project, "hello.txt"), "a second line\n"),
      // Renamed by another client after the restart: only a reconnected app can show it.
      "@@restart": async () => {
        await stopDaemon();
        await startDaemon();
        await direct((session) =>
          session.request("workspace.title.set.request", { workspaceId, title: "After restart" }),
        );
      },
    }),
  },
  deskint: {
    file: "e2e/deskint.test.ts",
    setup: async () => {
      const downloadsDir = path.join(root, "downloads");
      mkdirSync(downloadsDir, { recursive: true });
      return {
        env: { XDG_DOWNLOAD_DIR: downloadsDir },
        values: { downloadDir: downloadsDir },
        verify: async () => {
          const { readdirSync } = await import("node:fs");
          const files = readdirSync(downloadsDir);
          console.log(`deskint downloadDir contents: ${JSON.stringify(files)}`);
          if (!files.some((name) => name.startsWith("hello"))) {
            throw new Error(`expected downloaded hello.txt in ${downloadsDir}, got ${JSON.stringify(files)}`);
          }
          const downloaded = files.find((name) => name.startsWith("hello"));
          const content = readFileSync(path.join(downloadsDir, downloaded), "utf8");
          if (!content.includes("hello from the real daemon")) {
            throw new Error(`downloaded content mismatch: ${content}`);
          }
          console.log(`verified downloaded file ${downloaded} (${content.length} bytes)`);
        },
      };
    },
    requests: () => ({}),
  },
  msg: {
    file: "e2e/msg.test.ts",
    fakeProvider: true,
    plan: [],
    setup: async () => {
      const downloadsDir = path.join(root, "downloads");
      mkdirSync(downloadsDir, { recursive: true });
      return {
        env: { XDG_DOWNLOAD_DIR: downloadsDir },
        values: { downloadDir: downloadsDir },
        verify: async () => {
          const { readdirSync } = await import("node:fs");
          const files = readdirSync(downloadsDir);
          console.log(`downloadDir ${downloadsDir} contents: ${JSON.stringify(files)}`);
          const mdFiles = files.filter((name) => name.endsWith(".md") || name.endsWith(".markdown"));
          if (mdFiles.length === 0) throw new Error("expected an exported .md file in download dir");
          const content = readFileSync(path.join(downloadsDir, mdFiles[0]), "utf8");
          if (!content.includes("first message") || !content.includes("second message")) {
            throw new Error(`exported markdown did not contain both messages: ${content.slice(0, 500)}`);
          }
          console.log(`verified exported file ${mdFiles[0]} (${content.length} bytes)`);
        },
      };
    },
    requests: (proxy) => ({
      "@@hold-export": async () => proxy.holdNext("agent.timeline.export.request"),
      "@@release-export": async () => proxy.releaseHeld(),
      "@@send-remote-image": async () => {
        const pngBase64 = readFileSync(path.join(repository, "e2e/pixel.png")).toString("base64");
        await direct(async (session) => {
          const entries = (await session.request("agent.list.request", {})).entries;
          const agentId = entries[0]?.agent?.id;
          if (!agentId) throw new Error("no agent for remote image message");
          await session.request("agent.message.send.request", {
            agentId,
            text: "remote image message",
            messageId: "e2e-remote-image",
            images: [{ data: pngBase64, mimeType: "image/png" }],
          });
          await session.request("agent.finish.wait.request", { agentId, timeoutMs: 20_000 });
        });
      },
      "@@archive-agent": async () => {
        const entries = await direct(
          async (session) => (await session.request("agent.list.request", {})).entries,
        );
        const first = entries[0]?.agent;
        if (!first?.id) throw new Error("no agent to archive");
        await direct((session) =>
          session.request("agent.archive.request", { agentId: first.id }),
        );
      },
    }),
    verify(proxy) {
      const exportCount = counted(proxy, "agent.timeline.export.request");
      const cancelCount = counted(proxy, "agent.timeline.export.cancel.request");
      console.log(`export requests: ${exportCount}, cancel requests: ${cancelCount}`);
      if (exportCount < 2) throw new Error(`expected at least 2 agent.timeline.export.request, got ${exportCount}`);
      if (cancelCount < 1) throw new Error(`expected at least 1 agent.timeline.export.cancel.request, got ${cancelCount}`);
    },
  },
  composer: {
    file: "e2e/composer.test.ts",
    fakeProvider: true,
    plan: [],
    requests: (proxy) => ({
      "@@lose-send-reply": async () => proxy.loseReply("agent.message.send.request"),
      "@@lose-create-reply": async () => proxy.loseReply("agent.create.request"),
    }),
    async verify(proxy) {
      const sends = (text) => counted(proxy, "agent.message.send.request", text);
      const creates = counted(proxy, "agent.create.request");
      const agents = await direct(async (session) => (await session.request("agent.list.request", {})).entries);
      // A queued message is handed to the host once; what the host then delivers, and that the
      // withdrawn one never runs, is what the test reads off the timeline.
      const once = ["queued one", "queued two", "queued three", "absorb-steer", "lost receipt words"].map(
        (text) => [text, sends(text)],
      );
      console.log(
        `creates: ${creates}, agents on the daemon: ${agents.length}, message sends: ${sends()} ` +
          JSON.stringify(Object.fromEntries(once)),
      );
      if (creates !== 2 || agents.length !== 2) throw new Error("expected 2 creations and 2 agents");
      if (once.some(([, count]) => count !== 1)) throw new Error("expected each message once");
    },
  },
  bot: {
    file: "e2e/bot.test.ts",
    fakeProvider: true,
    requests: () => ({
      "@@restart": async () => {
        await stopDaemon();
        await startDaemon();
        await direct((session) =>
          session.request("workspace.title.set.request", { workspaceId, title: "After restart" }),
        );
      },
    }),
  },
  terminal: {
    file: "e2e/terminal.test.ts",
    plan: [],
    requests: (proxy) => ({
      "@@offline": async () => proxy.offline(),
      // Output the app cannot see happening: the command waiting on the fifo gets its line.
      "@@missed-output": async () => {
        await writeFile(path.join(project, "gate"), "printed-while-away\n");
        proxy.online();
      },
    }),
  },
  schedules: {
    file: "e2e/schedules.test.ts",
    fakeProvider: true,
    requests: () => ({}),
  },
  gitproj: {
    file: "e2e/gitproj.test.ts",
    setup: async () => {
      const bareRemote = path.join(root, "origin.git");
      const projectsParent = path.join(root, "new-projects");
      const newProjectName = "demo-dir-proj";
      mkdirSync(projectsParent, { recursive: true });
      gitIn(root, "init", "--bare", "-q", "-b", "main", bareRemote);
      writeFileSync(
        path.join(project, "ait.json"),
        `${JSON.stringify({ worktree: { setup: ["echo setup-marker-ok"] } }, null, 2)}\n`,
      );
      git("add", "ait.json");
      git("commit", "-q", "-m", "chore: add ait.json setup");
      git("remote", "add", "origin", bareRemote);
      git("push", "-q", "-u", "origin", "main");
      git("checkout", "-q", "-b", "feat/e2e-branch");
      writeFileSync(path.join(project, "branch.txt"), "from feat branch\n");
      git("add", "branch.txt");
      git("commit", "-q", "-m", "feat: branch commit");
      git("push", "-q", "-u", "origin", "feat/e2e-branch");
      git("checkout", "-q", "main");
      return {
        values: { projectPath: project, bareRemote, projectsParent, newProjectName },
        requests: {
          "@@dirty": async () => appendFileSync(path.join(project, "hello.txt"), "uncommitted line\n"),
        },
        verify: async () => {
          const createdDir = path.join(projectsParent, newProjectName);
          if (!existsSync(createdDir)) throw new Error(`expected created directory ${createdDir}`);
          const all = await workspaces();
          const hasWorktree = all.some((one) => one.workspaceKind === "worktree");
          if (!hasWorktree) throw new Error("expected a created worktree workspace in daemon");
          const branch = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
            cwd: project,
            env: { ...inherited, HOME: home },
            encoding: "utf8",
          });
          console.log(
            `gitproj verify: branch=${branch.stdout.trim()}, createdDir=${existsSync(createdDir)}, hasWorktree=${hasWorktree}`,
          );
          if (branch.stdout.trim() !== "feat/e2e-branch") {
            throw new Error(`expected HEAD on feat/e2e-branch, got ${branch.stdout.trim()}`);
          }
        },
      };
    },
  },
  providers: {
    file: "e2e/providers.test.ts",
    fakeProvider: true,
    requests: () => ({}),
    async verify() {
      const config = await direct(async (session) => session.request("daemon.config.get.request", {}));
      const claude = (config.config ?? config).providers?.claude;
      console.log(`daemon config providers.claude: ${JSON.stringify(claude)}`);
      if (claude?.enabled !== false) {
        throw new Error(`expected claude.enabled to be false on the daemon, got ${JSON.stringify(claude)}`);
      }
    },
  },
  presets: {
    file: "e2e/presets.test.ts",
    fakeProvider: true,
    setup: async () => {
      let turn1Model = null;
      return {
        values: {},
        requests: {
          "@@verify-turn-1": async () => {
            const listed = await direct((session) => session.request("agent.list.request", {}));
            const agent = listed.entries?.[0]?.agent;
            if (!agent?.id) throw new Error("no agent after turn 1");
            if (agent.currentModeId !== "default") {
              throw new Error(`expected Always Ask from the draft, got ${agent.currentModeId}`);
            }
            const ctx = await direct((session) =>
              session.request("agent.model_preset.context.request", { agentId: agent.id }),
            );
            turn1Model = agent.runtimeInfo?.model ?? agent.model ?? null;
            console.log(
              `turn 1 daemon state: model=${turn1Model}, hasSelected=${agent.hasSelectedModelPreset}, selected=${JSON.stringify(ctx.selectedModelPreset)}`,
            );
            if (ctx.selectedModelPreset?.name !== "Focus" || ctx.selectedModelPreset?.source !== "ait") {
              throw new Error(`expected selected preset Focus/ait after turn 1, got ${JSON.stringify(ctx)}`);
            }
            if (turn1Model !== "sonnet") {
              throw new Error(`expected turn 1 model to be sonnet, got ${turn1Model}`);
            }
          },
          "@@edit-preset": async () => {
            const saved = await direct((session) =>
              session.request("provider.presets.save.request", {
                provider: "claude",
                original: "Focus",
                preset: { name: "Focus", model: "default" },
              }),
            );
            if (saved.error) throw new Error(`provider.presets.save failed: ${saved.error}`);
            await rename(() => true, "Preset edited");
            console.log(`edited preset Focus -> default on daemon`);
          },
        },
        verify: async () => {
          const listed = await direct((session) => session.request("agent.list.request", {}));
          const agent = listed.entries?.[0]?.agent;
          if (!agent?.id) throw new Error("no agent at verify");
          const ctx = await direct((session) =>
            session.request("agent.model_preset.context.request", { agentId: agent.id }),
          );
          const turn2Model = agent.runtimeInfo?.model ?? agent.model ?? null;
          console.log(
            `turn 2 daemon state: turn1=${turn1Model}, turn2=${turn2Model}, selected=${JSON.stringify(ctx.selectedModelPreset)}`,
          );
          if (turn1Model !== "sonnet") {
            throw new Error(`expected turn 1 model sonnet, got ${turn1Model}`);
          }
          if (turn2Model !== "default") {
            throw new Error(`expected edited preset to apply model default on turn 2, got ${turn2Model}`);
          }
          if (ctx.selectedModelPreset?.name !== "Focus" || ctx.selectedModelPreset?.source !== "ait") {
            throw new Error(`expected preset Focus/ait to stay selected, got ${JSON.stringify(ctx)}`);
          }
        },
      };
    },
  },
  scroll: {
    file: "e2e/scroll.test.ts",
    fakeProvider: true,
    plan: [],
    setup: scrollSuite,
    requests: () => ({}),
  },
  chat: {
    file: "e2e/chat.test.ts",
    fakeProvider: true,
    // What happens to the app's answers, in the order the test gives them: allow, deny, the
    // question, then one whose confirmation is lost, one that is lost itself, and it again.
    plan: ["pass", "pass", "pass", "lose-reply", "lose-request", "pass"],
    requests: (proxy) => ({
      "@@online": async () => proxy.online(),
      // Online again, and something only a reconnected app can show.
      "@@online-renamed": async () => {
        await direct((session) =>
          session.request("workspace.title.set.request", { workspaceId, title: "Back online" }),
        );
        proxy.online();
      },
      "@@offline": async () => proxy.offline(),
      // A turn the app cannot see happening: another client sends it while the app is cut off.
      "@@missed-turn": async () => {
        await direct(async (session) => {
          const listed = await session.request("agent.list.request", {});
          const agentId = listed.entries[0].agent.id;
          await session.request("agent.message.send.request", {
            agentId,
            text: "while you were away",
            messageId: "e2e-missed",
          });
          await session.request("agent.finish.wait.request", { agentId, timeoutMs: 20_000 });
        });
        proxy.online();
      },
    }),
    verify(proxy) {
      const sent = proxy.answers.map((one) => `${one.treatment}:${one.params.response.behavior}`);
      console.log(`answers the app sent: ${sent.length} [${sent.join(", ")}]`);
      const expected = [
        "pass:allow",
        "pass:deny",
        "pass:allow",
        "lose-reply:allow",
        "lose-request:allow",
        "pass:allow",
      ];
      if (sent.join() !== expected.join()) throw new Error(`expected [${expected.join(", ")}]`);
    },
  },
};

const workspaces = () =>
  direct(async (session) => (await session.request("workspace.list.request", {})).entries);

async function rename(matches, title) {
  const found = (await workspaces()).find(matches);
  if (!found) throw new Error(`no workspace to name ${title}`);
  await direct((session) =>
    session.request("workspace.title.set.request", { workspaceId: found.id, title }),
  );
}

function makeRepository(name) {
  const directory = path.join(root, name);
  mkdirSync(directory);
  writeFileSync(path.join(directory, "readme.txt"), `${name}\n`);
  gitIn(directory, "init", "-q", "-b", "main");
  gitIn(directory, "add", ".");
  gitIn(directory, "commit", "-q", "-m", "seed");
  return directory;
}

async function run(name) {
  const suite = SUITES[name];
  generated = path.join(repository, `e2e/env-${name}.generated.ts`);
  directories();
  fakeProvider = Boolean(suite.fakeProvider);
  port = await freePort();
  if (port === 7316) throw new Error("refusing the default port");
  let proxy;
  let own;
  try {
    let repositories = [];
    if (suite.seeded !== false) {
      await startDaemon();
      await seed();
      repositories = (suite.repositories ?? []).map(makeRepository);
    } else {
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "seed");
    }
    // Where the app keeps its own daemon: never the default port, never the user's directory.
    const listen = await freePort();
    // The app asks its `SHELL` for the user's environment: never the user's own shell and files.
    const shell = appShell(root, home, toolchainEnv({ env: inherited }).PATH);
    own = await suite.setup?.(listen, shell);
    let appPort = port;
    if (suite.plan) {
      proxy = createProxy({ target: () => port, plan: suite.plan, log: (line) => console.log(`proxy: ${line}`) });
      appPort = await freePort();
      await proxy.listen(appPort);
      own?.useProxy?.(proxy);
    }
    const env = {
      ...toolchainEnv({ env: inherited }),
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent",
      XDG_DATA_HOME: appData,
      XDG_CONFIG_HOME: appData,
      AIT_SERVER_DATA_DIR: desktopData,
      AIT_SERVER_LISTEN: `127.0.0.1:${listen}`,
      // `/nonexistent`: a suite that does not test the built-in daemon gets none.
      AITD_BIN: suite.desktop ?? "/nonexistent",
      ...providers(),
      SHELL: shell.SHELL,
      PATH: shell.PATH,
      ...own?.env,
    };
    // The test's engine has no environment variables: it imports where the daemon is.
    writeFileSync(generated, `export default ${JSON.stringify({ port: appPort, token, repositories, ...own?.values })};\n`, {
      mode: 0o600,
    });
    const status = await runTest([suite.file, ...(suite.args ?? [])], env, own?.requests ?? suite.requests(proxy));
    if (status === 0) {
      await suite.verify?.(proxy);
      await own?.verify?.();
    }
    return status;
  } finally {
    proxy?.close();
    await own?.close?.();
    await stopDaemon();
    // A daemon the app started outlives it, as after a crash: this run's own end here.
    // Its terminal hosts too: everything that names this run's directory.
    for (const [pid] of processes(root)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Ended by itself meanwhile.
      }
    }
    rmSync(generated, { force: true });
    rmSync(root, { recursive: true, force: true });
  }
}

async function runTest(args, env, requests) {
  const test = spawn("nsh", ["test", ...args], {
    cwd: repository,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let failed;
  for (const [stream, out] of [
    [test.stdout, process.stdout],
    [test.stderr, process.stderr],
  ]) {
    createInterface({ input: stream }).on("line", (line) => {
      out.write(`${line}\n`);
      const at = line.indexOf("@@");
      const [name, argument] = at < 0 ? [] : line.slice(at).trim().split(/\s+/);
      const act = requests[name];
      if (act) {
        act(argument).catch((error) => {
          failed = error;
          console.error(error.message);
        });
      }
    });
  }
  const stop = () => {
    try {
      process.kill(-test.pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const limit = setTimeout(stop, 20 * 60_000);
  const status = await new Promise((resolve) => test.once("exit", resolve));
  clearTimeout(limit);
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  return failed ? 1 : (status ?? 1);
}

const only = process.argv[2];
if (only) {
  process.exitCode = await run(only);
} else {
  // Each suite in a process of its own, with its own daemon, directories and ports.
  // A few at a time: more of them starve each other of processor time and run into their timeouts.
  const waiting = Object.keys(SUITES);
  const statuses = [];
  const worker = async () => {
    for (let name = waiting.shift(); name; name = waiting.shift()) statuses.push(await suiteProcess(name));
  };
  async function suiteProcess(name) {
      const suite = spawn(process.execPath, [fileURLToPath(import.meta.url), name], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      for (const [stream, out] of [
        [suite.stdout, process.stdout],
        [suite.stderr, process.stderr],
      ]) {
        createInterface({ input: stream }).on("line", (line) => out.write(`[${name}] ${line}\n`));
      }
      const status = await new Promise((resolve) => suite.once("close", resolve));
      console.log(`suite ${name}: exit=${status}`);
      return status;
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  if (statuses.some((status) => status !== 0)) process.exitCode = 1;
}
