import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { planVerification } from "./verify.mjs";

const crate = (name, dependencies = [], overrides = {}) => ({
  name,
  dir: `ext/${name}`,
  workspace: "ext",
  locked: true,
  dependencies,
  ...overrides,
});
const graph = [
  crate("ait-wire"),
  crate("ait-client-core", ["ait-wire"]),
  crate("ait-desktop-host", ["ait-client-core"]),
  crate("ait-voice-pcm", ["ait-client-core"]),
];
const scriptTests = [
  "scripts/check-conventions.test.mjs",
  "scripts/check-docs.test.mjs",
  "scripts/verify.test.mjs",
];
const viewTests = [
  "src/composer/composer.test.tsx",
  "src/composer/logic.test.ts",
  "src/theme/theme.test.tsx",
];
const plan = (changed, options = {}) =>
  planVerification({ changed, graph, scriptTests, viewTests, ...options });
const commands = (result, group) =>
  result.steps.filter((step) => step.group === group).map((step) => step.command.join(" "));
const find = (result, text) =>
  result.steps.map((step) => step.command.join(" ")).find((command) => command.includes(text));

test("text checks run for every change, because a rename can break any link", () => {
  const result = plan(["docs/README.md"], { base: "abc" });
  assert.deepEqual(commands(result, "docs"), [
    "node --test scripts/check-docs.test.mjs",
    "node scripts/check-docs.mjs",
    "node --test scripts/check-conventions.test.mjs",
    "node scripts/check-conventions.mjs",
    "git diff --check abc",
  ]);
  assert.deepEqual(result.outputs, { rust: false, ui: false });
  assert.equal(result.steps.length, 5);
  assert.ok(find(plan([]), "git diff --check HEAD"));
});

test("a change outside ext/ runs no Rust checks", () => {
  const files = ["src/theme/theme-bus.ts", "nsh.json", "ext/ait-wire/README.md", "vendor/ait"];
  const result = plan(files);
  assert.deepEqual(commands(result, "rust"), []);
  assert.equal(result.outputs.rust, false);
});

test("owners scope tests only the owning crate but lints its dependents", () => {
  const result = plan(["ext/ait-client-core/src/lib.rs"]);
  const linted = "-p ait-client-core -p ait-desktop-host -p ait-voice-pcm";
  assert.deepEqual(commands(result, "rust"), [
    `cargo fmt --manifest-path ext/Cargo.toml ${linted} --check`,
    `cargo clippy --manifest-path ext/Cargo.toml --locked ${linted} --all-targets -- -D warnings`,
    "cargo test --manifest-path ext/Cargo.toml --locked -p ait-client-core",
    "node --test scripts/check-wire.test.mjs",
    "node scripts/check-wire.mjs",
  ]);
});

test("closure scope tests every dependent, transitively", () => {
  const result = plan(["ext/ait-wire/src/lib.rs"], { scope: "closure" });
  assert.match(
    find(result, "cargo test"),
    / -p ait-client-core -p ait-desktop-host -p ait-voice-pcm -p ait-wire$/,
  );
});

test("crates that are their own workspace get one command each, without a missing lockfile", () => {
  const standalone = ["left", "right"].map((name) =>
    crate(name, [], { workspace: `ext/${name}`, locked: false }),
  );
  const result = plan(["ext/left/src/lib.rs", "ext/right/src/lib.rs"], { graph: standalone });
  assert.deepEqual(
    commands(result, "rust").filter((command) => command.startsWith("cargo test")),
    [
      "cargo test --manifest-path ext/left/Cargo.toml -p left",
      "cargo test --manifest-path ext/right/Cargo.toml -p right",
    ],
  );
});

test("inputs every crate shares lint all of them and leave full tests to an explicit request", () => {
  for (const file of ["ext/Cargo.lock", "ext/.cargo/config.toml", "rustfmt.toml"]) {
    const result = plan([file]);
    assert.match(find(result, "clippy"), /ait-wire/, file);
    assert.equal(find(result, "cargo test"), undefined, file);
    assert.match(result.notes[0], /--scope all/, file);
    assert.match(find(plan([file], { scope: "closure" }), "cargo test"), /ait-wire/, file);
  }
});

test("a path in ext/ with no known owner fails open to every crate", () => {
  const result = plan(["ext/removed/src/lib.rs"], { scope: "closure" });
  assert.match(find(result, "cargo test"), /ait-client-core .*ait-wire/);
});

test("view changes are type-checked and run the tests beside them", () => {
  assert.deepEqual(commands(plan(["src/composer/ComposerBar.tsx"]), "ui"), [
    "nsh check",
    "nsh test src/composer/composer.test.tsx src/composer/logic.test.ts",
  ]);
  assert.deepEqual(commands(plan(["src/theme/theme.test.tsx"]), "ui"), [
    "nsh check",
    "nsh test src/theme/theme.test.tsx",
  ]);
  assert.deepEqual(commands(plan(["src/theme/presets/ely/zinc.json"]), "ui"), [
    "nsh check",
    "nsh test src/theme/theme.test.tsx",
  ]);
  assert.deepEqual(commands(plan(["src/contracts/models.ts"]), "ui"), ["nsh check"]);
  assert.deepEqual(commands(plan(["src/panels/README.md"]), "ui"), []);
});

test("the app's entry, manifest and lockfile are type-checked", () => {
  for (const file of ["App.tsx", "nsh.json", "nsh.lock", "tsconfig.json"]) {
    assert.deepEqual(commands(plan([file]), "ui"), ["nsh check"], file);
  }
});

test("a crate change re-checks the views, whose declarations come from it", () => {
  assert.deepEqual(commands(plan(["ext/ait-wire/src/lib.rs"]), "ui"), ["nsh check"]);
});

test("whole view runs name src, since a bare nsh test also runs vendor/ait's tests", () => {
  for (const scope of ["closure", "all"]) {
    const steps = commands(plan(["src/theme/theme-bus.ts"], { scope }), "ui");
    assert.deepEqual(steps, ["nsh check", "nsh test src"], scope);
  }
});

test("the pipeline's own files exercise everything in CI but not locally", () => {
  for (const file of [".github/workflows/ci.yml", "scripts/verify.mjs", "scripts/toolchain.mjs"]) {
    assert.deepEqual(plan([file]).outputs, { rust: false, ui: false }, file);
    assert.deepEqual(plan([file], { scope: "closure" }).outputs, { rust: true, ui: true }, file);
  }
});

test("an unknown diff runs every group in full", () => {
  const result = plan(null, { scope: "closure" });
  assert.deepEqual(result.outputs, { rust: true, ui: true });
  assert.match(find(result, "cargo test"), /ait-wire/);
  assert.ok(find(result, "nsh test src"));
  assert.ok(find(result, "node --test scripts/verify.test.mjs"));
});

test("a script change runs its sibling test, and shared configuration this one", () => {
  for (const file of ["scripts/verify.mjs", "ait.json", "package.json", ".github/workflows/ci.yml"]) {
    assert.ok(find(plan([file]), "node --test scripts/verify.test.mjs"), file);
  }
  assert.equal(find(plan(["scripts/build-aitd.sh"]), "build-aitd"), undefined);
  // The docs group already runs this one.
  assert.equal(plan(["scripts/check-docs.mjs"]).steps.length, 5);
});

test("--group limits execution without changing what the CI gate reports", () => {
  const result = plan(["ext/ait-wire/src/lib.rs"], { only: ["docs"] });
  assert.deepEqual(new Set(result.steps.map((step) => step.group)), new Set(["docs"]));
  assert.equal(result.outputs.rust, true);
});

const text = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("Ait workspaces, npm and CI run this same script", () => {
  const config = JSON.parse(text("ait.json"));
  assert.match(config.scripts.verify.command, /node scripts\/verify\.mjs/);
  assert.match(config.scripts["build-aitd"].command, /scripts\/build-aitd\.sh/);
  // ait.json is copied onto branches that may predate the setup script.
  assert.match(config.worktree.setup, /^test ! -f scripts\/seed-worktree-target\.mjs \|\| /);
  assert.equal(JSON.parse(text("package.json")).scripts.verify, "node scripts/verify.mjs");

  const jobs = text(".github/workflows/ci.yml").split(/^ {2}(?=[\w-]+:$)/m);
  for (const job of ["changes", "docs", "rust", "ui"]) {
    const body = jobs.find((part) => part.startsWith(`${job}:\n`));
    assert.ok(body?.includes("node scripts/verify.mjs"), job);
  }
});
