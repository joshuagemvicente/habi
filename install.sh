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

OLD_VERSION="" BUN_BIN="" STAGE_DIR=""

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

# --- The screen: a strip of cloth that is woven as the steps finish (habi means "weave"). ---
# Bash 3.2 (macOS) takes a symbol right after $NAME as part of the name: write ${NAME} there.

FANCY=0 WIDTH=32 WOVEN=0
AMBER="" DIM="" RED="" BOLD="" RESET=""
TMP_DIR="" LOG=/dev/null
TILDE='~' # a plain ~ in ${NAME/#$HOME/~} becomes the home folder again in newer versions of bash

ui_start() { # the version it replaces (empty on a first install), the new version
  case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in *UTF-8* | *utf-8* | *UTF8* | *utf8*) FANCY=1 ;; esac
  [[ -t 1 && -z "${NO_COLOR:-}" && "${TERM:-dumb}" != dumb ]] || FANCY=0
  if [[ "$FANCY" == 0 ]]; then
    say "habi ${1:+$1 -> }$2"
    return
  fi
  exec 3>&1
  AMBER=$'\033[33m' DIM=$'\033[2m' RED=$'\033[31m' BOLD=$'\033[1m' RESET=$'\033[0m'
  case "${COLORTERM:-}" in
    truecolor | 24bit) AMBER=$'\033[38;2;255;180;84m' RED=$'\033[38;2;224;108;90m' ;;
  esac
  local cols # asked from the terminal itself: under "curl | bash" stdin is the script
  cols="$({ stty size </dev/tty; } 2>/dev/null)" || cols=""
  cols="${cols##* }"
  if (( ${cols:-0} >= 10 && cols < WIDTH + 4 )); then WIDTH=$(((cols - 4) / 2 * 2)); fi
  printf '\n  %shabi%s  %s%s\n\n\n\n\n' "$BOLD" "$RESET" "${1:+${DIM}$1 → ${RESET}}" "$2"
  printf '\033[?25l\033[?7l' # no cursor, and long lines are cut: a wrapped one would move the strip
}

# To 3, the terminal: Ctrl+C comes while a step runs, and stdout is the log then.
ui_restore() { if [[ "$FANCY" == 1 ]]; then printf '\033[?7h\033[?25h' >&3; fi; }

draw() { # colour of the cloth, the line below it, where the light is on the loose threads (-1: none)
  local i top="" bottom="" loose=""
  for ((i = 0; i < WOVEN; i++)); do
    if ((i % 2)); then top+="▞" bottom+="▚"; else top+="▚" bottom+="▞"; fi
  done
  for ((i = WOVEN; i < WIDTH; i++)); do
    if ((i == $3)); then loose+="${RESET}${AMBER}─${RESET}${DIM}"; else loose+="─"; fi
  done
  printf '\033[3A\r  %s\033[K\n  %s\033[K\n  %s\033[K\n' \
    "${1}${top}${RESET}${DIM}${loose}${RESET}" "${1}${bottom}${RESET}${DIM}${loose}${RESET}" "$2"
}

run_light() { # text; until the step removes the file, or the installer is gone
  local light=$WOVEN
  while [[ -e "$TMP_DIR/working" ]] && kill -0 $$ 2>/dev/null; do
    draw "$AMBER" "${DIM}$1${RESET}" "$light"
    light=$((light + 1))
    if ((light >= WIDTH + 6)); then light=$WOVEN; fi
    sleep 0.04
  done
}

# Runs one step with its output in the log. The cloth grows only after the step is done.
# The command runs inside "||", where "set -e" does not work: join its parts with &&.
step() { # text, how much is woven after it (percent), what to say when it fails, command...
  local text="$1" goal=$((WIDTH * $2 / 100)) failure="$3" code=0
  shift 3
  if [[ "$FANCY" == 0 ]]; then
    say "$text"
    "$@" >>"$LOG" 2>&1 || ui_failed "$failure"
    return 0
  fi
  : >"$TMP_DIR/working"
  run_light "$text" &
  "$@" >>"$LOG" 2>&1 || code=$?
  rm -f "$TMP_DIR/working"
  wait
  if ((code)); then ui_failed "$failure"; fi
  while ((WOVEN < goal)); do
    WOVEN=$((WOVEN + 1))
    draw "$AMBER" "${DIM}$text${RESET}" -1
    sleep 0.02
  done
}

ui_failed() { # what went wrong
  local message="$1"
  if [[ -n "$OLD_VERSION" ]]; then message+=" You still have $OLD_VERSION."; fi
  if [[ "$FANCY" == 0 ]]; then
    cat "$LOG" >&2
    err "$message"
  fi
  draw "$RED" "${RED}${message}${RESET}" -1
  say ""
  say "  ${DIM}Details   ${LOG/#$HOME/$TILDE}${RESET}"
  say ""
  exit 1
}

ui_done() { # text
  if [[ "$FANCY" == 0 ]]; then say "$1"; else
    ui_restore
    draw "$AMBER" "$1" -1
  fi
  say ""
}

finish() {
  rm -rf "${TMP_DIR:-}" # also stops the light
  wait
  ui_restore
}

# --- The steps ---

install_bun() { curl -fsSL https://bun.sh/install | bash && find_bun; }

copy_source() {
  cp -R "$HABI_SOURCE_DIR/src" "$HABI_SOURCE_DIR/skills" "$HABI_SOURCE_DIR/package.json" "$STAGE_DIR/" || return 1
  local file
  for file in bun.lock tsconfig.json; do
    if [[ -f "$HABI_SOURCE_DIR/$file" ]]; then cp "$HABI_SOURCE_DIR/$file" "$STAGE_DIR/" || return 1; fi
  done
}

download() {
  curl -fsSL "https://github.com/${HABI_REPO}/archive/${HABI_REF}.tar.gz" -o "$TMP_DIR/habi.tar.gz" \
    && tar -xzf "$TMP_DIR/habi.tar.gz" -C "$STAGE_DIR" --strip-components=1
}

dependencies() {
  if [[ -n "$HABI_SOURCE_DIR" && -d "$HABI_SOURCE_DIR/node_modules" ]]; then
    ln -s "$HABI_SOURCE_DIR/node_modules" "$STAGE_DIR/node_modules"
  else
    (cd "$STAGE_DIR" && { "$BUN_BIN" install --production --frozen-lockfile || "$BUN_BIN" install --production; })
  fi
}

# The habi that is there stays until the new one has started and is next to it, so a failure leaves it as it was.
put_in_place() {
  local new="$HABI_INSTALL_DIR.new" shim="$HABI_BIN_DIR/habi"
  chmod +x "$STAGE_DIR/src/index.tsx" \
    && "$BUN_BIN" "$STAGE_DIR/src/index.tsx" --version \
    && mkdir -p "$(dirname "$HABI_INSTALL_DIR")" "$HABI_BIN_DIR" \
    && rm -rf "$new" \
    && mv "$STAGE_DIR" "$new" \
    && cat >"$shim" <<EOF && chmod +x "$shim" && rm -rf "$HABI_INSTALL_DIR" && mv "$new" "$HABI_INSTALL_DIR"
#!/usr/bin/env bash
set -euo pipefail
BUN_BIN="\${HABI_BUN_BIN:-$BUN_BIN}"
if [[ ! -x "\$BUN_BIN" ]]; then
  BUN_BIN="\$(command -v bun || echo "\$HOME/.bun/bin/bun")"
fi
export HABI_BIN_DIR="$HABI_BIN_DIR" # tells "habi update" where this command lives
exec "\$BUN_BIN" "$HABI_INSTALL_DIR/src/index.tsx" "\$@"
EOF
}

# Two lines for a first install: the agents that are on this computer, and the others.
show_agents() {
  local found missing
  { read -r found; read -r missing; } < <(cd "$HABI_INSTALL_DIR" && "$BUN_BIN" -e '
    import { providerRegistry } from "./src/agents/catalog";
    import { findInstalledBinary } from "./src/agents/install";
    const has = (p) => findInstalledBinary(p.binary, p.install?.pathHints, { mutatePath: false }).installed;
    const names = (yes) => providerRegistry.filter((p) => has(p) === yes).map((p) => p.label).join(", ");
    console.log(names(true) + "\n" + names(false));
  ' 2>/dev/null) || return 0 # only information: habi is installed
  if [[ -n "$found" ]]; then say "  Agents found    $found"; else say "  No agents found. Habi can install one for you."; fi
  if [[ -n "$missing" ]]; then say "  ${DIM}Not installed   $missing${RESET}"; fi
  say ""
}

version_in() { sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$1/package.json" 2>/dev/null | head -n 1; }

main() {
  detect_platform
  OLD_VERSION="$(version_in "$HABI_INSTALL_DIR" || true)"
  local new_bun=0 new_version
  if ! BUN_BIN="$(find_bun)"; then
    new_bun=1
    [[ "$HABI_NO_INSTALL_BUN" != "1" ]] || err "Bun is required (>= 1.3.14). Install it from https://bun.sh and re-run."
    command -v curl >/dev/null 2>&1 || err "curl is required to install Bun."
  fi
  if [[ -n "$HABI_SOURCE_DIR" ]]; then
    [[ -d "$HABI_SOURCE_DIR" ]] || err "HABI_SOURCE_DIR does not exist: $HABI_SOURCE_DIR"
    new_version="$(version_in "$HABI_SOURCE_DIR")"
  else
    command -v curl >/dev/null 2>&1 || err "curl is required."
    command -v tar >/dev/null 2>&1 || err "tar is required."
    [[ -n "$HABI_REF" ]] || HABI_REF="$(latest_ref)"
    new_version="$HABI_REF"
    if [[ "$HABI_REF" == v[0-9]* ]]; then new_version="${HABI_REF#v}"; fi
  fi

  TMP_DIR="$(mktemp -d)"
  trap finish EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  STAGE_DIR="$TMP_DIR/app"
  mkdir -p "$STAGE_DIR" "$HABI_HOME_DIR"
  LOG="$HABI_HOME_DIR/update.log" # kept only when a step fails
  : >"$LOG"

  local replaced="$OLD_VERSION"
  if [[ "$replaced" == "$new_version" ]]; then replaced=""; fi # the same version again
  ui_start "$replaced" "$new_version"
  if ((new_bun)); then
    step "Installing Bun, which runs Habi…" 15 "Could not install Bun (https://bun.sh)." install_bun
    BUN_BIN="$(find_bun)"
  fi
  if [[ -n "$HABI_SOURCE_DIR" ]]; then
    step "Copying…" 40 "Could not copy $HABI_SOURCE_DIR." copy_source
  else
    step "Downloading…" 40 "Could not download Habi." download
  fi
  step "Installing…" 85 "Could not install the packages that Habi uses." dependencies
  step "Checking…" 100 "Could not start or save the new Habi." put_in_place
  rm -f "$LOG"

  if [[ -n "$OLD_VERSION" ]]; then
    ui_done "Updated. Close and reopen any Habi window."
    say "  ${DIM}What's new   habicli.cc/docs/release-notes${RESET}"
    say ""
  else
    ui_done "Installed."
    show_agents
  fi
  if ((new_bun)); then
    say "  ${DIM}Also installed Bun, in ${BUN_BIN/#$HOME/$TILDE}${RESET}"
    say ""
  fi
  case ":${PATH:-}:" in
    *":$HABI_BIN_DIR:"*) ;;
    *)
      say "  To run habi from any folder, add this line to your shell profile:"
      say "  export PATH=\"$HABI_BIN_DIR:\$PATH\""
      say ""
      ;;
  esac
  if [[ -z "$OLD_VERSION" ]]; then
    say "  Open a project folder and run  ${BOLD}${AMBER}habi${RESET}"
    say ""
  fi
}

main "$@"
