# likha spec: provider connection (a dialog)

Written 2026-12-19. Decided by the user on 2026-12-19. Built after SPEC-v2 step 11.

Goal: for each agent, the user sees whether it is installed and signed in. The user turns it on or off,
and signs in with the methods the agent offers. All of this happens in one dialog over the current
view, not on a separate screen. T3 Code's Settings › Providers is the model (the version, "Authenticated ·
<plan>", the account, sign out), cut down to what a terminal dialog needs.

## 1. Decisions

- Decided: a dialog (an absolute box with a `zIndex`, like the sidebar menu), not a route. Esc closes it.
  It opens from F2 › Providers (Enter on an agent row), and from a thread whose turn failed with error
  kind `auth` ("Not signed in. Press … to sign in.").
- Decided: Claude Code shows its status and takes an Anthropic API key. likha offers no Claude login
  (PLAN.md, Risks: "Do not build any Claude login flow"). For a subscription, the dialog tells the user
  to run `claude auth login` in their own terminal, then press r to check again.
- Decided: Codex offers all three of its ACP methods: ChatGPT (opens the browser through the user's own
  Codex), ChatGPT with a device code, and an OpenAI API key. WARN: the terms for ChatGPT login inside a
  third-party app are unconfirmed (PLAN.md, Risks).
- Decided: likha keeps an API key in the OS keychain with `Bun.secrets` (service `likha`, name
  `<agent>-api-key`), never in a file. It passes the key to the agent process as an environment
  variable when it starts the process.
- An agent that is off is hidden on the new-thread screen and in `list_agents`. Its threads stay, and
  each one says the agent is off.

## 2. The dialog

```
╭ Codex  v0.177.4 ─────────────────────────────── on ●─╮
│ Status   Signed in · ChatGPT Plus                    │
│ Account  (from auth/status)                          │
│                                                      │
│ Sign in  ▸ ChatGPT (browser)                         │
│            ChatGPT (device code)                     │
│            API key …                                 │
│                                                      │
│ ↑↓ choose · Enter sign in · o on/off · s sign out ·  │
│ r check again · Esc close                            │
╰──────────────────────────────────────────────────────╯
```

- The status line comes from ACP `auth/status`, and the dialog follows `_auth/status_update`.
- "API key …" opens a one-line masked field. Enter saves the key, restarts that agent's process, and
  checks the status again.
- s (sign out) sends ACP `logout`. For a key from likha, it also deletes the key from the keychain.
- The version comes from the CLI (`claude --version`, `codex --version`), as the probe reads it today.

## 3. What the adapters offer (read in source, not run)

| | claude-agent-acp 0.118.1 | codex-acp 2.16.1 |
|---|---|---|
| `authMethods` | terminal logins only, when the client says it can run them (`auth-methods.js`); likha does not say so | `chat-gpt`, `chat-gpt-device-code`, `api-key`, `gateway` (`dist/index.js:35786-35815`) |
| Status | `auth/status`, `_auth/status_update` (`v1/acp-agent.js:1136`) | `auth/status`, `_auth/status_update` (`dist/index.js:58050`) |
| Sign out | `logout` (`v1/acp-agent.js:1220`) | `logout` |
| API key | `ANTHROPIC_API_KEY` in the process env. WARN: not checked with the adapter | `CODEX_API_KEY` (wins) or `OPENAI_API_KEY`, then `authenticate` with `api-key` |

- WARN: the shape of the `auth/status` answer, and whether it needs a session, are not checked. The
  first step probes it on both agents.
- WARN: `Bun.secrets` is experimental in Bun. Linux needs libsecret.

## 4. Steps

One commit each. Each step is tested without a real `claude` or `codex` (fake ACP agent, mock), except the
probes.

| # | Step | Done when |
|---|---|---|
| 1 | Probe: `auth/status`, `authMethods` and `logout` on both agents | `bun scripts/probe-claude.ts --auth` (and `--codex --auth`), run by the user |
| 2 | `Agent.auth()`: status, methods, sign in, sign out; fake agent answers them | fake-agent tests |
| 3 | Keys in `Bun.secrets`; the env at process start; a restart after a change | tests with a fake secrets store |
| 4 | The dialog: open, status, methods, the key field, on/off, Esc | app tests with the mock |
| 5 | Open from F2 › Providers and from an `auth` error | app tests |
| 6 | Agents that are off: hidden on the new-thread screen and in `list_agents` | reducer and app tests |
| 7 | Live check by the user: Codex ChatGPT sign-in, an API key for each agent, sign out | user |

## 5. Not in this spec

A second account per agent, a gateway (codex-acp `gateway`), usage and quota (`quota/status`; Phase 2
step 16), updating an agent's CLI from likha, and agents of Phase 4 (OpenCode, Antigravity).
