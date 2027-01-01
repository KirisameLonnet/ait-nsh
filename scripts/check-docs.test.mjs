import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  LEGACY_DUPLICATE_NUMBERS,
  checkDecisions,
  checkPullRequest,
  governing,
  indexIntroduction,
  parseFrontMatter,
  readDecisions,
  renderIndex,
  repositoryPath,
} from "./adr.mjs";
import {
  checkCurrentGuides,
  checkDocumentationLayout,
  checkDocumentationLinks,
  markdownFiles,
} from "./check-docs.mjs";

test("checks local links and images without interpreting examples or remote URLs", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "ait-doc-links-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "guide"));
  writeFileSync(path.join(root, "guide", "present file.md"), "# Present");
  const file = path.join(root, "README.md");
  writeFileSync(
    file,
    [
      "[Present](guide/present%20file.md#present)",
      "[Directory](guide)",
      "[External](https://example.com/missing.md)",
      "[Anchor](#heading)",
      "```markdown\n[Example](missing-example.md)\n```",
      "[Missing](missing.md)",
      "![Missing image](missing.png)",
    ].join("\n"),
  );
  assert.deepEqual(checkDocumentationLinks([file]), [
    `${file}: missing local link missing.md`,
    `${file}: missing local link missing.png`,
  ]);
  assert.deepEqual(
    checkDocumentationLinks([file], () => "[Only what the reader returns](guide)"),
    [],
  );
});

test("the docs navigation links no ADR and docs/reports holds only its README", () => {
  const navigation = [
    "- [ADR 分类索引](decisions/README.md)",
    "- [Provider 规格](architecture/provider.md#测试归属)",
    "- [Readback](decisions/ui/adr-237-opencode-child-terminal-readback.md)：detail",
  ].join("\n");
  assert.deepEqual(checkDocumentationLayout({ navigation, reports: ["README.md", "run.md"] }), [
    "docs/README.md: links ADR decisions/ui/adr-237-opencode-child-terminal-readback.md; link the spec or operations page, or decisions/README.md",
    "docs/reports/run.md: put verification evidence in the PR description",
  ]);
  assert.deepEqual(checkDocumentationLayout({ navigation: "", reports: ["README.md"] }), []);
});

test("Markdown discovery skips vendored, generated and built trees and absent directories", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "ait-doc-files-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const directory of ["guide", "vendor/ait", ".nsh/types", "ait-client-core/target/doc"]) {
    mkdirSync(path.join(root, directory), { recursive: true });
    writeFileSync(path.join(root, directory, "page.md"), "# Page");
  }
  assert.deepEqual(markdownFiles(root), [path.join(root, "guide", "page.md")]);
  assert.deepEqual(markdownFiles(path.join(root, "ext")), []);
});

function decisionTree(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "ait-adr-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    const target = path.join(root, "docs", "decisions", file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return root;
}

const adr = (number, fields, title = `ADR-${number}：Title`) =>
  `---\n${fields}\n---\n\n# ${title}\n\n## 背景\n`;
const accepted = (number, extra = "") =>
  adr(
    number,
    `id: ADR-${number}\nstatus: accepted\ndate: 2026-11-10\n${extra}paths:\n  - ext/ait-client-core`,
  );
const ownedPaths = (owned) => owned === "ext/ait-client-core";

test("parses block and flow lists, including flow lists the formatter wraps", () => {
  const parsed = parseFrontMatter(
    '---\nid: ADR-001\namends:\n  - "clients/adr-001-a.md"\npaths:\n  [ext/ait-client-core, src/panels]\n---\n\n# x',
  );
  assert.deepEqual(parsed.fields, {
    id: "ADR-001",
    amends: ["clients/adr-001-a.md"],
    paths: ["ext/ait-client-core", "src/panels"],
  });
  assert.deepEqual(parsed.problems, []);
  assert.equal(parseFrontMatter("# ADR-001：No metadata"), null);
});

test("ADR metadata needs known statuses, required fields, real targets and owning paths", (t) => {
  const root = decisionTree(t, {
    "clients/adr-300-good.md": accepted("300", "amends:\n  - clients/adr-301-bad.md\n"),
    "clients/adr-301-bad.md": adr(
      "301",
      "id: ADR-301\nstatus: Accepted\ndate: 2026-13-01\nsupersedes:\n  - clients/adr-999-gone.md\npaths:\n  - ext/missing",
    ),
    "clients/adr-302-partial.md": adr("302", "id: ADR-303\nstatus: accepted"),
    "clients/adr-303-plain.md": "# ADR-303：Old header style\n\n- 状态：接受\n",
  });
  const problems = checkDecisions(readDecisions(root), { exists: ownedPaths });
  const decisions = "docs/decisions/clients";
  assert.deepEqual(problems, [
    `${decisions}/adr-303-plain.md: missing front matter`,
    `${decisions}/adr-302-partial.md: missing required field date`,
    `${decisions}/adr-302-partial.md: missing required field paths`,
    `${decisions}/adr-302-partial.md: id ADR-303 does not match file number 302`,
    `${decisions}/adr-301-bad.md: status Accepted is not one of proposed, accepted, superseded, withdrawn`,
    `${decisions}/adr-301-bad.md: date 2026-13-01 is not YYYY-MM-DD`,
    `${decisions}/adr-301-bad.md: path ext/missing does not exist`,
    `${decisions}/adr-301-bad.md: supersedes target clients/adr-999-gone.md does not exist`,
  ]);
});

test("superseded status and supersedes links must agree", (t) => {
  const root = decisionTree(t, {
    "clients/adr-300-old.md": accepted("300"),
    "clients/adr-301-new.md": accepted("301", "supersedes:\n  - clients/adr-300-old.md\n"),
    "clients/adr-302-orphan.md": adr(
      "302",
      "id: ADR-302\nstatus: superseded\ndate: 2026-11-10\npaths:\n  - ext/ait-client-core",
    ),
  });
  assert.deepEqual(checkDecisions(readDecisions(root), { exists: ownedPaths }), [
    "docs/decisions/clients/adr-302-orphan.md: status is superseded but no ADR lists it in supersedes",
    "docs/decisions/clients/adr-300-old.md: superseded by clients/adr-301-new.md but status is accepted",
  ]);
});

test("every repeated number fails, since this repository has no legacy duplicates", (t) => {
  assert.equal(LEGACY_DUPLICATE_NUMBERS.size, 0);
  const root = decisionTree(t, {
    "clients/adr-074-a.md": accepted("074"),
    "core/adr-074-b.md": accepted("074"),
    "clients/adr-180-a.md": accepted("180"),
    "core/adr-180-b.md": accepted("180"),
    "ui/adr-180-c.md": accepted("180"),
    "clients/adr-300-a.md": accepted("300"),
    "clients/adr-300-b.md": accepted("300"),
  });
  assert.deepEqual(checkDecisions(readDecisions(root), { exists: ownedPaths }), [
    "docs/decisions: ADR-300 is used by 2 files (clients/adr-300-a.md, clients/adr-300-b.md); each ADR needs its own number",
    "docs/decisions: ADR-180 is used by 3 files (clients/adr-180-a.md, core/adr-180-b.md, ui/adr-180-c.md); each ADR needs its own number",
    "docs/decisions: ADR-074 is used by 2 files (clients/adr-074-a.md, core/adr-074-b.md); each ADR needs its own number",
  ]);
});

test("the index keeps its introduction and annotates relations", (t) => {
  const root = decisionTree(t, {
    "clients/adr-300-old.md": adr(
      "300",
      "id: ADR-300\nstatus: superseded\ndate: 2026-11-01\npaths:\n  - ext/ait-client-core",
    ),
    "clients/adr-301-base.md": accepted("301"),
    "clients/adr-302-new.md": accepted(
      "302",
      "supersedes:\n  - clients/adr-300-old.md\namends:\n  - clients/adr-301-base.md\n",
    ),
  });
  const decisions = readDecisions(root);
  const index = renderIndex(decisions, "# Index\n\nIntro.\n\n## 桌面、移动与宿主集成\n\n- stale\n");
  assert.match(
    index,
    /^# Index\n\nIntro\.\n\n## [\s\S]*\n## 桌面、移动与宿主集成\n\n- \[ADR-302：Title\]\(clients\/adr-302-new\.md\)\n/,
  );
  assert.match(index, /\(clients\/adr-301-base\.md\)（经 \[ADR-302\]\(clients\/adr-302-new\.md\) 修订）/);
  assert.match(index, /\(clients\/adr-300-old\.md\)（已由 \[ADR-302\]\(clients\/adr-302-new\.md\) 取代）/);
  assert.equal(renderIndex(decisions, index), index);
  assert.equal(indexIntroduction(index), "# Index\n\nIntro.\n\n");
  assert.equal(indexIntroduction("# Index\n"), "# Index\n");
});

test("a pull request numbers its new ADR after itself and leaves the index sections alone", (t) => {
  const root = decisionTree(t, {
    "clients/adr-074-a.md": accepted("074"),
    "core/adr-074-b.md": accepted("074"),
    "clients/adr-300-renamed.md": accepted("300"),
    "clients/adr-301-moved.md": accepted("301"),
    "clients/adr-302-next-free-number.md": accepted("302"),
    "ui/adr-074-c.md": accepted("074"),
    "clients/adr-950-new.md": accepted("950"),
  });
  const decisions = readDecisions(root);
  const baseFiles = [
    "README.md",
    "clients/adr-074-a.md",
    "core/adr-074-b.md",
    "clients/adr-300-old-name.md",
    "ui/adr-301-moved.md",
  ];
  const baseIndex = "# Index\n\nIntro.\n\n## 桌面、移动与宿主集成\n\n- base\n";
  const check = (overrides) =>
    checkPullRequest({
      decisions,
      baseFiles,
      index: baseIndex,
      baseIndex,
      pullNumber: 950,
      ...overrides,
    });
  assert.deepEqual(check(), [
    "docs/decisions/clients/adr-302-next-free-number.md: a new ADR takes the number of the pull request that adds it; renumber it to ADR-950 (file name, id, title and references)",
    "docs/decisions/ui/adr-074-c.md: a new ADR takes the number of the pull request that adds it; renumber it to ADR-950 (file name, id, title and references)",
  ]);
  assert.deepEqual(
    check({ pullNumber: 302 }).map((problem) => problem.split(":")[0]),
    ["docs/decisions/clients/adr-950-new.md", "docs/decisions/ui/adr-074-c.md"],
  );
  assert.deepEqual(
    check({
      decisions: decisions.filter((decision) => !["302", "074"].includes(decision.number)),
      index: "# Index\n\nA reworded introduction.\n\n## 桌面、移动与宿主集成\n\n- base\n",
    }),
    [],
  );
  assert.deepEqual(check({ decisions: [], index: renderIndex(decisions, baseIndex) }), [
    "docs/decisions/README.md: the index is regenerated on ait-nsh after the merge; restore everything below its introduction from the base branch",
  ]);
});

test("governing ADRs match by path prefix in both directions and skip replaced ones", (t) => {
  const root = decisionTree(t, {
    "clients/adr-300-old.md": adr(
      "300",
      "id: ADR-300\nstatus: superseded\ndate: 2026-11-01\npaths:\n  - ext/ait-client-core",
    ),
    "clients/adr-301-new.md": accepted("301", "supersedes:\n  - clients/adr-300-old.md\n"),
    "clients/adr-302-app.md": adr(
      "302",
      "id: ADR-302\nstatus: accepted\ndate: 2026-11-10\npaths:\n  - src/panels/browser",
    ),
  });
  const decisions = readDecisions(root);
  const files = (target, options) => governing(decisions, target, options).map((d) => d.file);
  assert.deepEqual(files("ext/ait-client-core/src/lib.rs"), ["clients/adr-301-new.md"]);
  assert.deepEqual(files("ext/ait-client-core", { all: true }), [
    "clients/adr-301-new.md",
    "clients/adr-300-old.md",
  ]);
  assert.deepEqual(files("src/panels"), ["clients/adr-302-app.md"]);
  assert.deepEqual(files("ext/ait-client-core-extra"), []);
  assert.equal(
    repositoryPath("./ext/ait-client-core/", { cwd: root, root }),
    "ext/ait-client-core",
  );
});

test("guide links follow nested paths, Unicode headings and duplicate suffixes", () => {
  const guides = new Map([
    ["README.md", "[guide](operations/a.md#%E4%B8%BB%E6%9C%BA-api-1)"],
    ["operations/a.md", "## 主机 API\n## 主机 API\n[local](#主机-api)\n[other](../policy/b.md#ok)"],
    ["policy/b.md", "# OK\n```md\n[example](#missing)\n```\n`[sample](#missing)`"],
  ]);
  assert.deepEqual(checkCurrentGuides(guides, {}), []);
  guides.set("policy/b.md", "# Renamed");
  assert.deepEqual(checkCurrentGuides(guides, {}), [
    "operations/a.md: missing heading policy/b.md#ok",
  ]);
});

test("an isolated cycle cannot make guides reachable", () => {
  const guides = new Map([
    ["README.md", "# Docs"],
    ["a.md", "[b](b.md)"],
    ["b.md", "[a](a.md)"],
  ]);
  assert.deepEqual(checkCurrentGuides(guides, {}), [
    "a.md: unreachable from docs/README.md",
    "b.md: unreachable from docs/README.md",
  ]);
});

test("checks root npm commands but skips workspace scripts and JSON examples", () => {
  const commands = [
    "`npm run check:docs`",
    "npm run test --workspace=@ait/app",
    "npm run app -w app",
    '{"command":"npm run dev"}',
    "npm run gone",
    "`npm run typo`",
  ];
  assert.deepEqual(
    checkCurrentGuides(new Map([["README.md", commands.join("\n")]]), {
      "check:docs": "node check",
    }),
    ["README.md: unknown root npm script gone", "README.md: unknown root npm script typo"],
  );
});
