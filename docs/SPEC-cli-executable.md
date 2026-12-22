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

## 4. Risks & Notes

- **Symlink resolution:** On macOS/Linux, `bun link` creates a symlink at `~/.bun/bin/habi`. `spawnDetachedService` must resolve the target via `realpathSync(process.argv[1])` (or `import.meta.path`) so detached spawns never depend on the caller's `cwd`.
- **ACP adapters from arbitrary `cwd`:** `claude/acp.ts` and `codex/acp.ts` resolve adapters with `createRequire(import.meta.url)` (not `process.cwd()`), so running `habi` from any directory already resolves bundled adapters cleanly.
- **`~/.bun/bin` on `PATH`:** After `bun link`, if `which habi` does not resolve, instruct the user to add `export PATH="$HOME/.bun/bin:$PATH"` to their shell profile.
- **No external runtime regression:** All existing tests (`bun test` and `bun check`) must continue passing with zero changes to test harnesses.
