# Repository guidance

This repository is the NSH 0.12 client of Ait for macOS, iOS, Windows, Linux, Android and Web. `App.tsx` and `src/` are the TSX views, `ext/` the client's Rust modules, and `vendor/ait` the read-only upstream submodule that builds the standalone daemon `aitd`.

Before changing domain boundaries, read `docs/README.md`.

## Before a change

- Before changing a file, run `node scripts/adr.mjs governs <path>` to list the ADRs in force for it.
- Before any TSX or TS change in `App.tsx` or `src/`, read and follow [the NSH TSX guide](docs/policy/nsh-tsx.md). NSH is neither React nor a browser: breaking its rules fails silently, at runtime or in the build.
- Before any Rust change, read and follow [the Rust style guide](docs/policy/rust.md). All Rust changes, including tests and refactors, MUST comply with it.
- Never edit `vendor/ait`. Protocol and daemon changes go upstream; this repository only moves the submodule pointer. Link no crate of it into the client.

## Architecture

- Dependencies point inward. Views depend on `src/contracts`, `src/theme` and `src/ui`, and on other view directories only through their `index.ts`. They take ports from context and never construct an implementation ([ADR-002](docs/decisions/core/adr-002-inward-contracts-and-headless-core.md)).
- State that outlives a connection, and logic that can be judged without a window, belongs in `ext/`: adapters implement ports, `ait-client-core` coordinates sessions, `ait-wire` holds types and codecs only.
- `aitd` stays a separate process that the client reaches only through the negotiated protocol. Decide by capability, not by version ([ADR-001](docs/decisions/clients/adr-001-nsh-base-and-aitd-process-boundary.md)).
- A remote workspace's `localhost` opens through a tunnel or fails; it never falls back to this machine ([ADR-005](docs/decisions/clients/adr-005-loopback-browser-session.md)).

## Views

The NSH TSX guide has the full rules and templates. These are the ones broken most often:

- A component function runs once. Do not destructure props or read a signal into a constant in its body; read `props.x` and `signal()` inside JSX, `computed` or `effect`.
- No React or Solid imports and hooks, no DOM or Node APIs, no lowercase HTML tags. All visible text sits in `<Text>`.
- Materials come only from `src/theme/surface-gate.ts`: glass on floating Apple chrome, flat surfaces with a 1px border elsewhere ([ADR-003](docs/decisions/branding/adr-003-platform-surface-gate.md)).
- Components come from `@/ui`, and only `src/theme/theme-bus.ts` writes the theme. Use semantic tokens, never literal colors ([ADR-004](docs/decisions/ui/adr-004-ui-facade-and-theme-bus.md)).
- Chrome keeps to its content budget and spacing: single-line sidebar titles, short placeholders, icon toolbars, no metric shown twice, no boxes in boxes. Never shorten approvals, warnings or destructive confirmations to fit ([ADR-006](docs/decisions/ui/adr-006-chrome-content-budget.md)).
- The editor has no Vim mode. Do not add or imitate one.

## Verification

- Run format and lint checks appropriate to the changed files before handing off changes. `npm run verify` (`node scripts/verify.mjs`) maps changed files to the format, lint, affected-test and docs checks; CI runs the same script. `--plan` shows what would run.
- Run only tests for the changed code and directly related behavior, including when preparing commits or updating PRs. Run the full Rust workspace tests or `nsh test src` only when the user explicitly requests them; workspace-wide coverage counts as a full test run. A request to commit changes or update a PR does not imply a request for full tests or coverage.
- Never run `nsh test` without a path: it also runs the tests in `vendor/ait`.
- If the current task changes no Rust code in `ext/`, skip Rust tests unless the user explicitly requests them.
- Keep tests next to the owning code: view tests beside the view (`*.test.tsx`), Rust tests in the crate that owns the behavior.
- Tests wait for the event, message or process exit they depend on, not for wall-clock time. `npm run check:conventions` holds each test file to its count in `scripts/real-time-waits.json`: do not add any, run `node scripts/check-conventions.mjs --update` after removing some, and end a line that waits on a paused clock or fake timers with `// virtual time`.

## Records

- Record durable boundary changes as an ADR (see the threshold in [the documentation policy](docs/policy/documentation.md)), then update the architecture overview and the affected spec under `docs/architecture/`. A new ADR takes the number of the pull request that adds it: open the draft PR first, then name the file (PR 950 adds `adr-950-<slug>.md`; one new ADR per PR). Do not regenerate `docs/decisions/README.md` in the PR; `ait-nsh` rebuilds that index after the merge. `docs/README.md` is navigation only; do not list ADRs there.
- Add user-visible changes to `CHANGELOG.md` under Unreleased. List unfinished work in `docs/plans/README.md`, not in specs.
- Never commit credentials, provider tokens, local SQLite databases, or runtime artifacts (`.nsh/`, `target/`, `.tmp/`).
- Several agents may share this working tree. Change only the paths assigned to you, and never discard changes you did not make.
