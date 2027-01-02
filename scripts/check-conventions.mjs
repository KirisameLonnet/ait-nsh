// Repository conventions a text scan can enforce: AGENTS.md ("Tests wait for events") and the
// test-module and file-size rules in docs/policy/rust.md.
//
//   node scripts/check-conventions.mjs           check the working tree
//   node scripts/check-conventions.mjs --update  lower the real-time wait baseline after a cleanup
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repository = fileURLToPath(new URL("../", import.meta.url));
export const BASELINE_FILE = "scripts/real-time-waits.json";
// Its fixtures spell out the patterns on purpose.
const SELF_TEST = "scripts/check-conventions.test.mjs";
const MAX_RUST_LINES = 5000;

const RUST_TEST_PATH = /(?:^|\/)(?:tests|testing|test_support)(?:\/|\.rs$)|_tests?\.rs$/;
// Test modules proper; `testing` and `test_support` helpers may group items in inline modules.
const RUST_TEST_MODULE_PATH = /(?:^|\/)tests(?:\/|\.rs$)/;
const SCRIPT_TEST_PATH = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
// Third-party sources, generated declarations and build output, tracked or not.
const EXCLUDED_PATH = /^(?:vendor|ext\/vendor|\.nsh)(?:\/|$)|(?:^|\/)(?:target|node_modules)\//;
// Calls that suspend for wall-clock time. `fn sleep(` definitions and `time.sleep` inside embedded
// Python fixtures are not waits by the test itself.
const RUST_WAIT =
  /(?<![\w.]|\bfn\s+)(?:(?:tokio::time|std::thread|thread|time)::)?sleep(?:_until)?\s*\(/g;
const SCRIPT_WAIT =
  /\bwaitForTimeout\s*\(|\bawait\s+[\w.]+\.wait\s*\(|\bsetTimeout\s*\(\s*(?:resolve|res|r|done|next)\b|\bsetTimeout\s*\(\s*\(\)\s*=>\s*(?:resolve|res|r)\s*\(|\bawait\s+(?:sleep|delay|wait|setTimeout)\s*\(/g;
// A wait on a paused Tokio clock, or `app.wait(ms)` of an NSH test opened with a manual clock
// (`open(entry, { clock: {} })`), advances without wall-clock time.
const VIRTUAL_TIME = /\/\/\s*virtual time\b/;
const COMMENT = /^\s*(?:\/\/|\/\*|\*)/;

/** Whether a tracked file is this repository's own source. */
export function isOwnSource(file) {
  return !EXCLUDED_PATH.test(file);
}

/** Which wait pattern applies to a tracked file, or null when it is not a test file. */
export function waitPattern(file) {
  if (file === SELF_TEST) return null;
  if (file.endsWith(".rs")) return RUST_TEST_PATH.test(file) ? RUST_WAIT : null;
  return SCRIPT_TEST_PATH.test(file) ? SCRIPT_WAIT : null;
}

/** Counts real-time waits in one test file, skipping comments and `// virtual time` lines. */
export function countRealTimeWaits(text, pattern) {
  let count = 0;
  for (const line of text.split("\n")) {
    if (COMMENT.test(line) || VIRTUAL_TIME.test(line)) continue;
    count += line.match(pattern)?.length ?? 0;
  }
  return count;
}

/**
 * Compares counts with the committed baseline. A rise or a new file is a regression; a drop must
 * be recorded with `--update` so the next regression is measured from the lower count.
 */
export function compareWaits(baseline, counts) {
  const regressions = [];
  const improvements = [];
  for (const file of new Set([...Object.keys(baseline), ...Object.keys(counts)])) {
    const allowed = baseline[file] ?? 0;
    const actual = counts[file] ?? 0;
    if (actual > allowed) {
      regressions.push(
        `${file}: ${actual} real-time waits in tests, baseline ${allowed}; await the event, ` +
          "channel or process exit instead (AGENTS.md)",
      );
    } else if (actual < allowed) {
      improvements.push(
        `${file}: ${actual} real-time waits in tests, baseline ${allowed}; ` +
          `run node scripts/check-conventions.mjs --update to lower ${BASELINE_FILE}`,
      );
    }
  }
  return { regressions: regressions.toSorted(), improvements: improvements.toSorted() };
}

/** The baseline after a cleanup: each count only goes down, and files at zero drop out. */
export function loweredBaseline(baseline, counts) {
  return Object.fromEntries(
    Object.entries(baseline)
      .map(([file, allowed]) => [file, Math.min(allowed, counts[file] ?? 0)])
      .filter(([, allowed]) => allowed > 0)
      .toSorted(([left], [right]) => (left < right ? -1 : 1)),
  );
}

const INLINE_TEST_MODULE =
  /#\[cfg\(test\)\]\s*(?:#\[[^\]]*\]\s*)*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{|^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+tests?\s*\{/m;
const ANY_INLINE_MODULE = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+\w+\s*\{/m;

/** Rust layout rules from docs/policy/rust.md for one source file. */
export function checkRustLayout(file, text) {
  const problems = [];
  const lines = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
  if (lines > MAX_RUST_LINES) {
    problems.push(
      `${file}: ${lines} lines exceeds ${MAX_RUST_LINES}; split it into a module directory`,
    );
  }
  const inline = RUST_TEST_MODULE_PATH.test(file) ? ANY_INLINE_MODULE : INLINE_TEST_MODULE;
  if (inline.test(text)) {
    problems.push(
      `${file}: inline test module body; declare it with \`mod name;\` and move it to a child file`,
    );
  }
  return problems;
}

// Icons are lucide's, generated by scripts/gen-icons.mjs: a node typed out by hand drifts from the
// original's drawing.
const GENERATED_ICONS = "src/ui/lucide.ts";
const ICON_ELEMENT = /\[\s*["'](?:path|circle|rect|line|polyline|polygon|ellipse)["']\s*,\s*\{/;

/** Problems in one view source file that draws an icon of its own. */
export function checkIconSource(file, text) {
  const view = (file === "App.tsx" || file.startsWith("src/")) && /\.tsx?$/.test(file);
  if (!view || file === GENERATED_ICONS || SCRIPT_TEST_PATH.test(file)) return [];
  return ICON_ELEMENT.test(text)
    ? [`${file}: hand-written icon node; add the lucide name to scripts/gen-icons.mjs instead`]
    : [];
}

// The sidebar and the shell tell their parts apart by fill and spacing, never by a rule.
const CHROME_VIEW_PATH = /^src\/(?:sidebar|shell)\/(?!SessionsView\.)[^/]+(?<!\.test)\.tsx$/;
const DIVIDER_CLASS = /(?<![\w-])border-[tblr](?![\w-])/;

/** Divider classes in the sidebar and shell (`border-b-0` removes one and is fine). */
export function checkChromeDividers(file, text) {
  if (!CHROME_VIEW_PATH.test(file)) return [];
  return text.split("\n").flatMap((line, index) =>
    COMMENT.test(line) || !DIVIDER_CLASS.test(line)
      ? []
      : [`${file}:${index + 1}: divider line in the sidebar or shell; use fill or spacing`],
  );
}

const SEARCH_FIELD = /<Input\b[^>]*?placeholder="(?:Search|Filter) (?!director|parent|or )/g;

/** Search and filter fields have no border: `SearchInput`. Path and URL entries are plain fields. */
export function checkSearchFields(file, text) {
  if (!file.startsWith("src/") || !file.endsWith(".tsx")) return [];
  return [...text.matchAll(SEARCH_FIELD)].map(
    (hit) => `${file}:${text.slice(0, hit.index).split("\n").length}: use SearchInput for a search field`,
  );
}

function trackedFiles() {
  const result = spawnSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: repository,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.status !== 0) throw new Error(`git ls-files failed: ${result.stderr.trim()}`);
  return [...new Set(result.stdout.split("\0"))].filter(
    (file) => file && isOwnSource(file) && existsSync(path.join(repository, file)),
  );
}

function scan(files) {
  const counts = {};
  const problems = [];
  for (const file of files) {
    const pattern = waitPattern(file);
    const rust = file.endsWith(".rs");
    const chrome = CHROME_VIEW_PATH.test(file);
    if (!pattern && !rust && !/\.tsx?$/.test(file)) continue;
    const text = readFileSync(path.join(repository, file), "utf8");
    problems.push(...checkIconSource(file, text));
    if (rust) problems.push(...checkRustLayout(file, text));
    if (chrome) problems.push(...checkChromeDividers(file, text));
    if (file.startsWith("src/")) problems.push(...checkSearchFields(file, text));
    const count = pattern ? countRealTimeWaits(text, pattern) : 0;
    if (count > 0) counts[file] = count;
  }
  return { counts, problems };
}

function main(argv) {
  const update = argv.includes("--update");
  const baselinePath = path.join(repository, BASELINE_FILE);
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const files = trackedFiles();
  const { counts, problems } = scan(files);
  const { regressions, improvements } = compareWaits(baseline, counts);
  if (update && improvements.length > 0) {
    writeFileSync(baselinePath, `${JSON.stringify(loweredBaseline(baseline, counts), null, 2)}\n`);
    console.log(`Lowered ${improvements.length} entries in ${BASELINE_FILE}.`);
  }
  const failures = [...problems, ...regressions, ...(update ? [] : improvements)];
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    return 1;
  }
  const waits = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(
    `Checked ${files.length} files: Rust layout holds; ${waits} real-time waits in ` +
      `${Object.keys(counts).length} test files match ${BASELINE_FILE}.`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
