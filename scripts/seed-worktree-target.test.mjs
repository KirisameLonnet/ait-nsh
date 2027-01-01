import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  cargoWorkspaces,
  chooseSeed,
  prepareSubmodule,
  seedWorktreeTarget as seed,
  workspaceCrates,
} from "./seed-worktree-target.mjs";

const seedWorktreeTarget = (worktree, options) => seed(worktree, "ext", options);

const rust = "rustc 1.98.1 (48a229cea 2026-09-01)";
const candidate = (root, freshness, overrides = {}) => ({
  root,
  freshness,
  device: 1,
  rustInfo: rust,
  ...overrides,
});
const wanted = { device: 1, rustVersion: "1.98.1" };

test("chooses the most recently built checkout", () => {
  assert.equal(chooseSeed([candidate("old", 1), candidate("new", 2)], wanted).root, "new");
});

test("rejects other toolchains, since cargo would rebuild everything anyway", () => {
  const stale = candidate("stale", 9, { rustInfo: "rustc 1.90.0 (aaaaaaaaa 2026-01-01)" });
  assert.equal(chooseSeed([stale, candidate("match", 1)], wanted).root, "match");
});

test("rejects other volumes, where a clone would be a full copy", () => {
  assert.equal(chooseSeed([candidate("usb", 9, { device: 2 })], wanted), null);
});

function repository(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "ait-seed-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const main = path.join(root, "main");
  mkdirSync(main);
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: main, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "--quiet");
  mkdirSync(path.join(main, "ext"));
  writeFileSync(path.join(main, "ext/Cargo.toml"), "[workspace]\n");
  writeFileSync(path.join(main, "ext/rust-toolchain.toml"), 'channel = "1.98.1"\n');
  writeFileSync(path.join(main, ".gitignore"), "target/\n");
  git("add", ".");
  git(
    "-c",
    "user.name=CI",
    "-c",
    "user.email=ci@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "init",
  );
  const worktree = path.join(root, "feature");
  git("worktree", "add", "--quiet", "-b", "feature", worktree);
  return { main, worktree };
}

function build(root, artifact = "artifact") {
  mkdirSync(path.join(root, "ext/target/debug/.fingerprint"), { recursive: true });
  writeFileSync(path.join(root, "ext/target/debug/deps.rlib"), artifact);
  for (const unit of [
    "domain-0123456789abcdef",
    "provider-core-0123456789abcdef",
    "provider_core-abcdef0123456789",
    "domain-extra-0123456789abcdef",
  ]) {
    mkdirSync(path.join(root, "ext/target/debug/.fingerprint", unit));
  }
  writeFileSync(path.join(root, "ext/target/.rustc_info.json"), rust);
  mkdirSync(path.join(root, "ext/target/release"));
}

test("finds the workspaces that own a target directory, and no member crate", (t) => {
  const { worktree } = repository(t);
  for (const [directory, manifest] of [
    ["vendor/ait", "[workspace]\n"],
    ["ext/member", '[package]\nname = "member"\n'],
    ["ext/standalone", '[package]\nname = "standalone"\n\n[workspace]\n'],
  ]) {
    mkdirSync(path.join(worktree, directory), { recursive: true });
    writeFileSync(path.join(worktree, directory, "Cargo.toml"), manifest);
  }
  assert.deepEqual(cargoWorkspaces(worktree), ["vendor/ait", "ext", "ext/standalone"]);
  assert.deepEqual(workspaceCrates(worktree).toSorted(), ["member", "standalone"]);
});

test("checks out vendor/ait from the main checkout's objects without depending on them", (t) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "ait-submodule-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // The submodule's URL is a local path, which Git refuses to clone by default.
  const allow = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "protocol.file.allow" };
  for (const [name, value] of Object.entries({ ...allow, GIT_CONFIG_VALUE_0: "always" })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  const identity = ["-c", "user.name=CI", "-c", "user.email=ci@example.invalid"];
  const git = (cwd, ...args) => {
    const command = [...identity, "-c", "commit.gpgsign=false", ...args];
    const result = spawnSync("git", command, { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  const [upstream, main, worktree] = ["upstream", "main", "feature"].map((name) =>
    path.join(root, name),
  );
  mkdirSync(upstream);
  git(upstream, "init", "--quiet");
  writeFileSync(path.join(upstream, "Cargo.toml"), "[workspace]\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "-qm", "init");
  mkdirSync(main);
  git(main, "init", "--quiet");
  git(main, "submodule", "--quiet", "add", upstream, "vendor/ait");
  git(main, "commit", "-qm", "init");
  git(main, "worktree", "add", "--quiet", "-b", "feature", worktree);

  assert.equal(prepareSubmodule(worktree), "Checked out vendor/ait.");
  assert.equal(existsSync(path.join(worktree, "vendor/ait/Cargo.toml")), true);
  const alternates = ".git/worktrees/feature/modules/vendor/ait/objects/info/alternates";
  assert.equal(existsSync(path.join(main, alternates)), false);
  assert.match(prepareSubmodule(worktree), /already checked out/);
});

test("leaves an existing target directory alone", (t) => {
  const { main, worktree } = repository(t);
  build(main);
  mkdirSync(path.join(worktree, "ext/target"));
  assert.match(seedWorktreeTarget(worktree), /already exists/);
  assert.equal(existsSync(path.join(worktree, "ext/target/debug")), false);
});

test("preserves a LayerFS-inherited warm target directory untouched", (t) => {
  const { main, worktree } = repository(t);
  build(main, "main-checkout-artifact");
  build(worktree, "layerfs-warm-base-artifact");
  let cloned = false;
  const result = seedWorktreeTarget(worktree, {
    copyWithCloneProbe: () => {
      cloned = true;
      return true;
    },
  });
  assert.match(result, /already exists/);
  assert.equal(cloned, false);
  assert.equal(
    readFileSync(path.join(worktree, "ext/target/debug/deps.rlib"), "utf8"),
    "layerfs-warm-base-artifact",
  );
  assert.equal(
    existsSync(path.join(worktree, "ext/target/debug/.fingerprint/domain-0123456789abcdef")),
    true,
  );
});

test("skips safely across devices such as a first LayerFS mount without copying", (t) => {
  const { main, worktree } = repository(t);
  build(main, "main-checkout-artifact");
  let probeCalled = false;
  let cloneCalled = false;
  const result = seedWorktreeTarget(worktree, {
    statSync: (targetPath) => {
      const info = statSync(targetPath);
      // Simulate the new worktree living on a LayerFS FUSE/NFS mount distinct from main.
      const dev = path.resolve(targetPath) === path.resolve(worktree) ? info.dev + 999 : info.dev;
      return { dev, mtimeMs: info.mtimeMs };
    },
    copyWithCloneProbe: () => {
      probeCalled = true;
      return true;
    },
    cloneEntry: () => {
      cloneCalled = true;
      return { status: 0, stderr: "" };
    },
  });
  assert.match(result, /on this volume; skipping the seed/);
  assert.equal(probeCalled, false);
  assert.equal(cloneCalled, false);
  assert.equal(existsSync(path.join(worktree, "ext/target")), false);
});

test("skips cleanly and removes staging when copy-on-write cloning is unsupported", (t) => {
  const { main, worktree } = repository(t);
  build(main);
  const result = seedWorktreeTarget(worktree, {
    copyWithCloneProbe: () => false,
  });
  assert.match(result, /cannot clone files; skipping the seed/);
  assert.equal(existsSync(path.join(worktree, "ext/target")), false);
  assert.deepEqual(spawnSync("ls", [path.join(worktree, ".tmp")], { encoding: "utf8" }).stdout, "");
});

test("ignores unmounted or missing sibling worktrees and avoids self-seeding through symlinks", (t) => {
  const { main, worktree } = repository(t);
  const stale = path.join(path.dirname(worktree), "unmounted-layerfs");
  const add = spawnSync("git", ["worktree", "add", "--quiet", "-b", "unmounted", stale], {
    cwd: main,
    encoding: "utf8",
  });
  assert.equal(add.status, 0, add.stderr);
  rmSync(stale, { recursive: true, force: true });

  const link = path.join(path.dirname(worktree), "feature-link");
  symlinkSync(worktree, link);
  assert.match(seedWorktreeTarget(link), /skipping the seed/);
  assert.equal(existsSync(path.join(worktree, "ext/target")), false);
});

test("clones dev artifacts and drops both hyphenated and underscored workspace fingerprints", (t) => {
  const { main, worktree } = repository(t);
  build(main);
  mkdirSync(path.join(worktree, "ext/domain"), { recursive: true });
  writeFileSync(path.join(worktree, "ext/domain/Cargo.toml"), 'name = "domain"\n');
  mkdirSync(path.join(worktree, "ext/provider/core"), { recursive: true });
  writeFileSync(path.join(worktree, "ext/provider/core/Cargo.toml"), 'name = "provider-core"\n');

  const result = seedWorktreeTarget(worktree, {
    copyWithCloneProbe: (source, destination) => {
      cpSync(source, destination);
      return true;
    },
    cloneEntry: (source, destination) => {
      cpSync(source, destination, { recursive: true });
      return { status: 0, stderr: "" };
    },
  });
  assert.match(result, /Seeded ext\/target /);
  assert.equal(readFileSync(path.join(worktree, "ext/target/debug/deps.rlib"), "utf8"), "artifact");
  assert.equal(existsSync(path.join(worktree, "ext/target/release")), false);
  assert.equal(readFileSync(path.join(worktree, "ext/target/.rustc_info.json"), "utf8"), rust);
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: worktree,
    encoding: "utf8",
  });
  assert.doesNotMatch(status.stdout, /\.tmp/);
  const fingerprints = path.join(worktree, "ext/target/debug/.fingerprint");
  assert.equal(existsSync(path.join(fingerprints, "domain-0123456789abcdef")), false);
  assert.equal(existsSync(path.join(fingerprints, "provider-core-0123456789abcdef")), false);
  assert.equal(existsSync(path.join(fingerprints, "provider_core-abcdef0123456789")), false);
  assert.equal(existsSync(path.join(fingerprints, "domain-extra-0123456789abcdef")), true);
  assert.deepEqual(spawnSync("ls", [path.join(worktree, ".tmp")], { encoding: "utf8" }).stdout, "");
});

test("skips quietly when no checkout has been built", (t) => {
  const { worktree } = repository(t);
  assert.match(seedWorktreeTarget(worktree), /skipping the seed/);
  assert.equal(existsSync(path.join(worktree, "ext/target")), false);
});

test(
  "clones the dev profile only and leaves no staging directory",
  { skip: process.platform !== "darwin" },
  (t) => {
    const { main, worktree } = repository(t);
    build(main);
    assert.match(seedWorktreeTarget(worktree), /Seeded ext\/target /);
    assert.equal(readFileSync(path.join(worktree, "ext/target/debug/deps.rlib"), "utf8"), "artifact");
    assert.equal(existsSync(path.join(worktree, "ext/target/release")), false);
    assert.equal(readFileSync(path.join(worktree, "ext/target/.rustc_info.json"), "utf8"), rust);
    assert.deepEqual(
      spawnSync("ls", [path.join(worktree, ".tmp")], { encoding: "utf8" }).stdout,
      "",
    );
  },
);

test(
  "drops workspace fingerprints so another branch's output can never look fresh",
  { skip: process.platform !== "darwin" },
  (t) => {
    const { main, worktree } = repository(t);
    build(main);
    mkdirSync(path.join(worktree, "ext/domain"), { recursive: true });
    writeFileSync(path.join(worktree, "ext/domain/Cargo.toml"), 'name = "domain"\n');
    // `ext/provider` is a directory of crates, so its members are found one level down.
    mkdirSync(path.join(worktree, "ext/provider/core"), { recursive: true });
    writeFileSync(
      path.join(worktree, "ext/provider/core/Cargo.toml"),
      'name = "provider-core"\n',
    );
    assert.deepEqual(workspaceCrates(worktree).toSorted(), ["domain", "provider-core"]);
    assert.match(seedWorktreeTarget(worktree), /Seeded ext\/target /);
    const fingerprints = path.join(worktree, "ext/target/debug/.fingerprint");
    assert.equal(existsSync(path.join(fingerprints, "domain-0123456789abcdef")), false);
    // A registry crate whose name merely starts with a workspace crate's name stays reusable.
    assert.equal(existsSync(path.join(fingerprints, "domain-extra-0123456789abcdef")), true);
  },
);
