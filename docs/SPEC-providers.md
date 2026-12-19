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
- "Add provider" adds a second instance of a provider (`AddProviderInstanceDialog.tsx`). Not in this spec.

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

## 4. Steps

One commit each. Each step is tested with fake CLIs (scripts that answer like `claude auth …` and
`codex app-server`) and the mock, except the probe and the live check.

| # | Step | Done when |
|---|---|---|
| 1 | Probe: `claude auth status --json` and `codex app-server` `account/read`, no sign-in | `bun scripts/probe-auth.ts`, run by the user |
| 2 | `src/agents/auth.ts`: status, methods, sign in, sign out, for both agents | tests with fake CLIs |
| 3 | Claude's API key: `Bun.secrets`, `ANTHROPIC_API_KEY` at start; restart after a change | tests with a fake secrets store |
| 4 | The dialog: status, methods, the link, the code and key fields, on/off, Esc | app tests |
| 5 | Open from F2 › Providers and from an `auth` error | app tests |
| 6 | Agents that are off: hidden on the new-thread screen and in `list_agents` | reducer and app tests |
| 7 | Live check by the user: each method of each agent, sign out | user |

- WARN: `codex app-server`'s account methods are read in T3 Code's source, not run by likha. Step 1 checks them.
- WARN: `Bun.secrets` is experimental in Bun. Linux needs libsecret.

## 5. Not in this spec

A second instance of an agent ("Add provider"), a second account per agent, a gateway, usage and quota
(Phase 2 step 16), updating an agent's CLI from likha, and the agents of Phase 4.
