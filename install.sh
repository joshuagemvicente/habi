#!/usr/bin/env bash
# habi installer — https://habicli.cc
# Usage: curl -fsSL https://habicli.cc/install.sh | bash
set -euo pipefail

HABI_REPO="${HABI_REPO:-joshuagemvicente/habi}"
HABI_REF="${HABI_REF:-}" # a tag, branch or commit; empty = the latest release
HABI_HOME_DIR="${HABI_HOME:-$HOME/.habi}"
HABI_INSTALL_DIR="${HABI_INSTALL_DIR:-$HABI_HOME_DIR/app}"
HABI_BIN_DIR="${HABI_BIN_DIR:-$HOME/.local/bin}"
HABI_SOURCE_DIR="${HABI_SOURCE_DIR:-}"
HABI_NO_INSTALL_BUN="${HABI_NO_INSTALL_BUN:-0}"

say() { printf '%s\n' "$*"; }
err() { printf 'Error: %s\n' "$*" >&2; exit 1; }

detect_platform() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"
  case "$os" in
    Darwin|Linux) ;;
    *) err "Unsupported operating system: $os (macOS and Linux are supported)." ;;
  esac
  case "$arch" in
    arm64|aarch64|x86_64|amd64) ;;
    *) err "Unsupported CPU architecture: $arch." ;;
  esac
}

find_bun() {
  if command -v bun >/dev/null 2>&1; then
    command -v bun
    return 0
  fi
  if [[ -x "$HOME/.bun/bin/bun" ]]; then
    printf '%s\n' "$HOME/.bun/bin/bun"
    return 0
  fi
  return 1
}

ensure_bun() {
  local bun_bin
  if bun_bin="$(find_bun)"; then
    printf '%s\n' "$bun_bin"
    return 0
  fi

  if [[ "$HABI_NO_INSTALL_BUN" == "1" ]]; then
    err "Bun is required (>= 1.3.14). Install it from https://bun.sh and re-run."
  fi

  command -v curl >/dev/null 2>&1 || err "curl is required to install Bun."
  say "Bun not found. Installing Bun (https://bun.sh)..."
  curl -fsSL https://bun.sh/install | bash >&2

  if bun_bin="$(find_bun)"; then
    printf '%s\n' "$bun_bin"
    return 0
  fi
  err "Bun installed, but the bun binary was not found. Add \$HOME/.bun/bin to PATH and re-run."
}

# The tag of the latest release, or main while there is none.
latest_ref() {
  local url
  url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/${HABI_REPO}/releases/latest")" \
    || err "Could not reach GitHub to find the latest release."
  case "$url" in
    */releases/tag/*) printf '%s\n' "${url##*/}" ;;
    *) printf 'main\n' ;;
  esac
}

main() {
  detect_platform
  local bun_bin
  bun_bin="$(ensure_bun)"
  say "Using Bun: $("$bun_bin" --version) ($bun_bin)"

  local tmp_dir stage_dir
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "${tmp_dir:-}"' EXIT
  stage_dir="$tmp_dir/app"
  mkdir -p "$stage_dir"

  if [[ -n "$HABI_SOURCE_DIR" ]]; then
    [[ -d "$HABI_SOURCE_DIR" ]] || err "HABI_SOURCE_DIR does not exist: $HABI_SOURCE_DIR"
    say "Installing habi from local source: $HABI_SOURCE_DIR"
    cp -R "$HABI_SOURCE_DIR/src" "$stage_dir/src"
    cp "$HABI_SOURCE_DIR/package.json" "$stage_dir/package.json"
    [[ -f "$HABI_SOURCE_DIR/bun.lock" ]] && cp "$HABI_SOURCE_DIR/bun.lock" "$stage_dir/bun.lock"
    [[ -f "$HABI_SOURCE_DIR/tsconfig.json" ]] && cp "$HABI_SOURCE_DIR/tsconfig.json" "$stage_dir/tsconfig.json"
    if [[ -d "$HABI_SOURCE_DIR/node_modules" ]]; then
      ln -s "$HABI_SOURCE_DIR/node_modules" "$stage_dir/node_modules"
    else
      (cd "$stage_dir" && "$bun_bin" install --production)
    fi
  else
    command -v curl >/dev/null 2>&1 || err "curl is required."
    command -v tar >/dev/null 2>&1 || err "tar is required."
    [[ -n "$HABI_REF" ]] || HABI_REF="$(latest_ref)"
    local archive_url="https://github.com/${HABI_REPO}/archive/${HABI_REF}.tar.gz"
    say "Downloading habi (${HABI_REPO}@${HABI_REF})..."
    curl -fsSL "$archive_url" -o "$tmp_dir/habi.tar.gz"
    tar -xzf "$tmp_dir/habi.tar.gz" -C "$stage_dir" --strip-components=1
    say "Installing dependencies..."
    (cd "$stage_dir" && "$bun_bin" install --production --frozen-lockfile || "$bun_bin" install --production)
  fi

  # Tells "habi update" to follow main, and from which commit. GitHub puts the commit's id in the archive's header.
  if [[ "$HABI_REF" =~ ^(main|[0-9a-f]{40})$ && -f "$tmp_dir/habi.tar.gz" ]]; then
    { gzip -dc "$tmp_dir/habi.tar.gz" 2>/dev/null || true; } | head -c 1024 \
      | LC_ALL=C grep -aoE 'comment=[0-9a-f]{40}' | cut -d= -f2 > "$stage_dir/.commit" || rm -f "$stage_dir/.commit"
  fi

  chmod +x "$stage_dir/src/index.tsx"

  mkdir -p "$(dirname "$HABI_INSTALL_DIR")" "$HABI_BIN_DIR"
  rm -rf "$HABI_INSTALL_DIR"
  mv "$stage_dir" "$HABI_INSTALL_DIR"

  local shim="$HABI_BIN_DIR/habi"
  cat > "$shim" <<EOF
#!/usr/bin/env bash
set -euo pipefail
BUN_BIN="\${HABI_BUN_BIN:-$bun_bin}"
if [[ ! -x "\$BUN_BIN" ]]; then
  BUN_BIN="\$(command -v bun || echo "\$HOME/.bun/bin/bun")"
fi
export HABI_BIN_DIR="$HABI_BIN_DIR" # tells "habi update" where this command lives
exec "\$BUN_BIN" "$HABI_INSTALL_DIR/src/index.tsx" "\$@"
EOF
  chmod +x "$shim"

  local ver
  ver="$("$shim" --version)"
  say ""
  say "Installed $ver"
  say "  Binary:  $shim"
  say "  App dir: $HABI_INSTALL_DIR"

  case ":${PATH:-}:" in
    *":$HABI_BIN_DIR:"*)
      say ""
      say "Run 'habi' in any project folder, or 'habi doctor' to check your setup."
      ;;
    *)
      say ""
      say "Add $HABI_BIN_DIR to your PATH to run 'habi' from anywhere:"
      say "  export PATH=\"$HABI_BIN_DIR:\$PATH\""
      ;;
  esac
}

main "$@"
