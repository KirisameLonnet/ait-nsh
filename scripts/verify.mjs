// The one verification entry point: Ait workspaces, developers and CI all run this script.
//
//   node scripts/verify.mjs                  check what changed since origin/ait-nsh
//   node scripts/verify.mjs --group docs     only the named groups (docs, rust, ui; comma-separated)
//   node scripts/verify.mjs --plan           print the checks without running them
//
// Scopes decide how far a change reaches:
//   owners  (default) tests only the crates and view directories that own a changed file, per
//                     AGENTS.md.
//   closure           also tests every crate that depends on them, and all view tests. Pull
//                     requests use this.
//   all               runs each selected group in full. Pushes to ait-nsh use this.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { toolchainEnv } from "./toolchain.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const GROUPS = ["docs", "rust", "ui"];
const SCOPES = ["owners", "closure", "all"];
const NULL_SHA = /^0+$/;

// These affect every crate's build or test settings.
const RUST_WIDE = [
  /^ext\/[^/]+$/,
  /^ext\/\.(?:cargo|config)\//,
  /^\.cargo\//,
  /^rust-toolchain/,
  /^\.?rustfmt\.toml$/,
  /^\.?clippy\.toml$/,
];
// The pipeline itself: exercise it fully in CI, but editing it is no reason to compile locally.
const WIDE_IN_CI = [/^\.github\/workflows\/ci\.yml$/, /^scripts\/(?:verify|toolchain)\.mjs$/];

const UI_WIDE = [/^App\.tsx$/, /^nsh\.(?:json|lock)$/, /^tsconfig\.json$/];
const VIEW_TEST = /\.test\.tsx?$/;

// The docs group always runs these two, so they are not repeated as changed scripts.
const ALWAYS_TESTED = ["scripts/check-docs.test.mjs", "scripts/check-conventions.test.mjs"];
// Needs zod and vendor/ait, which only the rust group has.
const RUST_TESTED = ["scripts/check-wire.test.mjs"];
// The client core's frames are held to the protocol's schemas when it, or the check, changes.
const WIRE_CHECKED = [/^ext\/ait-client-core\//, /^scripts\/check-wire(?:\.test)?\.mjs$/];

const isDoc = (file) => file.endsWith(".md");
const step = (group, ...command) => ({ group, command });
const matches = (patterns, file) => patterns.some((pattern) => pattern.test(file));

function siblingTests(file, scriptTests) {
  // verify.test.mjs holds ait.json and the workflow to this script.
  if (file === "ait.json" || file === "package.json" || file === ".github/workflows/ci.yml") {
    return ["scripts/verify.test.mjs"];
  }
  if (!file.startsWith("scripts/")) return [];
  const test = file.endsWith(".test.mjs") ? file : file.replace(/\.[^./]+$/, ".test.mjs");
  return scriptTests.includes(test) ? [test] : [];
}

function docsSteps({ changed, scope, base, scriptTests }) {
  const tests = new Set(
    scope === "all" ? scriptTests : changed.flatMap((file) => siblingTests(file, scriptTests)),
  );
  const elsewhere = [...ALWAYS_TESTED, ...RUST_TESTED];
  const extra = [...tests].filter((test) => !elsewhere.includes(test)).toSorted();
  return [
    // Repository-wide text checks: cheap, Node-only, and run for every change, because a rename
    // can break any link.
    step("docs", "node", "--test", "scripts/check-docs.test.mjs"),
    step("docs", "node", "scripts/check-docs.mjs"),
    step("docs", "node", "--test", "scripts/check-conventions.test.mjs"),
    step("docs", "node", "scripts/check-conventions.mjs"),
    // Against the base this covers commits, staged and unstaged edits alike.
    step("docs", "git", "diff", "--check", base ?? "HEAD"),
    ...(extra.length > 0 ? [step("docs", "node", "--test", ...extra)] : []),
  ];
}

function ownerOf(file, graph) {
  return graph
    .filter((crate) => file.startsWith(`${crate.dir}/`))
    .toSorted((left, right) => right.dir.length - left.dir.length)[0]?.name;
}

/** Follows normal, build and dev dependency edges, since each can break a dependent's tests. */
function withDependents(names, graph) {
  const reached = new Set(names);
  for (let grew = true; grew; ) {
    grew = false;
    for (const crate of graph) {
      if (!reached.has(crate.name) && crate.dependencies.some((name) => reached.has(name))) {
        reached.add(crate.name);
        grew = true;
      }
    }
  }
  return reached;
}

function classifyRust(changed, graph, scope) {
  const owners = new Set();
  let wide = false;
  for (const file of changed.filter((name) => !isDoc(name))) {
    if (matches(RUST_WIDE, file) || (scope !== "owners" && matches(WIDE_IN_CI, file))) {
      wide = true;
    } else if (file.startsWith("ext/")) {
      const owner = ownerOf(file, graph);
      if (owner) owners.add(owner);
      // A path no crate owns, such as a deleted crate's, can break any of the others.
      else wide = true;
    }
  }
  return { owners, wide };
}

function rustSteps({ changed, graph, scope }) {
  const { owners, wide } =
    scope === "all" ? { owners: new Set(), wide: true } : classifyRust(changed, graph, scope);
  const needed = wide || owners.size > 0;
  const everyCrate = graph.map((crate) => crate.name);
  // Compiling dependents costs little and catches API breaks the owners' own tests cannot.
  const linted = wide ? new Set(everyCrate) : withDependents(owners, graph);
  const tested = scope === "owners" ? owners : linted;

  // ext/ may hold one workspace or, as `nsh init` creates them, crates that are each their own.
  const byWorkspace = (names) =>
    [...Map.groupBy(graph.filter((crate) => names.has(crate.name)), (crate) => crate.workspace)]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([workspace, crates]) => ({
        manifest: `${workspace}/Cargo.toml`,
        packages: crates
          .map((crate) => crate.name)
          .toSorted()
          .flatMap((name) => ["-p", name]),
        locked: crates[0].locked ? ["--locked"] : [],
      }));
  const steps = [
    ...byWorkspace(linted).map(({ manifest, packages }) =>
      step("rust", "cargo", "fmt", "--manifest-path", manifest, ...packages, "--check"),
    ),
    ...byWorkspace(linted).map(({ manifest, packages, locked }) =>
      step(
        "rust",
        ...["cargo", "clippy", "--manifest-path", manifest, ...locked, ...packages],
        ...["--all-targets", "--", "-D", "warnings"],
      ),
    ),
    ...byWorkspace(tested).map(({ manifest, packages, locked }) =>
      step("rust", "cargo", "test", "--manifest-path", manifest, ...locked, ...packages),
    ),
  ];
  const wire =
    scope === "all" || changed.some((file) => !isDoc(file) && matches(WIRE_CHECKED, file));
  if (wire) {
    steps.push(
      step("rust", "node", "--test", "scripts/check-wire.test.mjs"),
      step("rust", "node", "scripts/check-wire.mjs"),
    );
  }
  const notes =
    scope === "owners" && wide && graph.length > 0
      ? ["Rust inputs shared by every crate changed; run --scope all to test every crate."]
      : [];
  return { steps, notes, needed: needed || wire };
}

/** The tests nearest to a view: beside it, else in the closest parent up to its src/ directory. */
function nearestTests(file, viewTests) {
  let directory = path.posix.dirname(file);
  while (directory.startsWith("src/")) {
    const beside = viewTests.filter((test) => path.posix.dirname(test) === directory);
    if (beside.length > 0) return beside;
    directory = path.posix.dirname(directory);
  }
  return [];
}

function uiSteps({ changed, scope, viewTests }) {
  const files = changed.filter((file) => !isDoc(file));
  const views = files.filter((file) => file.startsWith("src/"));
  const wide = files.some(
    (file) => matches(UI_WIDE, file) || (scope !== "owners" && matches(WIDE_IN_CI, file)),
  );
  // `nsh check` types views against the declarations it generates from the crates in ext/.
  const typed = views.length > 0 || files.some((file) => file.startsWith("ext/"));
  if (scope !== "all" && !wide && !typed) return [];

  const steps = [step("ui", "nsh", "check")];
  // `nsh test` without a path would also run the tests inside vendor/ait.
  const tests =
    scope === "owners"
      ? [...new Set(views.flatMap((file) => nearestTests(file, viewTests)))].toSorted()
      : viewTests.length > 0
        ? ["src"]
        : [];
  if (tests.length > 0) steps.push(step("ui", "nsh", "test", ...tests));
  return steps;
}

/**
 * Turns changed paths into ordered checks without touching the machine.
 * A null `changed` means the diff is unknown, which runs everything.
 */
export function planVerification({
  changed,
  graph = [],
  scope = "owners",
  only = GROUPS,
  base = null,
  scriptTests = [],
  viewTests = [],
}) {
  const context = {
    changed: changed ?? [],
    graph,
    scope: changed === null ? "all" : scope,
    base,
    scriptTests,
    viewTests,
  };
  const rust = rustSteps(context);
  const planned = { docs: docsSteps(context), rust: rust.steps, ui: uiSteps(context) };
  return {
    steps: GROUPS.filter((group) => only.includes(group)).flatMap((group) => planned[group]),
    notes: only.includes("rust") ? rust.notes : [],
    outputs: { rust: rust.needed, ui: planned.ui.length > 0 },
  };
}

function git(args, { allowFailure = false } = {}) {
  const result = spawnSync("git", args, {
    cwd: repository,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status === 0) return result.stdout;
  if (allowFailure) return null;
  const reason = result.error?.message ?? result.stderr.trim();
  throw new Error(`git ${args.join(" ")} failed: ${reason}`);
}

const splitPaths = (output) => output.split("\0").filter(Boolean);

function defaultBase() {
  for (const ref of ["origin/ait-nsh", "ait-nsh"]) {
    const base = git(["merge-base", "HEAD", ref], { allowFailure: true })?.trim();
    if (base) return base;
  }
  return null;
}

function changedFiles(base) {
  const files = [
    ...splitPaths(git(["diff", "--name-only", "--no-renames", "-z", "HEAD"])),
    ...splitPaths(git(["ls-files", "--others", "--exclude-standard", "-z"])),
  ];
  if (base)
    files.push(...splitPaths(git(["diff", "--name-only", "--no-renames", "-z", base, "HEAD"])));
  return [...new Set(files)];
}

function crateManifests() {
  const ext = path.join(repository, "ext");
  if (!existsSync(ext)) return [];
  return readdirSync(ext, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(ext, entry.name, "Cargo.toml"))
    .filter((manifest) => existsSync(manifest));
}

function readCrateGraph() {
  const crates = new Map();
  for (const manifest of crateManifests()) {
    if (crates.has(manifest)) continue;
    const result = spawnSync(
      "cargo",
      ["metadata", "--format-version", "1", "--no-deps", "--manifest-path", manifest],
      {
        cwd: repository,
        encoding: "utf8",
        env: toolchainEnv(),
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`cargo metadata failed for ${manifest}: ${result.stderr.trim()}`);
    }
    const metadata = JSON.parse(result.stdout);
    const workspace = metadata.workspace_root;
    const locked = existsSync(path.join(workspace, "Cargo.lock"));
    for (const crate of metadata.packages) {
      crates.set(crate.manifest_path, { ...crate, workspace, locked });
    }
  }
  const names = new Set([...crates.values()].map((crate) => crate.name));
  const relative = (target) => path.relative(repository, target).split(path.sep).join("/");
  return [...crates.values()].map((crate) => ({
    name: crate.name,
    dir: relative(path.dirname(crate.manifest_path)),
    workspace: relative(crate.workspace),
    locked: crate.locked,
    dependencies: crate.dependencies
      .map((dependency) => dependency.name)
      .filter((name) => names.has(name)),
  }));
}

function filesUnder(directory, pattern) {
  const root = path.join(repository, directory);
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true })
    .map((file) => `${directory}/${file.split(path.sep).join("/")}`)
    .filter((file) => pattern.test(file))
    .toSorted();
}

function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      base: { type: "string" },
      scope: { type: "string", default: "owners" },
      group: { type: "string", multiple: true },
      only: { type: "string", multiple: true },
      plan: { type: "boolean", default: false },
      "github-output": { type: "boolean", default: false },
    },
  });
  // `--only` is upstream Ait's name for `--group`.
  const requested = [...(values.group ?? []), ...(values.only ?? [])]
    .flatMap((value) => value.split(","))
    .filter(Boolean);
  const unknown = requested.find((group) => !GROUPS.includes(group));
  if (unknown) throw new Error(`Unknown group "${unknown}"; expected ${GROUPS.join(", ")}.`);
  if (!SCOPES.includes(values.scope)) {
    throw new Error(`Unknown scope "${values.scope}"; expected ${SCOPES.join(", ")}.`);
  }
  return { ...values, only: requested.length > 0 ? requested : GROUPS };
}

function resolveChanges(requestedBase, ci) {
  if (requestedBase === undefined) {
    const base = defaultBase();
    return { base, changed: changedFiles(base) };
  }
  const isNull = NULL_SHA.test(requestedBase);
  const known =
    requestedBase !== "" &&
    !isNull &&
    git(["rev-parse", "--verify", "--quiet", `${requestedBase}^{commit}`], {
      allowFailure: true,
    }) !== null;
  if (known) return { base: requestedBase, changed: changedFiles(requestedBase) };
  if (!ci && !isNull) throw new Error(`Unknown base revision "${requestedBase}".`);
  // A new branch, an overwritten push or a base-less event has no diff, so nothing may be skipped.
  return { base: null, changed: null };
}

function execute(steps) {
  const env = toolchainEnv();
  for (const [index, { command }] of steps.entries()) {
    const label = command.join(" ");
    console.log(`\n==> [${index + 1}/${steps.length}] ${label}`);
    const started = Date.now();
    // The Node running this script, whichever one is first on PATH.
    const executable = command[0] === "node" ? process.execPath : command[0];
    const result = spawnSync(executable, command.slice(1), {
      cwd: repository,
      stdio: "inherit",
      env,
    });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (result.error?.code === "ENOENT") {
      throw new Error(`${command[0]} is not installed; see docs/operations/development.md.`);
    }
    if (result.error) throw result.error;
    if (result.status !== 0) {
      console.error(`\nverify failed after ${seconds}s: ${label}`);
      return result.status ?? 1;
    }
    console.log(`    passed in ${seconds}s`);
  }
  console.log(`\nverify passed: ${steps.length} checks.`);
  return 0;
}

function main(argv) {
  const options = parseOptions(argv);
  const { base, changed } = resolveChanges(options.base, process.env.CI === "true");
  // The CI gate only asks whether Rust files changed, so it needs no Rust toolchain.
  const needsGraph = !options["github-output"] && options.only.includes("rust");
  const touchesRust =
    changed === null ||
    options.scope !== "owners" ||
    changed.some((file) => file.startsWith("ext/") || matches(RUST_WIDE, file));
  const plan = planVerification({
    changed,
    graph: needsGraph && touchesRust ? readCrateGraph() : [],
    scope: options.scope,
    only: options.only,
    base,
    scriptTests: filesUnder("scripts", /\.test\.mjs$/),
    viewTests: filesUnder("src", VIEW_TEST),
  });

  if (options["github-output"]) {
    const lines = Object.entries(plan.outputs).map(([key, value]) => `${key}=${value}\n`);
    if (!process.env.GITHUB_OUTPUT) throw new Error("GITHUB_OUTPUT is not set.");
    appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
    process.stdout.write(lines.join(""));
    return 0;
  }
  for (const note of plan.notes) console.log(`note: ${note}`);
  if (options.plan) {
    for (const { group, command } of plan.steps) console.log(`[${group}] ${command.join(" ")}`);
    return 0;
  }
  return execute(plan.steps);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
