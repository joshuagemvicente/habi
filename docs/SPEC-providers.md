# likha spec: provider connection (a dialog)

Written 2026-12-19. Decided by the user on 2026-12-19, after a read of T3 Code's source. Built after
SPEC-v2 step 11.

Goal: for each agent, the user sees whether it is installed and signed in. The user turns it on or off,
and signs in with the methods the agent offers. All of this happens in one dialog over the current
view, not on a separate screen. T3 Code's Settings › Providers is the model.

## 1. How T3 Code does it (read in `pingdotgg/t3code` `main`, 2026-12-19)

| | Claude (`apps/server/src/provider/ClaudeAuth.ts`) | Codex (`apps/server/src/provider/CodexCliAuth.ts`) |
|---|---|---|
| Methods | `claudeai` (subscription), `console` (Anthropic Console), `sso` | `chatgpt` (default), `apiKey` |
| Sign in | runs the unmodified `claude auth login --<method>`, shows the link the CLI prints, passes the one-time code to its stdin | a short-lived `codex app-server`: `account/login/start` with `chatgpt` (browser callback) or `chatgptDeviceCode` (no callback), or `apiKey` with the key |
| Status | `claude auth status --json` (`loggedIn`) | `account/read` |
| Sign out | `claude auth logout` | `account/logout` |
| Credentials | never read, stored or sent by T3 Code ("success is the CLI's exit code plus `claude auth status`") | Codex keeps them in its own `auth.json`; T3 Code stores nothing |
| API key | in the provider's environment variables | given to Codex, which saves it |

- After a sign-in change, `ProviderAuthService.ts` stops the provider's running sessions ("Provider
  sign-in changed"), so the next turn uses the new account.
- The on/off switch only allows or blocks the provider for new sessions; it is not a sign-in.
- "Add provider" (`apps/web/src/components/settings/AddProviderInstanceDialog.tsx`) is a wizard:
  Provider (which agent), Identity (a display name, which gives the instance id, for example
  `claude_personal`), Config (binary path, config folder, environment variables), and then an
  optional sign-in to the new instance. The instance is saved with `enabled: true`.
- A second account is a second instance with its own config folder: `CLAUDE_CONFIG_DIR` for Claude
  ("always use `CLAUDE_CONFIG_DIR` rather than `HOME` so system keychain paths stay intact"), `CODEX_HOME`
  for Codex (`docs/user/providers-claude.md`, `docs/user/providers-codex.md`). An API key or endpoint
  goes in the instance's environment variables.
- T3 Code can also add any agent from the ACP registry, or a local ACP command.

## 2. Decisions

- Decided: a dialog (an absolute box with a `zIndex`, like the sidebar menu), not a route. Esc closes it.
  It opens from F2 › Providers (Enter on an agent row), and from a thread whose turn failed with error
  kind `auth` ("Not signed in. Press … to sign in.").
- Decided: Claude follows T3 Code. likha runs the user's unmodified `claude auth login --claudeai`,
  `--console` or `--sso`, shows the link, and passes the one-time code to its stdin. likha never reads,
  stores or sends Claude's credentials. The status is `claude auth status --json`; sign out is
  `claude auth logout`. This replaces PLAN.md's earlier rule "Do not build any Claude login flow".
  WARN: Anthropic's terms for third-party apps still apply (PLAN.md, Risks).
- Decided: Codex follows T3 Code. likha runs a short-lived `codex app-server` with the user's `codex` and
  uses `account/login/start` (ChatGPT in the browser, a device code, or an API key), `account/read` and
  `account/logout`. Codex keeps the credentials, also an API key. WARN: the terms for ChatGPT login inside
  a third-party app are unconfirmed (PLAN.md, Risks).
- Decided: Claude has no key login, so likha keeps a Claude API key in the OS keychain with `Bun.secrets`
  (service `likha`, name `claude-api-key`), never in a file, and passes it as `ANTHROPIC_API_KEY` when it
  starts the Claude agent. This is likha's only stored secret.
- Decided: after a sign-in change, likha restarts that agent's process, as T3 Code stops its sessions.
  When a turn of that agent runs, the dialog asks first.
- Decided: "Add provider" follows T3 Code (section 4). An instance is a built-in agent (Claude or
  Codex) with its own name, config folder, binary path and environment variables. The built-in agents
  are the first instance of each, with the id they have today (`claude`, `codex`), so saved threads do
  not change.
- An agent that is off is hidden on the new-thread screen and in `list_agents`. Its threads stay, and
  each one says the agent is off.

## 3. The dialog

```
╭ Codex  v0.177.4 ─────────────────────────────── on ●─╮
│ Status   Signed in · ChatGPT Plus                    │
│                                                      │
│ Sign in  ▸ ChatGPT (browser)                         │
│            ChatGPT (device code)                     │
│            API key …                                 │
│                                                      │
│ ↑↓ choose · Enter sign in · o on/off · s sign out ·  │
│ r check again · Esc close                            │
╰──────────────────────────────────────────────────────╯
```

- The browser and SSO methods show the link and open it (`open` on macOS). The device code shows the
  link and the code. Claude's methods then show a one-line field for the code from claude.ai.
- "API key …" opens a one-line masked field. Enter gives the key to Codex, or saves Claude's key in the
  keychain, then restarts the agent and checks the status again.
- s (sign out) runs the agent's sign-out. For Claude, it also deletes the key from the keychain.
- The version comes from the CLI (`claude --version`, `codex --version`), as the probe reads it today.

## 4. Add provider

"a" in the dialog's agent list opens a second dialog with two pages. Esc goes back one page.

```
╭ Add provider ─────────────────────────────────────────╮
│ 1 Agent      ▸ Claude   Codex                          │
│ 2 Name       Claude Personal       id claude_personal  │
│   Config     ~/.claude_personal    (CLAUDE_CONFIG_DIR) │
│   Binary     claude                                    │
│   Env        ANTHROPIC_BASE_URL=…  (one per line)      │
│                                                        │
│ Enter add · Ctrl+Enter add and sign in · Esc back      │
╰────────────────────────────────────────────────────────╯
```

- The id comes from the name (lower case, `_` for spaces) and must be new. The dialog shows an error
  for an id that is in use, as T3 Code's `validateInstanceId` does.
- An empty config folder means the agent's default folder. The dialog creates a folder that is not there.
- likha saves the instances in `settings.json` (`providers`: id, agent, name, enabled, configDir,
  binary, env). likha keeps no secret in this file: a Claude API key stays in the keychain, under
  the name `<instance id>-api-key`.
- "Add and sign in" opens the new instance's sign-in (section 3), which runs with its config folder, so
  `claude auth login` and `codex app-server` save the account there.
- Each instance is one row in the dialog, on the new-thread screen, and in `list_agents`.
  `delegate_task` takes the instance id.
- A thread stays on the instance it started on. Moving a thread to another instance is not in this spec.
- d deletes an instance that has no threads. The built-in instances cannot be deleted, only turned off.
- NOTE: `AgentId` is a fixed union today (`src/agents/types.ts`). Instances make it a string that
  `settings.json` defines, so this is the largest change in the spec.

## 5. Steps

One commit each. Each step is tested with fake CLIs (scripts that answer like `claude auth …` and
`codex app-server`) and the mock, except the probe and the live check.

| # | Step | Done when | Status |
|---|---|---|---|
| 1 | Probe: `claude auth status --json` and `codex app-server` `account/read`, no sign-in | `bun scripts/probe-auth.ts`, run by the user | script written 2026-12-19; run pending |
| 2 | `src/agents/auth.ts`: status, methods, sign in, sign out, for both agents | tests with fake CLIs | ✓ built 2026-12-19 |
| 3 | Claude's API key: `Bun.secrets`, `ANTHROPIC_API_KEY` at start; restart after a change | tests with a fake secrets store | ✓ built 2026-12-19 (`src/agents/claude-key.ts`, `Agent.restart`) |
| 4 | The dialog: status, methods, the link, the code and key fields, on/off, Esc | app tests | ✓ built 2026-12-19 (`src/components/ProviderDialog.tsx`; NOTE: with a Claude key in the keychain the status says so, as `claude auth status` cannot see it) |
| 5 | Open from F2 › Providers and from an `auth` error | app tests | ✓ built 2026-12-19. NOTE: the `auth` error names F4, which opens the dialog of the thread's agent (a terminal has no clickable button in an error line; T3 Code shows a sign-in button there). The on/off setting is saved as `providers: [{ id, enabled }]` now; step 7 adds the instance fields |
| 6 | Agents that are off: hidden on the new-thread screen and in `list_agents` | reducer and app tests | ✓ built 2026-12-19. NOTE: `delegate_task` refuses an agent that is off too; open threads of that agent keep working (T3 Code hides a disabled provider from new threads only) |
| 7 | Instances: `AgentId` becomes a string; `providers` in `settings.json`; one agent process per instance with its config folder, binary and env | settings and fake-agent tests | ✓ built 2026-12-19 (`src/agents/instance.ts`). NOTE: instances start with likha (each its own adapter process); the Default agent setting still offers only the built-in agents |
| 8 | Add provider: the two-page dialog, the id check, add and sign in, delete | app tests | ✓ built 2026-12-19 (`src/components/AddProviderDialog.tsx`). NOTE: `a` and `d` work in F2 › Providers (likha's agent list); Env is one line of `KEY=value` words, so a value cannot hold a space; an added instance's `/` command updates redraw only after a restart of likha |
| 9 | Live check by the user: each method of each agent, sign out, a second Claude account | user |

- WARN: `codex app-server`'s account methods are read in T3 Code's source, not run by likha. Step 1 checks them.
- WARN: `Bun.secrets` is experimental in Bun. Linux needs libsecret.

## 6. Not in this spec

Agents from the ACP registry or a local ACP command (T3 Code has both), Codex's shadow home (two
accounts that continue the same threads), moving a thread to another instance, a gateway, usage and
quota (Phase 2 step 16), updating an agent's CLI from likha, and the agents of Phase 4.
