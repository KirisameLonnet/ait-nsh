// Holds every frame the client core exchanges with its FakeDaemon to the protocol's zod schemas.
//
//   node scripts/check-wire.mjs              run the ait-client-core tests with a dump and check it
//   node scripts/check-wire.mjs <directory>  check the dumps (*.jsonl) already in a directory
//
// Requests and one-way events are what the core sends (SessionInboundMessageSchema); answers and
// pushed events are what its tests pretend the daemon sends (SessionOutboundMessageSchema). zod
// drops unknown keys, so every key that does not survive parsing is reported as well.
//
// The parameters the TypeScript runtime passes to `HostSession.request` never reach a FakeDaemon.
// `src/runtime/testing.ts` drives every action, store member and Bot call against a recording core,
// and what it recorded is held to the same schemas.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { toolchainEnv } from "./toolchain.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const vendor = path.join(repository, "vendor/ait/packages");

// The runtime modules run here without the app: signals become plain values.
const NSH_STUB = `data:text/javascript,
export const signal = (initial) => { let value = initial; const read = () => value;
  read.set = (next) => { value = next; }; read.update = (change) => { value = change(value); }; return read; };
export const computed = (make) => () => make();
export const batch = (run) => run();
export const untracked = (run) => run();
export const cleanup = () => {};
export const lifecycle = () => "active";
export const horizontalSizeClass = () => "regular";
export const context = () => ({});`;

// vendor/ait has no node_modules: its bare imports resolve here, and its `.js` specifiers to the
// TypeScript beside them. Nothing is written there.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "nsh") return { url: NSH_STUB, shortCircuit: true };
    const protocol = specifier.match(/^@ait\/protocol\/(.+?)(?:\.js)?$/);
    if (protocol) {
      return next(pathToFileURL(path.join(vendor, "protocol/src", `${protocol[1]}.ts`)).href, context);
    }
    if (specifier === "zod" || specifier.startsWith("zod/")) {
      // As if this script imported it.
      return next(specifier, { ...context, parentURL: import.meta.url });
    }
    if (specifier.startsWith(".") && context.parentURL?.endsWith(".ts")) {
      const typed = new URL(specifier.replace(/(\.js)?$/, ".ts"), context.parentURL);
      if (existsSync(typed)) return next(typed.href, context);
    }
    return next(specifier, context);
  },
});

const load = (file) => import(pathToFileURL(path.join(vendor, file)).href);
const { SessionInboundMessageSchema, SessionOutboundMessageSchema } =
  await load("protocol/src/messages.ts");
const { eventMessage, responseMessage } = await load("client/src/protocol/messages.ts");
const { METHODS } = await load("client/src/protocol/methods.ts");
const { sessionEventMethod } = await load("protocol/src/session-event-kinds.ts");

// Frames the SDK's session schemas do not describe.
const NOT_SESSION_MESSAGES = new Map([
  ["request connection.ping", "a transport ping; the SDK never sends it as a session message"],
  ["response connection.ping", "the transport ping's answer"],
  // Made-up events: the tests push methods the core does not model, to see how they are routed.
  ["push other.event", "reaches nobody"],
  ["push voice.event", "reaches the main link that listens for it"],
  ["push fs.update", "reaches a subscription by its id alone"],
]);
// Samples that are unknown on purpose, by the text they carry.
const UNKNOWN_ON_PURPOSE = ["from_the_future"];
// Keys zod does not give back although the schema knows them: `<method> <path>` to the reason.
const REWRITTEN = new Map([]);

// Only these carry the SDK's `requestId` inside `params`: it names something else than the RPC.
const OWN_REQUEST_ID = new Set([
  "agent.permission.resolve.request",
  "agent.side_question.ask.request",
]);

/** The SDK message a recorded frame stands for, and the schema that must accept it. */
function message(frame) {
  const { kind, method, requestId, params } = frame;
  const spec = METHODS[method];
  switch (kind) {
    case "request": {
      const sdk = { type: method, requestId, ...params };
      // The SDK turns event names into the wire's kind names; undo that.
      if (method === "session.events.set_subscription.request" && Array.isArray(sdk.events)) {
        sdk.events = sdk.events.map(sessionEventMethod);
      }
      return [SessionInboundMessageSchema, sdk];
    }
    case "event":
      return [SessionInboundMessageSchema, { type: method, ...params }];
    case "answer":
      return [SessionInboundMessageSchema, { type: method, payload: params }];
    case "response":
      // Its answer is the resolution, which the SDK publishes as the event of that name.
      if (method === "agent.permission.resolve.request") {
        return [SessionOutboundMessageSchema, eventMessage("agent.permission.resolved", params)];
      }
      if (!spec?.response) return null;
      return [SessionOutboundMessageSchema, responseMessage(spec.response, requestId, params, {})];
    case "push":
      return [SessionOutboundMessageSchema, eventMessage(method, params)];
    default:
      return null;
  }
}

/** The paths of `input` that `output` no longer has. */
function dropped(input, output, at = "") {
  if (input === null || typeof input !== "object") return [];
  if (output === null || typeof output !== "object") return [at || "."];
  return Object.entries(input).flatMap(([key, value]) => {
    const where = at ? `${at}.${key}` : key;
    if (value === undefined) return [];
    return Object.hasOwn(output, key) ? dropped(value, output[key], where) : [where];
  });
}

/** What is wrong with one recorded frame; empty when nothing is. */
export function checkFrame(frame) {
  const name = `${frame.kind} ${frame.method}`;
  if (NOT_SESSION_MESSAGES.has(name)) return [];
  const text = JSON.stringify(frame.params);
  if (UNKNOWN_ON_PURPOSE.some((marker) => text.includes(marker))) return [];
  const problems = [];
  const stray = frame.params?.requestId !== undefined || frame.params?.type !== undefined;
  if (frame.kind === "request" && stray && !OWN_REQUEST_ID.has(frame.method)) {
    problems.push(`${name}: params must not carry requestId or type`);
  }
  const target = message(frame);
  if (!target) return [...problems, `${name}: the SDK knows no such method`];
  const [schema, sdk] = target;
  const parsed = schema.safeParse(sdk);
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0, 4)) {
      problems.push(`${name}: ${issue.path.join(".") || "."}: ${issue.message}`);
    }
    return problems;
  }
  for (const where of dropped(sdk, parsed.data)) {
    if (!REWRITTEN.has(`${frame.method} ${where}`)) {
      problems.push(`${name}: ${where}: not in the schema`);
    }
  }
  return problems;
}

/** Every frame of the dumps in `directory`. */
export function readDumps(directory) {
  return readdirSync(directory)
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) => readFileSync(path.join(directory, file), "utf8").split("\n"))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function runTests(directory) {
  const cargo = ["test", "--manifest-path", "ext/Cargo.toml", "--locked", "-p", "ait-client-core"];
  const result = spawnSync("cargo", cargo, {
    cwd: repository,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...toolchainEnv(), AIT_WIRE_DUMP: directory },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("the ait-client-core tests failed");
}

/** The frames the TypeScript runtime sends; also checks that no port method is left out. */
export async function runtimeFrames() {
  const runtime = (file) => import(pathToFileURL(path.join(repository, "src/runtime", file)).href);
  const testing = await runtime("testing.ts");
  const { createDaemonClient } = await runtime("daemon.ts");
  const { createAitStore } = await runtime("store.ts");
  const { createBotPort } = await runtime("bots.ts");
  const { createHostSettingsPort } = await runtime("host-settings.ts");
  const { createGitPort } = await runtime("git.ts");
  const { createPullRequestPort } = await runtime("pr.ts");
  const { createProjectCreatePort } = await runtime("project-create.ts");
  const { createProjectSettingsPort } = await runtime("project-settings.ts");
  const { createWorkspaceSetupPort } = await runtime("setup.ts");
  const { core, sent } = testing.recordingCore();
  const client = createDaemonClient({ core, tree: () => testing.sampleTree, activeServerId: () => "s1" });
  const used = await testing.exerciseDaemon(client);
  const unused = Object.keys(client).filter((name) => !used.has(name));
  if (unused.length > 0) throw new Error(`action port methods without a check: ${unused.join(", ")}`);
  const storage = { getItem: async () => null, setItem: async () => {} };
  const state = createAitStore({ core, storage });
  state.started();
  await testing.exerciseStore(state.store);
  const bots = createBotPort(core);
  const botUsed = await testing.exerciseBots(bots);
  const botUnused = Object.keys(bots).filter((name) => !botUsed.has(name));
  if (botUnused.length > 0) throw new Error(`Bot port methods without a check: ${botUnused.join(", ")}`);
  const settings = createHostSettingsPort(core);
  const settingsUsed = await testing.exerciseHostSettings(settings);
  const settingsUnused = Object.keys(settings).filter((name) => !settingsUsed.has(name));
  if (settingsUnused.length > 0) throw new Error(`host settings port methods without a check: ${settingsUnused.join(", ")}`);
  const { createProvidersPort } = await runtime("providers.ts");
  const providers = createProvidersPort(core, () => {});
  const providerUsed = await testing.exerciseProviders(providers);
  const providerUnused = Object.keys(providers).filter((name) => !providerUsed.has(name));
  if (providerUnused.length > 0) throw new Error(`providers port methods without a check: ${providerUnused.join(", ")}`);
  const projectSettings = createProjectSettingsPort(core);
  const projectUsed = await testing.exerciseProjectSettings(projectSettings);
  const projectUnused = Object.keys(projectSettings).filter((name) => !projectUsed.has(name));
  if (projectUnused.length > 0) {
    throw new Error(`projectSettings port methods without a check: ${projectUnused.join(", ")}`);
  }
  const git = createGitPort(core);
  const gitUsed = await testing.exerciseGit(git);
  const gitUnused = Object.keys(git).filter((name) => !gitUsed.has(name));
  if (gitUnused.length > 0) {
    throw new Error(`git port methods without a check: ${gitUnused.join(", ")}`);
  }
  const projectCreate = createProjectCreatePort(core);
  const projectCreateUsed = await testing.exerciseProjectCreate(projectCreate);
  const projectCreateUnused = Object.keys(projectCreate).filter((name) => !projectCreateUsed.has(name));
  if (projectCreateUnused.length > 0) {
    throw new Error(`projectCreate port methods without a check: ${projectCreateUnused.join(", ")}`);
  }
  const pr = createPullRequestPort(core);
  const prUsed = await testing.exercisePullRequest(pr);
  const prUnused = Object.keys(pr).filter((name) => !prUsed.has(name));
  if (prUnused.length > 0) {
    throw new Error(`pr port methods without a check: ${prUnused.join(", ")}`);
  }
  const setup = createWorkspaceSetupPort(core);
  const setupUsed = await testing.exerciseSetup(setup);
  const setupUnused = Object.keys(setup).filter((name) => !setupUsed.has(name));
  if (setupUnused.length > 0) {
    throw new Error(`setup port methods without a check: ${setupUnused.join(", ")}`);
  }
  const { createAgentStatisticsPort } = await runtime("agent-statistics.ts");
  const agentStats = createAgentStatisticsPort(core);
  const agentStatsUsed = await testing.exerciseAgentStatistics(agentStats);
  const agentStatsUnused = Object.keys(agentStats).filter((name) => !agentStatsUsed.has(name));
  if (agentStatsUnused.length > 0) throw new Error(`agentStatistics port methods without a check: ${agentStatsUnused.join(", ")}`);
  const { createAgentSkillsPort } = await runtime("agent-skills.ts");
  const agentSkills = createAgentSkillsPort(core);
  const agentSkillsUsed = await testing.exerciseAgentSkills(agentSkills);
  const agentSkillsUnused = Object.keys(agentSkills).filter((name) => !agentSkillsUsed.has(name));
  if (agentSkillsUnused.length > 0) throw new Error(`agentSkills port methods without a check: ${agentSkillsUnused.join(", ")}`);
  const { createAgentProfilesPort } = await runtime("agent-profiles.ts");
  const agentProfiles = createAgentProfilesPort(core, () => {});
  const agentProfilesUsed = await testing.exerciseAgentProfiles(agentProfiles);
  const agentProfilesUnused = Object.keys(agentProfiles).filter((name) => !agentProfilesUsed.has(name));
  if (agentProfilesUnused.length > 0) throw new Error(`agentProfiles port methods without a check: ${agentProfilesUnused.join(", ")}`);
  const { createImportSessionPreviewPort } = await runtime("import-preview.ts");
  const importPreview = createImportSessionPreviewPort(core);
  const importPreviewUsed = await testing.exerciseImportSessionPreview(importPreview);
  const importPreviewUnused = Object.keys(importPreview).filter((name) => !importPreviewUsed.has(name));
  if (importPreviewUnused.length > 0) throw new Error(`importPreview port methods without a check: ${importPreviewUnused.join(", ")}`);
  const { createFileWatchPort } = await runtime("file-watch.ts");
  const fileWatch = createFileWatchPort(core);
  const fileWatchUsed = await testing.exerciseFileWatch(fileWatch);
  const fileWatchUnused = Object.keys(fileWatch).filter((name) => !fileWatchUsed.has(name));
  if (fileWatchUnused.length > 0) throw new Error(`fileWatch port methods without a check: ${fileWatchUnused.join(", ")}`);
  const { createFileDownloadPort } = await runtime("downloads.ts");
  const downloads = createFileDownloadPort(core);
  const downloadsUsed = await testing.exerciseDownloads(downloads);
  const downloadsUnused = Object.keys(downloads).filter((name) => !downloadsUsed.has(name));
  if (downloadsUnused.length > 0) throw new Error(`downloads port methods without a check: ${downloadsUnused.join(", ")}`);
  const { createTerminalRenamePort } = await runtime("terminal-rename.ts");
  const terminalRename = createTerminalRenamePort(core);
  const terminalRenameUsed = await testing.exerciseTerminalRename(terminalRename);
  const terminalRenameUnused = Object.keys(terminalRename).filter((name) => !terminalRenameUsed.has(name));
  if (terminalRenameUnused.length > 0) throw new Error(`terminalRename port methods without a check: ${terminalRenameUnused.join(", ")}`);
  const { createSharingPort } = await runtime("sharing.ts");
  const stubAccount = {
    view: () => ({
      phase: "signedOut",
      center: { kind: "auto" },
      centerUrl: null,
      userName: null,
      deviceVerified: false,
      credentialPersistenceUnavailable: false,
      error: null,
    }),
    onChange: () => () => {},
    request: async () => ({}),
  };
  const sharing = createSharingPort(core, stubAccount);
  const sharingUsed = await testing.exerciseSharing(sharing);
  const sharingCenterOnly = new Set(["createInvitation", "soleRecipient"]);
  const sharingUnused = Object.keys(sharing).filter(
    (name) => !sharingUsed.has(name) && !sharingCenterOnly.has(name),
  );
  if (sharingUnused.length > 0) throw new Error(`sharing port methods without a check: ${sharingUnused.join(", ")}`);
  const frames = sent.map(({ method, params }, at) => ({
    kind: "request",
    method,
    requestId: `ts-${at}`,
    params: JSON.parse(JSON.stringify(params)),
  }));
  return { frames, actions: used.size };
}

async function main(given) {
  const directory = given ?? mkdtempSync(path.join(tmpdir(), "ait-wire-"));
  try {
    if (!given) runTests(directory);
    const recorded = readDumps(directory);
    if (recorded.length === 0) throw new Error(`no frames in ${directory}`);
    const runtime = given ? { frames: [], actions: 0 } : await runtimeFrames();
    const frames = [...recorded, ...runtime.frames];
    const problems = new Map();
    for (const frame of frames) {
      for (const problem of checkFrame(frame)) {
        problems.set(problem, (problems.get(problem) ?? 0) + 1);
      }
    }
    for (const [problem, count] of problems) console.error(`${problem} (${count}x)`);
    const methods = (kind) => new Set(frames.filter((f) => f.kind === kind).map((f) => f.method));
    console.log(
      `Checked ${frames.length} frames: ${methods("request").size} request methods, ` +
        `${methods("event").size} client events, ${methods("response").size} answered methods, ` +
        `${methods("push").size} pushed events; ${problems.size} problems.`,
    );
    if (!given) {
      const count = new Set(runtime.frames.map((frame) => frame.method)).size;
      console.log(
        `TypeScript runtime: ${runtime.frames.length} requests, ${count} methods, ${runtime.actions} port members.`,
      );
    }
    if (problems.size > 0) process.exitCode = 1;
  } finally {
    if (!given) rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main(process.argv[2]);
}
