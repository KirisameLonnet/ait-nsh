# Ait NSH Client

Six-platform native Ait client built on [`longbridge/nsh`](https://github.com/longbridge/nsh) v0.12+ (macOS, iOS, Windows, Linux, Android, Web).

This repository contains **only** the NSH client application; upstream `ait` (including `aitd`) is mounted as a read-only Git Submodule at `vendor/ait`.

## Repository Layout

- `App.tsx`, `nsh.json`, `nsh.lock`, `tsconfig.json` — NSH app entrypoint, manifest, and dependency lockfile (`shadcn-nsh`, `nsh-shadcn`, `tyray-nsh-ui`)
- `src/theme/` — Six-platform hard material gate (`surface-gate.ts`: Apple 26+ Liquid Glass & legacy frosted fallback vs flat 1px crisp borders on Windows/Linux/Android/Web), atomic JSON theme hot-switching bus (`theme-bus.ts`), Ait Quiet Default + 24 ELY palettes (`presets/`)
- `src/ui/` — Unified UI export hub (`shadcn-nsh`, `nsh-shadcn` `Questionnaire`, `tyray-nsh-ui` `TerminalTabs` & `Mentions`), `<FloatingChrome>`, `<ReadingCanvas>`, spring motion & haptics
- `src/contracts/` — Frozen cross-shard domain models, panel registry protocol, reactive store port, daemon transport port, and command registry
- `src/shell/` — Adaptive desktop/tablet/mobile shell (Wave 1 Shard A)
- `ext/` — Reserved for client-side Rust `nshm` modules (protocol, relay E2EE, PTY, voice PCM, browser tunnel)
- `vendor/ait/` — Read-only upstream `ait-app/ait` Git Submodule (`v0.4.3` / `70ef53d34`)
- `scripts/build-aitd.sh` — On-demand build helper for standalone `aitd` from `vendor/ait/Cargo.toml`
- `AGENTS.md` & `docs/ui-blueprint.md` — NSH 0.12 coding rules and full UI/UX parallel sharding blueprint

## Development Commands

Use the isolated NSH Rust toolchain PATH when running `nsh`:

```bash
PATH="$HOME/.local/share/rustup-nsh/bin:$HOME/.local/bin:$PATH" nsh check
PATH="$HOME/.local/share/rustup-nsh/bin:$HOME/.local/bin:$PATH" nsh test
```

To build standalone `aitd` on demand:

```bash
./scripts/build-aitd.sh [--release]
```
