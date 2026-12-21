# Research: more agents for Phase 3 (Antigravity, pi, OpenCode, Gemini CLI)

Date: 2026-12-21. Research only; no code is changed. For `SPEC-phase3.md` part B, step 10.

How this was checked:

- Source code was read in shallow clones (commit in brackets). No agent CLI was run, and no `--help`.
- The ACP registry and its nightly protocol probe (the "matrix") were read. The matrix runs each
  registry agent's `initialize` and `session/new` in CI. So it is a primary record of what each agent
  advertises.
- "Verified" means read in source or official docs. "Inferred" means a conclusion from those facts.
  `WARN:` marks a claim that is not verified, or a risk.
- NOTE: omp (Oh My Pi) is out of scope by the user's decision of 2026-12-21. Its repo is used below
  only as a source: it contains a third-party client of Antigravity's ACP server.

Source keys:

| Key | Source |
|---|---|
| OC | github.com/anomalyco/opencode, branch `dev` [b36100a5], ACP code in `packages/cli/src/acp/` (v2) |
| OC1 | the same repo, tag `v1.19.6`, ACP code in `packages/opencode/src/acp/` (v1) |
| GM | github.com/google-gemini/gemini-cli [84cf74b], ACP code in `packages/cli/src/acp/` |
| PA | github.com/svkozak/pi-acp [47dacdf] |
| PI | github.com/earendil-works/pi [f9086a1], `packages/coding-agent/` |
| AGC | github.com/can1357/oh-my-pi [4428cb0], `packages/ai/src/providers/antigravity-cli/` (an agy ACP client) |
| AGY | antigravity.google/docs/cli, /docs/cli/acp, /docs/cli/reference, /docs/ide/extensions/acp, /terms |
| REG | github.com/agentclientprotocol/registry (main, 2026-12-21): `README.md`, `FORMAT.md`, `AUTHENTICATION.md`, `<id>/agent.json` |
| MX | REG `.protocol-matrix/latest.json` and `latest.md`, probe run of 2026-12-20 |
| ACPD | github.com/agentclientprotocol/agent-client-protocol `docs/get-started/agents.mdx`, `registry.mdx` |

## 1. Summary table

| Agent | ACP launch | Install check | loadSession | list / resume | Modes | Models, effort | `/` commands | Images | MCP from client | Sign-in check | Maturity |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude Code (today) | claude-agent-acp 0.118.1 | `claude --version` | yes | yes / yes | default, acceptEdits, auto, bypassPermissions, plan | config options | yes | yes | stdio, http, **acp** | `claude auth status --json` | official adapter |
| Codex (today) | codex-acp 2.16.1 | `codex --version` | yes | yes / yes | read-only … agent-full-access | config options | yes | yes | yes | app-server `account/read` | official adapter |
| Antigravity | `agy acp` | `agy --version` | yes | yes / yes | default, accept-edits, auto, plan | config options `model`, `thought_level` | yes | yes (WARN) | http (WARN) | **`agy login --status`** (exit code) | closed source; in registry |
| OpenCode v2 | `opencode acp` | `opencode --version` (WARN) | yes | yes / yes | `mode` = OpenCode agents | config options `model`, `effort` | yes | yes | stdio, http | `opencode auth list --format json` | open source; in registry |
| pi (pi-acp) | `pi-acp` (spawns `pi --mode rpc`) | `pi --version`, `pi-acp` on PATH | yes | yes / HEAD only | **thinking levels** | config options `model`, `thought_level` | yes | yes | **none passed to pi** | `auth_required` on `session/new` | community MVP; in registry |
| Gemini CLI | `gemini --acp` | `gemini --version` | yes | **no / no** | default, autoEdit, yolo, plan | legacy `models` + `unstable_setSessionModel`; no effort | yes (few) | yes | stdio, http, sse | `auth_required` on `session/new` | official; candidate |

NOTE: no new agent accepts the `acp` MCP transport. Today likha serves `delegate_task` only over that
transport (`src/agents/acp-agent.ts:8-11,115`). See section 8.1, item 1.

## 2. Antigravity CLI (`agy`)

1. Launch and install (verified).
   - Launch: `agy acp`, JSON-RPC over stdio. Extra flags come after `acp` (AGY /docs/cli/acp).
   - Flags: `--login` (sign in, then exit), `--process-per-session`, `--dangerously-skip-permissions`,
     `--ide-mcp-port` (AGY /docs/ide/extensions/acp).
   - The registry starts it as `./antigravity acp --process-per-session` from a Google Storage archive,
     version 1.5.32 (REG `antigravity-acp/agent.json`).
   - Install: `curl -fsSL https://antigravity.google/cli/install.sh | bash`, or a PowerShell script on
     Windows. No npm or brew package is documented (AGY /docs/cli). Default path: `~/.local/bin/agy`.
   - Install check: `agy` on PATH, then `agy --version` (AGY /docs/cli).
   - The CLI updates itself. The AGC client sets `AGY_CLI_DISABLE_AUTO_UPDATE=1` when it spawns agy
     (AGC `acp.ts:54-70`).
2. Protocol and capabilities.
   - Verified: protocol version 1; `loadSession`, `session/list`, `session/fork` and `session/resume`
     are advertised; the auth method type is `agent` (MX row `antigravity-acp`).
   - Verified: "The server supports loading, resuming, listing, forking, and closing sessions"
     (AGY /docs/ide/extensions/acp).
   - WARN: images, audio and embedded context in prompts, and `mcpCapabilities.http`, come only from
     changelog strings in the local binary. They are not in the docs.
3. Sign-in (verified).
   - The user signs in with `agy`, `agy login [--no-browser]` or `agy acp --login` (AGY /docs/cli/reference).
   - Status without reading credentials: `agy login --status` exits with 0 when signed in, and with 1
     when not (AGY /docs/cli/reference). This fits the `auth.ts` shape.
   - authMethods: `oauth-personal`, `gemini-api-key`, `agent-platform`, `terminal-login` (AGY docs).
   - Without credentials, `session/new` answers -32000 "Authentication required" (MX `sessionNew`).
   - Credentials are in the system keyring; over SSH, in a file under `~/.gemini/antigravity-cli/`
     (AGY /docs/cli/reference; AGC `credentials.ts:18,147-153`). likha does not read them.
4. Modes, models, effort.
   - Verified: the mode ids are `default`, `accept-edits`, `auto`, `plan` (AGY /docs/cli/reference).
     `auto` exists only with Auto mode and the OS sandbox, and not on business accounts.
   - Verified: effort is the config option `thought_level` (None to Max). It is there only for models
     with effort variants (AGY docs; AGC `host.ts:719-747`). The model is a config option too.
   - WARN: some sign-ins list only model ids with an effort suffix, such as `<model>-high`
     (AGC `host.ts:1207-1218`).
5. Updates. WARN: `/` commands "appear in the client's command menu" (AGY docs). The payload, the tool
   kinds and `plan` updates were not seen. usage_update after each model call is inferred from the
   binary changelog.
6. Approvals and questions. Verified: a permission request pauses the turn (AGY docs). WARN: the option
   ids, and whether questions use ACP elicitation or a `_meta` extension, are not verified.
7. MCP from the client. WARN: accepted, with http in single-process mode (binary changelog). Client
   servers load lazily through a `call_mcp_tool` tool, unless `_meta.antigravity.eagerMcpServers` is set.
8. `_meta`: `_meta.antigravity.systemPrompt.append`, `.eagerMcpServers` and `.autoReview`
   (AGC `host.ts:1192-1193`; binary changelog).
9. Terms (verified, AGY /terms, Additional Terms, section 6):
   - Not allowed: "using entitlements or credentials (such as OAuth tokens) provided by the Antigravity
     service directly within third-party software … outside the official Antigravity runtime".
   - Allowed: "running the unmodified Antigravity harness through its supported interfaces—such as
     wrapping it with a third-party user interface (e.g., via agent client protocol) … is permitted."
   - NOTE: this closes the WARN in `SPEC-phase3.md` section 4. likha spawns `agy acp` and never touches
     its tokens. That is the allowed case.
   - Gaps: sessions of the desktop app are not listed. `session/resume` does not replay history (AGY docs).

## 3. pi

pi has no ACP of its own. A grep of the pi repo finds ACP only in one review note
(PI `apps/p2/docs/p3-reviews/dsh-compare.md:157`). There are two paths.

### 3.1 Through pi-acp (community adapter)

1. Launch and install (verified).
   - `pi-acp` (npm `pi-acp` 0.0.36), or `npx -y pi-acp` (PA `README.md:73-103`). The registry lists it
     as `npx pi-acp@0.0.36` (REG `pi-acp/agent.json`).
   - It spawns `pi --mode rpc --no-themes` from PATH. `PI_ACP_PI_COMMAND` changes the command
     (PA `src/pi-rpc/process.ts:256-266`). It needs pi 0.99.0+ and Node 22+ (PA `README.md:50-54`).
   - pi install: `curl -fsSL https://pi.dev/install.sh | sh`, or
     `npm install -g @earendil-works/pi-coding-agent` (PI `docs/quickstart.md:9-33`). Check: `pi --version`.
   - NOTE: the old package `@mariozechner/pi-coding-agent` stopped at 0.73.1. The current package is
     `@earendil-works/pi-coding-agent` 1.10.0 (`npm view`).
2. Capabilities (verified, PA `src/acp/agent.ts:292-330`).
   - Protocol 1; `loadSession`; `sessionCapabilities` list, close, delete, fork, resume; images yes,
     audio no; embedded context only with `PI_ACP_ENABLE_EMBEDDED_CONTEXT=true`.
   - `mcpCapabilities`: http false, sse false. Top-level `_meta.steering.supported: true`.
   - WARN: the published 0.0.36 advertised only `loadSession` and `session/list` (MX row `pi-acp`).
     So resume and fork in HEAD are newer than the published package.
3. Sign-in (verified).
   - One terminal auth method, `pi_terminal_login`, with args `--terminal-login`. It opens interactive
     pi, where the user runs `/login` (PA `src/acp/auth.ts:3-58`; `src/index.ts:4-21`).
   - `session/new` throws `auth_required` when pi has no models, or when the error looks like a 401 or
     403 (PA `src/acp/agent.ts:388-415`; `src/acp/auth-required.ts:9-36`). There is no status command.
   - Credentials: `~/.pi/agent/auth.json` (PI `docs/configuration.md:9,17`). likha does not read it.
4. Modes and models (verified).
   - The ACP **modes are pi's thinking levels** (off, minimal, low, medium, high). They are not
     permission modes (PA `src/acp/agent.ts:1422-1447`).
   - Config options: `model` (category model) and `thought_level` (PA `src/acp/agent.ts:69-70,1504-1528`).
5. Updates (verified).
   - `/` commands: prompt templates, skills, extension commands, and built-ins such as /compact,
     /session and /queue (PA `README.md:152-172`).
   - No `plan` updates. Tool kinds: read, edit, execute, other (PA `src/acp/session.ts:1679-1690`).
   - Diffs with old and new text. usage_update with cost (PA `src/acp/session.ts:96-97`).
6. Approvals (verified).
   - pi "does not ask for approval before every tool call" (PI `docs/security.md:3`).
   - pi-acp asks only for extension select and confirm dialogs. It uses form elicitation when the client
     sends `elicitation.form`, as likha does (PA `src/acp/extension-ui-form.ts:31-80`).
7. MCP (verified).
   - `mcpServers` are stored but **not passed to pi** (PA `src/acp/agent.ts:350`; `README.md:232`).
   - pi has its own MCP config, `~/.pi/agent/mcp.json` (PI `docs/mcp.md:3,32`).
   - So `delegate_task` cannot reach pi through pi-acp.
8. Steering: `_session/steering` maps to pi's `steer` (PA `README.md:174-181`). pi has no subagents.
9. Maturity: the README says "MVP-style … expect minor breaking changes" (PA `README.md:9`). One pi
   process runs for each session (PA `README.md:21-22`). 827 stars, 48 open issues
   (`gh api repos/svkozak/pi-acp`).

### 3.2 Native `pi --mode rpc`

- JSONL commands and events on stdio (PI `docs/rpc.md:12-71`).
- It has `set_model`, `set_thinking_level`, `get_commands`, `steer`, `follow_up`, `abort`, `fork`,
  `get_session_stats`, and all four extension dialogs: select, confirm, input, editor
  (PI `docs/rpc-commands.md`; `docs/rpc-extension-ui.md:5-25`).
- It has no sign-in command and no status command (PI `docs/rpc-commands.md`).
- NOTE: native RPC means a second client next to the ACP client. pi-acp already wraps this RPC.

## 4. OpenCode

There are two products now (verified):

| | v1 (legacy) | v2 (current) |
|---|---|---|
| npm | `opencode-ai` 1.19.6, 2026-11-17 | `@opencode/cli` 2.6.6, 2026-12-20 |
| ACP code | OC1 `packages/opencode/src/acp/` | OC `packages/cli/src/acp/` |
| Server | in the same process (OC1 `packages/opencode/src/cli/cmd/acp.ts:20-30`) | a private child, `opencode serve --stdio --port 0` (OC `packages/cli/src/services/standalone.ts:18-26`) |
| MCP from client | stdio, http, sse | stdio, http; sse refused |
| Questions | question tool off for ACP | form elicitation |
| Set model | also `unstable_setSessionModel` | config options only |

- The README installs v2: `curl -fsSL https://opencode.ai/v2/install | bash`, `npm i -g @opencode/cli`,
  or `brew install anomalyco/tap/opencode-v2` (OC `README.md:46-60`). The registry ships v2 2.6.6 as
  `opencode acp` (REG `opencode/agent.json`).
- The Rust port `packages/cli-rs` is private. It does not ship in `opencode`
  (OC `.github/workflows/release-cli-rs.yml:1-5`).

1. Launch: `opencode acp`. Logs: `opencode --print-logs acp`. It exits when stdin closes
   (OC `services/site/src/docs/content/cli/acp.mdx:6-18,67-87`). WARN: the v2 version flag comes from
   the Effect CLI and was not read (OC `packages/cli/src/index.ts:147`). v1 has `--version`.
2. Capabilities (verified, OC `packages/cli/src/acp/service.ts:130-156`): protocol 1; `loadSession`;
   `sessionCapabilities` additionalDirectories, close, delete, fork, list, resume; images and embedded
   context; MCP http yes, sse no; `_meta.steering.supported`; `_meta["opencode/child-session-updates"]`.
3. Sign-in (verified).
   - The user runs `opencode auth login`. `opencode acp --login` runs it and exits (OC `acp.mdx:25-49`).
   - `authenticate` checks nothing (OC `packages/cli/src/acp/service.ts:157-161`). A missing provider
     login shows as `auth_required` when a prompt fails (OC `acp.mdx:31-33`).
   - Status: `opencode auth list --format json` prints the providers without secrets
     (OC `packages/cli/src/commands/handlers/auth/list.ts:19-34`). v1: `opencode auth list`.
   - WARN: never call `opencode auth export`. It prints secrets (OC `packages/cli/src/commands/commands.ts:219-220`).
4. Modes and models (verified, OC `packages/cli/src/acp/config-option.ts:22-71`).
   - There is no `modes` field. The config options are `model` (`provider/model`), `effort` (category
     `thought_level`) and `mode` (category `mode`). `mode` lists OpenCode's visible primary agents.
     `session/set_mode` maps to it.
   - NOTE: OpenCode has no permission modes. Its permission rules are in its config.
   - WARN: the stock mode ids `build` and `plan` are inferred, not read.
   - Known bug #71008: `session/new` always reports effort `default`.
5. Updates (verified).
   - `/` commands come from project commands, `compact` and skills (OC `packages/cli/src/acp/catalog.ts:11-13,44-50`).
   - No `plan` updates (issue #53928).
   - Tool kinds: execute, fetch, edit, search, read, think (subagent), other (OC `packages/cli/src/acp/tool.ts:16-39`).
   - Diffs (OC `packages/cli/src/acp/permission.ts:83-167`). The write tool sends none (issue #74322).
   - usage_update with a USD cost (OC `packages/cli/src/acp/turn.ts:372-395`).
6. Approvals and questions (verified).
   - Options: `once`, `always` (only with save rules), `reject` (OC `packages/cli/src/acp/permission.ts:39-70`).
   - Questions come as `elicitation/create` forms when the client sends `elicitation.form`. likha sends
     it (OC `packages/cli/src/acp/elicitation.ts:19-98`).
7. MCP (verified): stdio and http on new, load, resume and fork. No `acp` transport (OC `acp.mdx:231-246`).
8. Subagents (verified): child updates come on the parent session with
   `_meta["opencode/child-session"] = {id, parentID, depth, title}`. Tool ids get the prefix
   `<childId>:` (OC `packages/cli/src/acp/child.ts:3-67`). This is close to likha's `parentId` model.
9. Gaps:
   - One prompt at a time in each session (OC `acp.mdx:136-137`).
   - Two `opencode acp` processes can fail with "database is locked" (issue #73011). likha runs one
     process for each agent, so this matters only with a second likha.
   - `session/close` leaves stdio MCP servers running (issue #71963).
   - There are 61 open ACP issues (`gh search`).
   - Native `opencode serve` with `@opencode/client` adds one shared server and a typed API, but it is
     not ACP (OC `services/site/src/docs/content/build/client/index.mdx`).

## 5. Gemini CLI (candidate)

1. Launch: `gemini --acp`. `--experimental-acp` is deprecated (GM `packages/cli/src/config/config.ts:373-381`;
   `docs/cli/acp-mode.md:8-12`). Install: `npm install -g @google/gemini-cli` (0.74.1) or
   `brew install gemini-cli` (GM `README.md:41-71`). Check: `gemini --version`.
2. Capabilities (verified, GM `packages/cli/src/acp/acpRpcDispatcher.ts:83-106`): `loadSession` yes;
   `sessionCapabilities` only `close`; images, audio, embedded context; MCP http and sse.
   **No `session/list` and no `session/resume`** (also MX row `gemini`).
3. Sign-in (verified): authMethods `oauth-personal`, `gemini-api-key`, `vertex-ai`, `gateway`
   (GM `acpRpcDispatcher.ts:47-79`). `session/new` throws `auth_required` when no method was chosen,
   or when the refresh fails (GM `acpSessionManager.ts:356-380`). WARN: no status command was found.
4. Modes: `default`, `autoEdit`, `yolo`, `plan` (GM `acpUtils.ts:268-296`). Models come in the legacy
   `models` block and are set with `unstable_setSessionModel`. There are no config options and no
   effort (GM `acpUtils.ts:298-422`).
5. `/` commands: about, help, init, memory, extensions, restore (GM `commands/*.ts`). No `plan` and no
   `current_mode_update`. Diffs yes. usage_update yes (GM `acpSession.ts:544-551,773-788`).
6. Approvals: allow_once, reject_once, and allow_always for the session (GM `acpUtils.ts:126-244`).
   The `ask_user` tool gets only Allow or Reject. There are no question forms.
7. MCP: stdio, http and sse, merged over the user's settings (GM `acpSessionManager.ts:407-452`).
8. Subagents show only as tool kind `think` (GM `acpUtils.ts:246-266`).
9. Gaps: 35 open ACP issues, for example #30816 (EOF leaks child processes), #30814 (load loses plan
   mode), #30048 (no steering).
   - Terms: "Directly accessing the services powering Gemini CLI … using third-party software … is a
     violation" (GM `docs/resources/tos-privacy.md:10-14`).
   - Inferred: likha spawns the unmodified `gemini --acp`, which is not that case. WARN: Google does not
     say this outright for Gemini CLI, as it does for Antigravity.

## 6. Claude Code and Codex: refresh

- claude-agent-acp: 0.118.1 (2026-12-16) is still the newest release
  (`gh api repos/agentclientprotocol/claude-agent-acp/releases`). No change.
- codex-acp: 2.16.1 (2026-12-16) is the newest stable release. `2.16.2-preview.1` is on npm and in the
  registry preview channel (REG `codex-acp/agent.json`). Its changes were not read. No change for likha.
- The matrix confirms both: protocol 1, load, list, fork, resume. Claude uses terminal auth; Codex uses
  agent auth (MX).

## 7. Other ACP agents and the ACP registry

### 7.1 The registry (verified)

- Index: `https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json` (REG `README.md`).
  An hourly job updates the versions from npm, PyPI and GitHub releases.
- Each agent has `id`, `name`, `version`, `description`, `repository`, `license`, `icon` (a 16×16 SVG)
  and `distribution` (REG `FORMAT.md`):
  - `npx`: `{ package, args }`, run as `npx <package> [args]`.
  - `uvx`: `{ package, args }`.
  - `binary`: for each platform (`darwin-aarch64`, `linux-x86_64`, …) `{ archive, sha256, cmd, args, env }`.
    The client downloads the archive, checks the SHA-256, unpacks it and runs `cmd args`.
- Only agents with sign-in are listed. Each must return `authMethods` of type `agent` or `terminal`.
  A `terminal` method gives `args` and `env` that **replace** the normal ones for the sign-in run
  (REG `AUTHENTICATION.md`).
- There are 59 entries today. Quarantined: deepagents, fast-agent, minion-code, vtcode
  (REG `quarantine.json`).
- The nightly matrix probed 43 entries. 27 of them answer `session/new` with `auth_required` when not
  signed in (MX `latest.md`).

How likha could use it (inferred):

1. As data only: read the index for names, icons, launch `args` and terminal-auth args. Still run the
   binary that the user installed on PATH. No download. This fits PLAN.md: likha "runs the harnesses
   the user already has".
2. As an installer: download `binary` archives, or run `npx`. NOTE: this adds supply-chain risk, and
   likha must then manage updates. Zed and JetBrains do it. likha does not need it for Phase 3.

### 7.2 Agents worth a look (from ACPD `agents.mdx` and MX)

| Agent | Launch | Matrix capabilities | Why |
|---|---|---|---|
| GitHub Copilot CLI | `copilot --acp --stdio` | load, list | large user base |
| Cursor | Cursor CLI ACP (cursor.com/docs/cli/acp) | load, list | large user base |
| Factory Droid | npx | load, list, fork, resume | full session set |
| Qwen Code | npx | load, list, fork, resume | open source; a Gemini CLI fork |
| Kimi CLI | `kimi acp` | load, list, resume | open source |
| Goose | `goose` binary | load, list | open source (Block) |
| Mistral Vibe | `vibe-acp` | load, list, fork, resume | open source |

NOTE: with the general design in section 8, each of these is a catalog entry, not new client code.

## 8. What likha must change

### 8.1 What is Claude- or Codex-specific today (verified in likha source)

1. **MCP transport.** likha serves `delegate_task` with `McpOverAcpProvider`, which is the `acp` MCP
   transport (`src/agents/acp-agent.ts:8-11,115,263`). OpenCode refuses it, pi-acp ignores all
   servers, and Gemini and Antigravity list only stdio, http or sse. Also, only Claude gets `servers`
   (`src/agents/claude.ts:12`).
2. **Modes.** `prompt()` always sends `session/set_mode` with `sessionMode(permission, plan, modes)`
   when the mode differs (`src/agents/acp-agent.ts:347-352`). `claudeModes` is the default
   (`src/agents/acp.ts`). This breaks pi-acp (its modes are thinking levels) and OpenCode (its modes
   are agents).
3. **Resume only.** `sessionFor` reopens a saved session only with `sessionCapabilities.resume`;
   otherwise it makes a new session (`src/agents/acp-agent.ts:306-335`). Gemini has `loadSession` but
   no resume, so after each restart a Gemini thread would forget its history.
4. **Models.** Only config options are read (`modelOption` in `src/agents/acp.ts`). Gemini sends only
   the legacy `models` block, so it would get no model picker.
5. **Subagents.** `parentToolUseId` reads only `_meta.claudeCode.parentToolUseId` (`src/agents/acp.ts`).
   OpenCode sends `_meta["opencode/child-session"]`.
6. **Sign-in.**
   - `auth.ts` has only `claudeAuth` and `codexAuth`. `instance.ts` accepts only `"claude" | "codex"`.
   - `errorEvent` maps -32000 to "Not signed in" with Claude's text, unless `signIn` is given
     (`src/agents/acp.ts`).
   - `initialize` sends only `elicitation.form`. It does not send `auth.terminal` or
     `_meta["terminal-auth"]` (`src/agents/acp-agent.ts:275`), so agents do not offer terminal sign-in.
7. **Wiring.** `src/index.tsx:29-30` creates Claude and Codex by hand. `catalog.ts` shows OpenCode as
   phase 4.
8. **Steering** is already general. OpenCode v2 and pi-acp use the same `_session/steering` request and
   `_meta.steering.supported` flag as claude-agent-acp. NOTE: no change is needed.

### 8.2 Smallest general design: per-agent options

Extend `AcpAgentOptions`, and keep `createAcpAgent` as the only client:

| Option | Today | New meaning |
|---|---|---|
| `command`, `env` | the adapter path | the binary from PATH (or settings) and its args, e.g. `["agy","acp"]` |
| `modes` | ModeIds; Claude's by default | `ModeIds \| null`; null = never send set_mode |
| `permissions` | four modes | only the modes that the agent maps; empty = hide likha's permission picker |
| `planMode` | boolean | the agent's plan mode id, or false |
| `mcp` | `servers` over `acp` | `"acp" \| "http" \| "stdio" \| "none"`: how `delegate_task` reaches the agent |
| `parentId` | Claude's `_meta` | a function from an update to its parent call id |
| `signIn` | text | text, plus one of the auth kinds below |

Auth kinds for `auth.ts`:

1. `command`: a status command with an exit code or JSON, for example `agy login --status` or
   `opencode auth list --format json`. The same shape as `claudeAuth`.
2. `acp`: no status command. "Signed in" stays unknown until `session/new` answers `auth_required`
   (-32000). Then likha shows the agent's terminal auth method (its `args`) to run in a terminal.
   For pi-acp and Gemini.
3. The existing `claudeAuth` and `codexAuth`.

Other changes:

1. Serve likha's MCP server also over local http (`Bun.serve` on 127.0.0.1 with a random token), or as
   a stdio child. NOTE: the MCP SDK that likha has already supports both; no new library.
   TODO: decision D5.
2. In `sessionFor`: resume; else `session/load` when `loadSession` is true; else a new session.
3. In `noteModels`: read the legacy `models` block, and use `unstable_setSessionModel` when there is no
   model config option. Only Gemini needs this; skip it if Gemini stays out.
4. Catalog: one entry for each agent, with `how`, launch args, install check and a docs link. It can
   later be filled from the registry index (7.1, option 1).

## 9. Recommended order for Phase 3

1. **OpenCode v2.** Open source, ACP docs in the repo, the full session set, config options,
   elicitation, stdio and http MCP, child-session `_meta`, and a status command. It is already in
   `catalog.ts`. It needs the `modes: null` and http-MCP work, which the later agents need too.
2. **Antigravity.** The user asked for it. The terms now allow ACP wrapping. It has a real status
   command, and its modes and `thought_level` are close to Claude's. But it is closed source, so a
   live probe (`initialize` and one `session/new`) must first confirm section 2, items 2, 5, 6 and 7.
3. **pi through pi-acp.** A community MVP. It passes no MCP servers, so there is no `delegate_task`
   for pi. Its modes are thinking levels. It is simple once items 1 and 2 are done.
4. **Gemini CLI.** Keep it as a candidate. It needs the load fallback and the legacy model API, and it
   has no list, no resume and no effort.

## 10. Open decisions for the user

- TODO: [phase 3] D1 OpenCode: (a) v2 only (`@opencode/cli`), with a notice for v1 users; (b) both,
  chosen by a version check; (c) v1 only. Recommended: (a).
- TODO: [phase 3] D2 pi: (a) pi-acp as it is; (b) a native `pi --mode rpc` client in likha. Recommended:
  (a), with `delegate_task` off for pi. (b) only if pi-acp stays an MVP.
- TODO: [phase 3] D3 permissions for agents without permission modes (OpenCode, pi): (a) hide likha's
  picker and use the agent's own rules; (b) map likha's "full" to agent flags, such as
  `agy --dangerously-skip-permissions`. Recommended: (a).
- TODO: [phase 3] D4 registry: (a) not used; (b) data only (names, icons, args, auth args);
  (c) also install agents. Recommended: (b), later in Phase 3.
- TODO: [phase 3] D5 `delegate_task` for leads that are not Claude: (a) MCP over local http; (b) a stdio
  child; (c) keep it for Claude only. Recommended: (a), if a new agent must lead.
- TODO: [phase 3] D6 Antigravity flags: `--process-per-session` (the registry default) or one process;
  and `AGY_CLI_DISABLE_AUTO_UPDATE=1`, or let agy update itself.
- TODO: [phase 3] D7 Gemini CLI: add it in Phase 3, or keep it as a candidate.
- TODO: [phase 3] D8 second accounts (`instance.ts`) for the new agents, or Claude and Codex only.

## 11. Not verified

- WARN: Antigravity's exact `initialize` JSON, permission option ids, tool kinds, `plan` updates and
  question method. Only the docs, the matrix and binary strings were read. A live probe by the user
  settles this.
- WARN: the OpenCode v2 version flag, and whether its stock mode ids are `build` and `plan`.
- WARN: whether pi's own MCP servers (`~/.pi/agent/mcp.json`) load when pi runs under pi-acp.
- WARN: OpenCode v2 is built on ACP SDK 1.6.0, Gemini CLI on 0.16.1, pi-acp on ~2.15.0. Schema drift
  against likha's SDK 2.15.0 was not tested. All of them use protocol version 1.
