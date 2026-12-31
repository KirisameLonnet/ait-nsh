#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR_MANIFEST="$ROOT_DIR/vendor/ait/Cargo.toml"

if [ ! -f "$VENDOR_MANIFEST" ]; then
  echo "error: vendor/ait submodule not initialized. Run: git submodule update --init vendor/ait" >&2
  exit 1
fi

PROFILE_ARGS=()
if [ "${1:-}" = "--release" ]; then
  PROFILE_ARGS=(--release)
  shift
fi

exec cargo build --manifest-path "$VENDOR_MANIFEST" -p daemon --bin aitd "${PROFILE_ARGS[@]}" "$@"
