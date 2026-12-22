# habi Phase 3 (Part G) spec: global `habi` CLI executable

Written 2026-12-22. Plan only: no step is built yet. Extends Phase 3 (`SPEC-phase3`, Parts A–F) with Part G.

## Goals

1. Run `habi` from **any folder** in the terminal without `cd`ing into the repo or typing `bun src/index.tsx`.
2. Support standard CLI flags and positional folder launching (`habi [path]`, `habi --version`, `habi --help`, `habi doctor`, `habi service status|stop|restart`).
3. Ensure the detached background service (`habi --service`) spawns reliably regardless of whether `habi` was launched via `bun src/index.tsx`, a `bun link` symlink, or a future compiled binary.

Rules for each step: a failing test first, then the code, then typecheck + tests. One commit per logical step (local commit only).

## 1. Decisions

| Topic | Decision | Rationale |
|---|---|---|
| Distribution (Phase 3) | `package.json` `"bin"` + `#!/usr/bin/env bun` + `bun link` | Works out of the box with OpenTUI's native FFI/Tree-sitter worker and spawned ACP adapters (`claude-agent-acp`, `codex-acp`) from any working directory; also prepares `bun install -g habi`. |
| Standalone binary | Deferred past Phase 3 (`bun build --compile`) | Bundling OpenTUI native libs + separate JS ACP adapter child scripts requires an asset-extraction strategy; better handled in a dedicated packaging/release phase. |
| Positional `[path]` | `habi [path]` opens the TUI targeting that folder (default: `process.cwd()`) | Matches `code .` / `opencode .` ergonomics; invalid/non-directory paths exit with code 1 and a clear message. |
| Subcommand routing | Pure `parseCliArgs(argv, cwd)` in `src/core/cli.ts` | Keeps argument parsing 100% unit-testable offline without touching terminals, sockets, or `~/.habi`. |

## 2. CLI Surface

```
habi [path] [--service-name <name>]       Start habi in the current or given folder
habi doctor                               Print terminal, agent, and service diagnostics
habi service status|stop|restart          Inspect or control the background service
habi --service [--service-name <name>]    Run the detached background service daemon
habi --version, -v                        Print habi version and protocol version
habi --help, -h                           Print usage summary
```

## 3. Steps

| # | Step | Files | Done when | Status |
|---|---|---|---|---|
| **G** | **Global `habi` CLI executable** | | | |
| 31 | **Entrypoint & package metadata**: add `#!/usr/bin/env bun` and executable bit (`chmod +x`) to `src/index.tsx`; add `"version"` and `"bin": { "habi": "./src/index.tsx" }` to `package.json` | `src/index.tsx`, `package.json` | `bun link` registers `habi` in `~/.bun/bin/habi` without error | |
| 32 | **Pure CLI arg parser**: extract `parseCliArgs` + `formatHelp` + `formatVersion` into `src/core/cli.ts` and wire into `src/index.tsx` (supporting `[path]`, `--help`/`-h`, `--version`/`-v`, `--service-name`, `doctor`, `service`, `--service`, unknown-flag errors) | `src/core/cli.ts`, `src/index.tsx`, `test/core/cli.test.ts` | Unit tests cover every subcommand, flag, relative/invalid folder path, and error exit code | |
| 33 | **Symlink- & CWD-safe daemon spawning**: resolve the real script path (`realpathSync` / `import.meta.path`) in `spawnDetachedService`, handle compiled `/$bunfs/` mode, and ensure the target `[path]` is passed as the project folder when opening from another directory | `src/core/service-cli.ts`, `src/index.tsx`, `test/core/service-socket.test.ts` | Test spawning the daemon from a symlink in `/tmp` outside the repo succeeds and answers `service status` | |
| 34 | **Global link verification & README update**: run `bun link`, verify `habi --version`, `habi --help`, `habi doctor`, and `habi service status` from `/tmp`, and update Quick Start in `README.md` | `README.md` | All CLI commands work from any directory; `README.md` documents `bun install && bun link` → `habi` | |

## 4. Packaging & Distribution Research (Stage 2 — Public Releases)

How OpenCode (same Bun + `@opentui/core` stack), Codex CLI, Claude Code, esbuild, and Biome distribute terminal executables:

### Patterns & Names

| Pattern Name | Used By | Install UX |
|---|---|---|
| **Source-linked `bin` (`bun link`)** *(Phase 3 Part G, now)* | Local dev / alpha from source | `bun link` → `~/.bun/bin/habi` symlink to `src/index.tsx` |
| **Single-File Executable (SEA / Standalone Binary)** via `bun build --compile` | OpenCode, Claude Code, Antigravity | `curl -fsSL https://.../install.sh \| bash` (no Bun/Node required) |
| **Platform-Specific `optionalDependencies` npm Wrapper Pattern** *(the "esbuild pattern")* | OpenCode (`@opencode/cli`), Codex (`@openai/codex`), `@opentui/core`, esbuild, Biome | `npm i -g habi` / `bun i -g habi` (downloads only the host OS/CPU binary) |
| **Homebrew Tap (Formula / Cask)** | OpenCode (`anomalyco/tap/opencode-v2`), Codex, Claude Code | `brew install <org>/tap/habi` (downloads GitHub Release tarball + verifies SHA-256) |

### End-to-End Release Pipeline (Stage 2)

1. **Cross-compile Single-File Executables (`scripts/build.ts`):** Run `bun build ./src/index.tsx --compile --target=bun-<os>-<arch>` across `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, and `windows-x64`. `@opentui/core` ships matching platform native packages (`@opentui/core-darwin-arm64`, etc.) whose Zig FFI libraries bundle per target.
2. **Bundled ACP adapters (`habi`-specific):** `src/agents/providers/claude/acp.ts` and `codex/acp.ts` currently spawn `@agentclientprotocol/claude-agent-acp/dist/index.js` and `codex-acp/dist/index.js` as child processes. For standalone compiled binaries, either:
   - Expose internal subprocess flags (`habi --acp-claude`, `habi --acp-codex`) inside the compiled binary, or
   - Ship/extract the bundled adapter scripts alongside the binary (e.g. `~/.habi/adapters/<version>/`).
3. **Publish Platform-Specific npm Packages:** One package per target (`habi-darwin-arm64`, `habi-darwin-x64`, `habi-linux-x64`, `habi-linux-arm64`, `habi-win32-x64`) with `"os"` and `"cpu"` fields in `package.json` containing only `bin/habi`.
4. **Publish the Lightweight Wrapper Package (`habi`):** Lists all platform packages under `optionalDependencies` with a plain-JS `bin/habi.js` proxy (~25 lines, runs under Node or Bun) that resolves `habi-${platform}-${arch}/bin/habi` and spawns it with `stdio: "inherit"`.
5. **GitHub Releases + Homebrew Tap + Shell Installer:** Upload tarballs + `SHA256SUMS` to GitHub Releases; generate/update the `homebrew-tap` formula and serve an `install.sh` script that detects `uname -s`/`uname -m`, verifies SHA-256, and installs into `~/.local/bin/habi`.

## 5. Risks & Notes

- **Symlink resolution:** On macOS/Linux, `bun link` creates a symlink at `~/.bun/bin/habi`. `spawnDetachedService` must resolve the target via `realpathSync(process.argv[1])` (or `import.meta.path`) so detached spawns never depend on the caller's `cwd`.
- **ACP adapters from arbitrary `cwd`:** `claude/acp.ts` and `codex/acp.ts` resolve adapters with `createRequire(import.meta.url)` (not `process.cwd()`), so running `habi` from any directory already resolves bundled adapters cleanly.
- **`~/.bun/bin` on `PATH`:** After `bun link`, if `which habi` does not resolve, instruct the user to add `export PATH="$HOME/.bun/bin:$PATH"` to their shell profile.
- **No external runtime regression:** All existing tests (`bun test` and `bun check`) must continue passing with zero changes to test harnesses.
