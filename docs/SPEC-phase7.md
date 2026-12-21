# likha Phase 7 spec: native adapters, only where ACP falls short

Written 2026-12-21. Plan only: no step is built yet. From `docs/PLAN.md` item 7 ("Native adapters, as needed").

Goal: when ACP cannot do something a user needs, talk to that agent through its own protocol, behind the
same `Agent` interface (`src/agents/types.ts`). The rest of likha does not change.

Rule: a native adapter is built only for a gap that a user hit, written down in section 1 with its proof.
ACP stays the default for every agent, because one client serves them all and the adapters are pinned.

Today (read in likha's code on 2026-12-21):

- Claude Code runs through `claude-agent-acp` 0.118.1 (`src/agents/claude.ts`), Codex through `codex-acp`
  (`src/agents/codex.ts`). Both go through `createAcpAgent` (`src/agents/acp-agent.ts`).
- likha already speaks Codex's own app-server protocol, but only for sign-in (`codexAuth` in `src/agents/auth.ts`).
- Steering works only on Claude, through the adapter's `_session/steering` extension (`acp-agent.ts`).

Rules for each step (as in Phase 2 and 3): a failing test first, then the code, then a mutation check. One
commit for each step. The user runs the live checks.

## 1. The gap list

Each gap needs: what the user cannot do, the proof (adapter source or a probe), and whether a newer adapter
fixes it. Candidates found so far, none proven yet:

| Gap | Agent | Native path | Proof |
|---|---|---|---|
| Steer a running turn | Codex | app-server `turn/steer` | TODO: [phase 7] check codex-acp's source; `PLAN.md` names it |
| Full history when a session reopens | any | the agent's own session store | TODO: [phase 7] a probe per agent |
| Rate limits and plan quota | Codex | app-server account calls | TODO: [phase 7] compare with ACP usage (SPEC-phase2 step 16) |
| pi with likha's MCP tools | pi | `pi --mode rpc` (SPEC-phase3 decision D2) | `pi-acp` does not pass MCP servers on (RESEARCH-more-agents) |

## 2. Steps

| # | Step | Done when | Status |
|---|---|---|---|
| 1 | Research: fill in the gap list (section 1) with proof for each row; drop a row that a newer adapter fixes | the table in this spec | |
| 2 | A shared test suite for the `Agent` interface (prompt, cancel, approvals, steer, sessions), run against the ACP agents today | every ACP agent passes it | |
| 3 | Codex app-server adapter, only if step 1 keeps a Codex gap: `src/agents/codex-native.ts`, reusing the app-server client of `auth.ts` | the shared suite passes against a fake app-server; the gap's own test | |
| 4 | A setting for each agent: "ACP" or "Native", ACP by default | app test: the switch picks the adapter | |
| 5 | pi native, only if SPEC-phase3 decision D2 chose it | the shared suite passes against a fake `pi --mode rpc` | |
| 6 | Claude Agent SDK, only after the terms check below and only for a proven gap | the shared suite passes | |
| 7 | Live check by the user for each native adapter that is built | the user | |

## 3. Notes

- WARN: Claude login terms (`PLAN.md`, Risks). The Agent SDK docs say to use API keys unless Anthropic has
  approved the app. Step 6 needs a fresh read of code.claude.com/docs/en/legal-and-compliance first, and may
  end as "API key only" or not be built at all.
- WARN: a native adapter is not pinned the way an npm adapter is: it follows the user's installed CLI, so a
  CLI update can break it. Step 2's shared suite is the guard; the probe scripts check the live CLI.
- NOTE: library or scratch. Codex: no library, likha already has a JSON-RPC client for the app-server.
  Claude: the Agent SDK is the library (`@anthropic-ai/claude-agent-sdk`). TODO: [phase 7] check its current
  API with Context7 before step 6.
