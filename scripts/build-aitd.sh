#!/usr/bin/env bash
# Build standalone `aitd` from the pinned read-only `vendor/ait` submodule into `resources/bin/aitd`.
# All Cargo build artifacts stay outside `vendor/ait` under `target/aitd`.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR_DIR="$ROOT_DIR/vendor/ait"
VENDOR_MANIFEST="$VENDOR_DIR/Cargo.toml"

if [ ! -f "$VENDOR_MANIFEST" ]; then
  echo "error: vendor/ait submodule not initialized. Run: git submodule update --init vendor/ait" >&2
  exit 1
fi

PROFILE="debug"
PROFILE_ARGS=()
if [ "${1:-}" = "--release" ]; then
  PROFILE="release"
  PROFILE_ARGS=(--release)
  shift
fi

TARGET_DIR="$ROOT_DIR/target/aitd"
OUT_DIR="$ROOT_DIR/resources/bin"

# Build inside `vendor/ait` so rustup honors `vendor/ait/rust-toolchain.toml` and any Cargo config,
# while redirecting `--target-dir` outside the submodule so `vendor/ait` remains 100% clean.
(
  cd "$VENDOR_DIR"
  cargo build \
    --locked \
    --target-dir "$TARGET_DIR" \
    -p daemon \
    --bin aitd \
    ${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"} \
    "$@"
)

EXE_SUFFIX=""
case "$(uname -s)" in
  CYGWIN*|MINGW*|MSYS*) EXE_SUFFIX=".exe" ;;
esac

BUILT_BIN="$TARGET_DIR/$PROFILE/aitd$EXE_SUFFIX"
if [ ! -f "$BUILT_BIN" ]; then
  echo "error: expected built binary not found at $BUILT_BIN" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
install -m 755 "$BUILT_BIN" "$OUT_DIR/aitd$EXE_SUFFIX"
"$OUT_DIR/aitd$EXE_SUFFIX" --version
