#!/usr/bin/env bash
# habi uninstaller — https://habicli.cc
# Usage: curl -fsSL https://habicli.cc/uninstall.sh | bash
# Pass --purge to also remove saved threads, database, and settings in ~/.habi.
set -euo pipefail

HABI_HOME_DIR="${HABI_HOME:-$HOME/.habi}"
HABI_INSTALL_DIR="${HABI_INSTALL_DIR:-$HABI_HOME_DIR/app}"
HABI_BIN_DIR="${HABI_BIN_DIR:-$HOME/.local/bin}"
PURGE=0

for arg in "$@"; do
  case "$arg" in
    --purge) PURGE=1 ;;
    -h|--help)
      printf 'Usage: uninstall.sh [--purge]\n'
      printf '  --purge   Also delete saved threads, database, and settings in %s\n' "$HABI_HOME_DIR"
      exit 0
      ;;
    *)
      printf 'Unknown option: %s\n' "$arg" >&2
      exit 1
      ;;
  esac
done

SHIM="$HABI_BIN_DIR/habi"
if [[ -x "$SHIM" ]]; then
  "$SHIM" service stop >/dev/null 2>&1 || true
  rm -f "$SHIM"
  printf 'Removed %s\n' "$SHIM"
fi

if [[ -d "$HABI_INSTALL_DIR" ]]; then
  rm -rf "$HABI_INSTALL_DIR"
  printf 'Removed %s\n' "$HABI_INSTALL_DIR"
fi

if [[ "$PURGE" == "1" ]]; then
  if [[ -d "$HABI_HOME_DIR" ]]; then
    rm -rf "$HABI_HOME_DIR"
    printf 'Removed %s\n' "$HABI_HOME_DIR"
  fi
else
  printf 'Kept your data in %s (re-run with --purge to delete it).\n' "$HABI_HOME_DIR"
fi

printf 'habi uninstalled.\n'
