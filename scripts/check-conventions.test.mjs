import assert from "node:assert/strict";
import test from "node:test";
import {
  checkIconSource,
  checkChromeDividers,
  checkSearchFields,
  checkRustLayout,
  compareWaits,
  countRealTimeWaits,
  isOwnSource,
  loweredBaseline,
  waitPattern,
} from "./check-conventions.mjs";

test("only test files are scanned for real-time waits", () => {
  for (const file of [
    "ext/ait-client-core/src/follow/tests.rs",
    "ext/ait-client-core/src/follow/tests/lease.rs",
    "ext/ait-desktop-host/tests/process/daemon.rs",
    "ext/ait-browser-bridge/src/testing/tunnel.rs",
    "ext/ait-voice-pcm/src/test_support.rs",
    "src/theme/theme.test.tsx",
    "src/runtime/store.test.ts",
    "scripts/verify.test.mjs",
  ]) {
    assert.notEqual(waitPattern(file), null, file);
  }
  for (const file of [
    "ext/ait-client-core/src/follow.rs",
    "ext/ait-client-core/src/contests.rs",
    "src/theme/theme-bus.ts",
    "scripts/check-conventions.test.mjs",
  ]) {
    assert.equal(waitPattern(file), null, file);
  }
});

test("the submodule, generated declarations and build output are never scanned", () => {
  for (const file of [
    "vendor/ait",
    "vendor/ait/crates/bot/src/follow/tests.rs",
    ".nsh/types/nsh/test.d.ts",
    "ext/ait-client-core/target/debug/build/x/out/tests.rs",
  ]) {
    assert.equal(isOwnSource(file), false, file);
  }
  for (const file of ["App.tsx", "src/vendor-list.ts", "ext/ait-client-core/src/target.rs"]) {
    assert.equal(isOwnSource(file), true, file);
  }
});

test("Rust waits count sleep calls but not definitions, comments, fixtures or virtual time", () => {
  const source = [
    "tokio::time::sleep(Duration::from_millis(20)).await;",
    "std::thread::sleep(Duration::from_millis(5));",
    "thread::sleep(PAUSE); sleep(PAUSE).await;",
    "() = tokio::time::sleep_until(deadline) => {}",
    "async fn sleep_until(wake: Option<Instant>) {}",
    "// tokio::time::sleep(Duration::from_secs(1)).await;",
    'Fixture::new("receive()\\ntime.sleep(60)");',
    "tokio::time::sleep(Duration::from_secs(5)).await; // virtual time",
    "let slept = asleep(1);",
  ].join("\n");
  assert.equal(countRealTimeWaits(source, waitPattern("ext/x/src/tests.rs")), 5);
});

test("script waits count timer promises, sleep helpers and NSH app waits", () => {
  const source = [
    "await new Promise((resolve) => setTimeout(resolve, 10));",
    "const tick = () => new Promise((r) => setTimeout(r, 0));",
    "await new Promise((resolve) => setTimeout(() => resolve(), 5));",
    "await page.waitForTimeout(300);",
    "await sleep(50);",
    "await setTimeout(20);",
    "await app.wait(200);",
    "await app.wait(200); // virtual time",
    "await app.waitFor(\"Saved\");",
    "const timer = setTimeout(onIdle, 30);",
    "vi.advanceTimersByTime(1000); await sleep(1000); // virtual time",
    "  * await sleep(10) in a doc comment",
  ].join("\n");
  assert.equal(countRealTimeWaits(source, waitPattern("src/x/a.test.tsx")), 7);
});

test("the ratchet fails on rises and new files and asks to lower the baseline on drops", () => {
  const baseline = { "a/tests.rs": 2, "b/tests.rs": 3, "gone/tests.rs": 1 };
  const counts = { "a/tests.rs": 3, "b/tests.rs": 1, "new.test.ts": 1 };
  const { regressions, improvements } = compareWaits(baseline, counts);
  assert.deepEqual(regressions, [
    "a/tests.rs: 3 real-time waits in tests, baseline 2; await the event, channel or process exit instead (AGENTS.md)",
    "new.test.ts: 1 real-time waits in tests, baseline 0; await the event, channel or process exit instead (AGENTS.md)",
  ]);
  assert.deepEqual(
    improvements.map((line) => line.split(";")[0]),
    [
      "b/tests.rs: 1 real-time waits in tests, baseline 3",
      "gone/tests.rs: 0 real-time waits in tests, baseline 1",
    ],
  );
  assert.match(improvements[0], /--update to lower scripts\/real-time-waits\.json$/);
  assert.deepEqual(compareWaits({ "a/tests.rs": 2 }, { "a/tests.rs": 2 }), {
    regressions: [],
    improvements: [],
  });
});

test("updating only lowers counts and drops files that reach zero", () => {
  assert.deepEqual(
    loweredBaseline(
      { "b/tests.rs": 3, "a/tests.rs": 2, "gone/tests.rs": 1 },
      { "a/tests.rs": 5, "b/tests.rs": 1, "new.test.ts": 4 },
    ),
    { "a/tests.rs": 2, "b/tests.rs": 1 },
  );
});

test("Rust test modules live in child files and source files stay under 5000 lines", () => {
  const declared = "pub fn add() {}\n\n#[cfg(test)]\nmod tests;\n";
  assert.deepEqual(checkRustLayout("ext/x/src/lib.rs", declared), []);
  // Support modules may group helpers inline; test modules may not.
  assert.deepEqual(checkRustLayout("ext/x/src/test_support.rs", "pub mod bots {}\n"), []);
  const inline = "fn add() {}\n\n#[cfg(test)]\n#[allow(clippy::pedantic)]\nmod checks {\n}\n";
  const nested = "use super::*;\n\nmod fixtures {\n}\n";
  const named = "pub(crate) mod tests {\n}\n";
  const message =
    "inline test module body; declare it with `mod name;` and move it to a child file";
  assert.deepEqual(checkRustLayout("ext/x/src/a.rs", inline), [`ext/x/src/a.rs: ${message}`]);
  assert.deepEqual(checkRustLayout("ext/x/src/a/tests.rs", nested), [
    `ext/x/src/a/tests.rs: ${message}`,
  ]);
  assert.deepEqual(checkRustLayout("ext/x/src/b.rs", named), [`ext/x/src/b.rs: ${message}`]);

  assert.deepEqual(checkRustLayout("ext/x/src/c.rs", "//\n".repeat(5000)), []);
  assert.deepEqual(checkRustLayout("ext/x/src/c.rs", "//\n".repeat(5001)), [
    "ext/x/src/c.rs: 5001 lines exceeds 5000; split it into a module directory",
  ]);
});

test("views take icons from the generated lucide set instead of drawing their own", () => {
  const drawn = 'const ICON = [["path", { d: "M0 0" }]];';
  assert.equal(checkIconSource("src/shell/ChromeTab.tsx", drawn).length, 1);
  assert.deepEqual(checkIconSource("src/ui/lucide.ts", drawn), []);
  assert.deepEqual(checkIconSource("src/shell/ChromeTab.test.tsx", drawn), []);
  assert.deepEqual(checkIconSource("src/shell/ChromeTab.tsx", "icon={XIcon}"), []);
});

test("the sidebar and shell draw no divider lines", () => {
  const line = '<View class="px-2 border-t border-ait-divider">';
  assert.equal(checkChromeDividers("src/sidebar/SidebarNav.tsx", line).length, 1);
  assert.equal(checkChromeDividers("src/shell/DesktopShell.tsx", 'class="border-b-0"').length, 0);
  assert.equal(checkChromeDividers("src/stream/AgentStreamView.tsx", line).length, 0);
  assert.equal(checkChromeDividers("src/sidebar/SessionsView.tsx", line).length, 0);
});

test("a search field uses the borderless SearchInput", () => {
  const field = (name, text) => `<${name}\n  size="sm"\n  placeholder="${text}"\n/>`;
  assert.equal(checkSearchFields("src/a.tsx", field("Input", "Search tasks")).length, 1);
  assert.equal(checkSearchFields("src/a.tsx", field("Input", "Filter branches...")).length, 1);
  assert.deepEqual(checkSearchFields("src/a.tsx", field("SearchInput", "Search tasks")), []);
  assert.deepEqual(checkSearchFields("src/a.tsx", field("Input", "Search or enter URL")), []);
});
