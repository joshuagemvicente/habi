# habi Phase 3 (Part G) Specification: Global `habi` CLI Command

Written: 2026-12-22. Status: Stage 1 complete (Steps 31 to 34). This document adds Part G to Phase 3 (`SPEC-phase3`, Parts A to F).

## 1. Goals

1. Run `habi` from any directory in the terminal. Do not change to the repository directory first, and do not type `bun src/index.tsx`.
2. Support standard CLI flags and an optional directory path: `habi [path]`, `habi --version`, `habi --help`, `habi doctor`, and `habi service status|stop|restart`.
3. Start the background service (`habi --service`) correctly from any directory. Support all launch modes: `bun src/index.tsx`, a `bun link` symlink, and a compiled binary.

Rule for each step: write a failing test first, write the code, then run `bun check` and `bun test`. Make one local git commit for each step.

## 2. Decisions

| Topic                                    | Decision                                                                                                              | Reason                                                                                                                                                                                            |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Official domain                          | `https://habicli.cc`                                                                                                  | Hosts the landing page, docs, and the `https://habicli.cc/install.sh` installer script.                                                                                                           |
| Stage 1 distribution (Phase 3)           | Add `"bin"` to `package.json`, add `#!/usr/bin/env bun` to `src/index.tsx`, and install globally with `bun add -g .`. | This setup works immediately with the native `@opentui/core` library and the ACP adapter scripts (`claude-agent-acp` and `codex-acp`) from any directory. It also prepares `bun install -g habi`. |
| Stage 2 distribution (standalone binary) | Defer `bun build --compile` to the release phase.                                                                     | `@opentui/core` uses native dynamic libraries, and ACP providers run separate adapter scripts. A standalone binary needs an asset bundle strategy first.                                          |
| Optional `[path]` argument               | `habi [path]` opens the TUI in that directory. If you omit `[path]`, `habi` uses `process.cwd()`.                     | This matches `code .` and `opencode .`. If the path does not exist or is not a directory, `habi` prints an error and exits with code 1.                                                           |
| Argument parser                          | Put a pure `parseCliArgs(argv, cwd)` function in `src/core/cli.ts`.                                                   | Unit tests can check every command and flag offline without a terminal, socket, or `~/.habi` file.                                                                                                |

## 3. CLI Commands

```text
habi [path] [--service-name <name>]       Start habi in the current or given directory
habi doctor                               Print terminal, agent, and service checks
habi service status|stop|restart          Show, stop, or restart the background service
habi --service [--service-name <name>]    Run the detached background service
habi --version, -v                        Print the habi version and protocol version
habi --help, -h                           Print command usage
```

## 4. Implementation Steps (Stage 1)

| Step   | Task                                                                                                                                                                                                                                                                                                                                                       | Files                                                                          | Verification                                                                                                  | Status |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------ |
| **31** | **Entrypoint and package metadata:** Add `#!/usr/bin/env bun` to line 1 of `src/index.tsx` and set the executable mode (`chmod +x`). Add `"version"` and `"bin": { "habi": "./src/index.tsx" }` to `package.json`.                                                                                                                                         | `src/index.tsx`, `package.json`                                                | `bun add -g .` creates `~/.bun/bin/habi` with no errors.                                                      | Done   |
| **32** | **Pure CLI parser:** Add `parseCliArgs`, `formatHelp`, and `formatVersion` in `src/core/cli.ts`. Connect them in `src/index.tsx` for `[path]`, `--help`/`-h`, `--version`/`-v`, `--service-name`, `doctor`, `service`, `--service`, and unknown flags.                                                                                                     | `src/core/cli.ts`, `src/index.tsx`, `test/core/cli.test.ts`                    | Unit tests pass for all commands, flags, relative paths, invalid paths, and unknown flags.                    | Done   |
| **33** | **Symlink-safe service launch:** Resolve the real entrypoint path with `realpathSync` (or `import.meta.path`) in `spawnDetachedService`. Detect compiled `/$bunfs/` paths so compiled binaries invoke `process.execPath` directly. Pass `[path]` as the initial project directory.                                                                         | `src/core/service-cli.ts`, `src/index.tsx`, `test/core/service-socket.test.ts` | A test launches the service through a symlink in `/tmp` outside the repository and verifies `service status`. | Done   |
| **34** | **Global install and README update:** Run `bun add -g .`. Test `habi --version`, `habi --help`, `habi doctor`, and `habi service status` from `/tmp`. Update the Quick Start section in `README.md`.                                                                                                                                                       | `README.md`                                                                    | Every command succeeds from `/tmp`. `README.md` shows `bun install && bun add -g .`, then `habi`.             | Done   |
| **35** | **Shell installer and uninstaller:** Add `install.sh` and `uninstall.sh` at the repository root for `https://habicli.cc/install.sh` and `https://habicli.cc/uninstall.sh`. Verify Bun, extract the release archive into `~/.habi/app`, create an executable shim in `~/.local/bin/habi`, and preserve `~/.habi` data on uninstall unless `--purge` is set. | `install.sh`, `uninstall.sh`, `test/core/install-script.test.ts`, `README.md`  | Bash syntax checks pass, and offline install/uninstall tests pass from `/tmp`.                                | Done   |

## 5. Packaging Patterns for Public Releases (Stage 2)

Other terminal tools on the same stack (OpenCode with Bun and `@opentui/core`, Codex CLI, Claude Code, esbuild, and Biome) use four standard packaging patterns:

| Pattern Name                                                             | Example Projects                                                                     | User Install Command                               |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------- |
| Source-linked `bin` (`bun add -g .`)                                     | Local alpha from source (Stage 1)                                                    | `bun add -g .` (creates `~/.bun/bin/habi`)         |
| Single-File Executable (SEA) via `bun build --compile`                   | OpenCode, Claude Code, Antigravity                                                   | `curl -fsSL https://habicli.cc/install.sh \| bash` |
| Platform-Specific `optionalDependencies` npm Wrapper ("esbuild pattern") | OpenCode (`@opencode/cli`), Codex (`@openai/codex`), `@opentui/core`, esbuild, Biome | `npm i -g habi` or `bun i -g habi`                 |
| Homebrew Tap (Formula or Cask)                                           | OpenCode (`anomalyco/tap/opencode-v2`), Codex, Claude Code                           | `brew install <org>/tap/habi`                      |

### Stage 2 Release Procedure

1. **Compile binaries for each target:** Run `bun build ./src/index.tsx --compile --target=bun-<os>-<arch>` in CI for `darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, and `windows-x64`. Include the matching native `@opentui/core-<os>-<arch>` package for each target.
2. **Package the bundled ACP adapters:** `src/agents/providers/claude/acp.ts` and `src/agents/providers/codex/acp.ts` run separate adapter scripts from `node_modules`. Choose one of two options for compiled binaries:
   - Add internal flags (`habi --acp-claude` and `habi --acp-codex`) inside the compiled binary.
   - Extract the bundled adapter files to `~/.habi/adapters/<version>/` at start time.
3. **Publish platform npm packages:** Create one npm package per target (`habi-darwin-arm64`, `habi-darwin-x64`, `habi-linux-x64`, `habi-linux-arm64`, and `habi-win32-x64`). Set `"os"` and `"cpu"` in each `package.json`, and include only `bin/habi`.
4. **Publish the wrapper npm package (`habi`):** List all platform packages in `optionalDependencies`. Add a small plain-JavaScript proxy at `bin/habi.js` that runs under Node or Bun. The proxy checks `process.platform` and `process.arch`, finds `habi-<os>-<arch>/bin/habi`, and runs it with `stdio: "inherit"`.
5. **Publish GitHub Releases, Homebrew Tap, and `install.sh`:** Upload compressed archives and `SHA256SUMS` to GitHub Releases. Update the Homebrew formula with the release URLs and SHA-256 hashes. Serve `install.sh` at `https://habicli.cc/install.sh` (`curl -fsSL https://habicli.cc/install.sh | bash`) so it detects the OS and CPU, verifies the SHA-256 hash, and installs the binary to `~/.local/bin/habi`.

## 6. Checks and Constraints

- **Symlink path:** `bun add -g .` creates a symlink at `~/.bun/bin/habi`. `spawnDetachedService` must resolve the target with `realpathSync(process.argv[1])` so child launches do not depend on `process.cwd()`.
- **ACP adapters from any directory:** `claude/acp.ts` and `codex/acp.ts` use `createRequire(import.meta.url)`. They already locate bundled adapters when `habi` runs from another directory.
- **Shell `PATH`:** After `bun add -g .`, run `which habi`. If the shell does not find `habi`, tell the user to add `export PATH="$HOME/.bun/bin:$PATH"` to their shell profile.
- **Regression safety:** Keep `bun check` and `bun test` green with no changes to existing test behavior.
