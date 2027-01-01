# Ait NSH

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="resources/brand/logo-dark.svg" />
  <img src="resources/brand/logo.svg" alt="Ait logo" width="96" height="96" />
</picture>

**The Ait client rewritten with a native UI: watch and steer coding agents on all your machines from one place.**

[简体中文](README.md) · English

Ait NSH rewrites the [Ait](https://github.com/ait-app/ait) client with [nsh](https://github.com/longbridge/nsh) 0.12. The UI is written in TSX and rendered natively, without Electron or React Native, from one codebase for macOS, iOS, Windows, Linux, Android, and Web.

Features and structure follow the original Ait one to one; the only deliberate omission is the editor's Vim key bindings. The `aitd` daemon comes unchanged from upstream (the `vendor/ait` submodule), so the client talks to the same hosts, Hub, and accounts.

> This is an independent work in progress, not an official Ait release. There are no downloadable packages yet; build from source.

## What you can do

- **Multiple hosts**: connect by address or over SSH, run a local `aitd` on desktop, or sign in to an Ait account to reach remote hosts through the Hub.
- **Conversations and approvals**: follow agent timelines; send, queue, or interrupt messages; answer permission, plan, and question prompts; manage subagents; rewind and export sessions.
- **Workbench**: projects and Git worktrees, terminals, diff review, Git actions and pull requests, a code editor, file tree, notepad, and a built-in browser (which can tunnel to a remote `localhost`).
- **Automation and management**: task board, schedules, Workspace Bots, usage statistics, and Provider, Skills, and host settings.
- **Voice**: dictation and realtime voice (not yet verified on devices).

Which coding agents are supported and how cross-host orchestration works are up to `aitd`; see the [upstream README](https://github.com/ait-app/ait/blob/main/README.en.md).

Still in progress:

- Sharing and collaboration
- The libghostty terminal by default (currently an optional feature; the nsh terminal is used)
- Desktop integration: system notifications, `ait://` deep links, tray
- Remote desktop (not started)
- Nine interface languages (not started; English only for now)

## How it differs from the original client

- **Native UI**: drawn with each system's native views.
- **Platform materials**: floating controls use Liquid Glass on macOS / iOS 26 and later, a frosted material on older Apple systems, and flat surfaces with a thin border elsewhere.
- **Separate layouts**: drawers and bottom sheets on phones, split panes on desktop, something in between on tablets.
- **Colors**: several built-in palettes, theme import, and the system accent color where available.

## Platform status

| Platform | Status                                                                              |
| -------- | ----------------------------------------------------------------------------------- |
| Linux    | Desktop exercised end to end against a real local `aitd`; in development            |
| macOS    | Shares the code; not verified on a device                                           |
| Windows  | Shares the code; not verified on a device                                           |
| iOS      | Shares the code; not verified on a device                                           |
| Android  | Shares the code; not verified on a device                                           |
| Web      | Shares the code; not verified in a browser                                          |

End-to-end tests call no real model service, and test the account and Hub path against a local stand-in.

## Getting started

### 1. Get the source

```bash
git clone --recurse-submodules https://github.com/KirisameLonnet/ait-nsh.git
cd ait-nsh
```

### 2. Set up the toolchain

**Nix** (macOS / Linux): run `nix develop`, or install direnv and run `direnv allow` once. The shell provides nsh 0.12.0 and Rust.

**Manual**:

- Git and Node.js 24 or later
- Rust, at the version in `vendor/ait/rust-toolchain.toml` (building `aitd` needs rustup or that same version)
- [nsh](https://github.com/longbridge/nsh/releases) 0.12
- On Linux, also the ALSA development package (such as `libasound2-dev`); the built-in browser needs WebKitGTK

The repository scripts use only Node built-ins, so running the app needs no `npm install`.

### 3. Build `aitd` (optional)

The app package does not ship `aitd`. A debug build run from the repository manages `resources/bin/aitd` if it exists; otherwise the client only connects to a daemon that is already running.

```bash
npm run build:aitd -- --release   # writes resources/bin/aitd
```

### 4. Run the client

```bash
nsh run                           # desktop app for the current system
```

`nsh run --target ios`, `android`, or `web` runs other targets (unverified, see above).

To connect to a standalone daemon, start one in another terminal:

```bash
./resources/bin/aitd run --data-dir ~/.ait-nsh-dev --listen 127.0.0.1:7317
```

Then choose **Add host** in the client, enter port `7317`, and use the contents of `~/.ait-nsh-dev/local-api.token` as the password. A separate data directory and port keep your existing Ait untouched.

### Package

```bash
nsh package --target linux --format appimage
nsh package --target macos
```

For other targets and signing options, see `nsh package --help` and [development and packaging](docs/operations/development.md).

## Development

| Path         | Contents                                                     |
| ------------ | ------------------------------------------------------------ |
| `App.tsx`    | App entry point                                              |
| `src/`       | Views, theme, and port definitions                           |
| `ext/`       | Client Rust modules: protocol, sessions, native capabilities |
| `e2e/`       | End-to-end tests                                             |
| `scripts/`   | Check, build, and test scripts                               |
| `vendor/ait` | Upstream Ait (read-only submodule); `aitd` is built from it  |

```bash
npm run verify                                          # format, lint, test and docs checks for your changes
node scripts/toolchain.mjs nsh check                    # type check
node scripts/toolchain.mjs nsh test src/theme/theme.test.tsx
node scripts/e2e.mjs shell                              # one end-to-end suite
```

End-to-end tests run on Linux and need `npm run build:aitd` first (a debug build is enough). Do not run `nsh test` without a path: it also runs the tests in `vendor/ait`.

Read the [repository guidelines](AGENTS.md) before contributing.

## Documentation

Most project documentation is written in Simplified Chinese.

- [Documentation index](docs/README.md)
- [Architecture overview](docs/architecture/README.md)
- [Development and packaging](docs/operations/development.md)
- Protocol, `aitd`, the Hub service, and private deployment: see [upstream Ait](https://github.com/ait-app/ait)

## License and acknowledgements

This project is licensed under the [Apache License 2.0](LICENSE); see [NOTICE](NOTICE) for origins and attribution.

Parts of the code and the logo come from [Ait](https://github.com/ait-app/ait), which is also licensed under the [Apache License 2.0](https://github.com/ait-app/ait/blob/main/LICENSE), and its client was originally based on [Paseo](https://github.com/ait-app/ait/blob/main/paseo/README.md).

Thanks to [nsh](https://github.com/longbridge/nsh), [shadcn-nsh](https://github.com/aningdev/shadcn-nsh), [nsh-shadcn](https://github.com/caoxing9/nsh-shadcn), [tyray-nsh-ui](https://github.com/TyrayLabs/tyray-nsh-ui), and [libghostty](https://github.com/ghostty-org/ghostty). Third-party code keeps its own licenses and copyright notices.
