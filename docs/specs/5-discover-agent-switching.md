# 5. Discover agent switching

Status: built · Target: after v0.4.0 · Priority: Low · Depends on: None

## Problem

A Habi thread can continue with a different coding agent. Users who start with one agent may miss that the model picker also switches agents, or may need help finding out why another agent is absent. This matters when a user hits a usage limit and wants to continue in the same thread.

## Current behaviour

- `habi doctor` lists registered agents and prefers each row’s diagnostic detail over its generic status. When Pi’s CLI is present and `pi-acp` is missing, the existing probe passes the adapter error through to the report. See `src/core/doctor.ts:109–125,141–174`, `src/agents/providers/pi/acp.ts:30–40`, and `src/agents/auth.ts:547–571`.
- Settings › Providers already shows the registry’s connection descriptions for built-in agents alongside live status. The provider dialog shows the detailed installation error, including Pi’s missing-adapter message. `/connect` opens the current thread’s provider dialog. See `src/core/settings.ts:318–327`, `src/screens/SettingsScreen.tsx:321–339`, `src/app.tsx:305–346,903–905`, and `src/dialogs/ProviderDialog.tsx:218–227`.
- `Ctrl+L` and bare `/model` open the thread’s model picker. Its description already explains switching and history sharing. When the thread is neither running nor waiting, it includes other enabled agents that pass the existing installation filter, with a `default model` choice when an agent has listed no models. See `src/keys.ts:468–476`, `src/app.tsx:703–708,805–819,1206–1310`, and `test/app.test.tsx:699–724` for the existing slash-command case.
- The Agent step in New Thread says that models and effort can change later, but gives no switch instruction. The first-start Welcome has no active thread, and the empty-thread Welcome lists general shortcuts. See `src/screens/NewThreadScreen.tsx:915–955`, `src/app.tsx:1414–1451`, and `src/components/Transcript.tsx:215–247`.
- A cross-agent selection adds a `Switched agent` notice and records what history the target session has seen. On the next prompt, the engine builds the text context. The Threads docs already describe the picker and the history limits. See `src/state/reducer.ts:321–350`, `src/core/engine.ts:538–553,593–607`, `src/state/handoff.ts:9–30,50–77`, and `web/content/docs/threads.mdx:100–117`.

## Goals

- Show where to switch agents before and after a user opens their first thread.
- Make it clear how to pick another agent, when switching is available, and where to check for a missing agent.
- Cover all agents, with Antigravity and Pi as examples in the docs.

## Non-goals

- Automatic fallback, installation changes, new routing, or changes to permissions, model selection, or handoff delivery.

## Design

- In `src/core/doctor.ts`, append one line to **Agents** in `formatDoctorReport(input: DoctorInput): string`. Use `keymap.displayKeys("model")` from the keymap the formatter already builds. Show the line regardless of agent count so users with one agent can discover the workflow. Reuse the existing diagnostics.
- In `src/screens/SettingsScreen.tsx`, render one muted, non-interactive line below the Providers heading and above the settings scrollbox. Keep it out of the selectable rows and the truncated key-help footer. Reuse the existing connection descriptions, status values, and provider dialog.
- In `src/app.tsx`, rename the model picker title and replace its `description` using the existing `idle` boolean and `others` array. Check the busy case first, then the case with no alternative. Update the existing `/model` command description. `PickDialog` already reserves room for wrapped descriptions in `src/dialogs/PickDialog.tsx:58–65,93–99`.
- In `src/screens/NewThreadScreen.tsx`, add one muted line below the existing model and effort note in `Agents`. Use `useKeymap().displayKeys("model")` and show the line when `usable.length >= 2`, using the existing `AgentChoice.off` filter. Reserve one extra row from the list when the line is visible.
- In `web/content/docs/threads.mdx`, revise **Change the agent or model** in place. Explain how to pick a model under another agent’s heading, accept `default model` if that is the available choice, and check Settings › Providers or run `habi doctor` if the agent is missing. Use `agy acp` and `pi-acp` as examples and link to the existing Antigravity and Pi pages for setup and permissions. Keep the existing explanation of the bounded text handoff.

The PR changes copy and layout using existing types and actions. It needs no schema or protocol change, migration, dependency, Git command, or model API call. Existing thread and settings data work as stored.

## What the user sees

| Location                                          | Exact text with default bindings                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Doctor, after the agent rows                      | `In a thread, use Ctrl+L or /model to switch agents.`                                                     |
| Settings › Providers                              | `In a thread, use /model to switch agents.`                                                               |
| `/model` command description                      | `Pick the thread's agent or model (habi)`                                                                 |
| `Ctrl+L` in the help screen                       | `the thread's agent or model (or type /model)`                                                            |
| Picker title                                      | `Agent and model`                                                                                         |
| Picker, another agent available                   | `Pick a model under another agent to switch this thread. Your next message includes recent chat history.` |
| Picker, turn running or waiting                   | `Change models now. Switch agents after the current turn ends.`                                           |
| Picker, no alternative                            | `Install or enable another agent in Settings › Providers to switch.`                                      |
| New Thread › Agent, two or more selectable agents | `After starting, use Ctrl+L to switch agents.`                                                            |

Picker excerpt on an 80-column terminal:

```text
        ╭─ Agent and model ────────────────────────────────────────╮
        │  ↑↓ choose · Enter select · Esc back                    │
        │                                                        │
        │  Pick a model under another agent to switch this       │
        │  thread. Your next message includes recent chat        │
        │  history.                                               │
        │                                                        │
        │  / Search models…                                      │
        │  Antigravity                                            │
        │    default model  (now)                                 │
        │  Pi                                                     │
        │    default model                                        │
        ╰────────────────────────────────────────────────────────╯
```

## Edge cases and failures

- A running turn or approval wait gets the busy copy. The current agent’s model choices remain available through the existing picker.
- The existing installation and enabled-state filters govern the alternatives. An installation check can still be pending, and an installed agent may still require sign-in in its own CLI. The hints make no readiness claim.
- If Pi is missing its adapter, Doctor and the Pi provider dialog already show the adapter error. The Providers list retains its short installation status.
- The docs describe the text handoff, its limits, and the handoff file of Spec 3.

## Changes from the original spec

- Reuse Doctor’s adapter detail and Providers’ descriptions and status. Add one workflow hint to each.
- Replace the existing picker description and clarify the `/model` command label. A second picker footer would repeat the existing instruction.
- Use the New Thread Agent step for the setup tip. It already knows which agents are selectable. The first-start Welcome has no thread to switch.
- Extend the Threads page. The existing agent pages already cover provider-specific setup, including Pi’s adapter and approval rules.

## Implementation steps

- [x] Add the keymap-aware hint after the agent rows in Doctor.
- [x] Add the Providers hint above the scrollbox.
- [x] Update the `/model` label, picker title, and three picker descriptions.
- [x] Add the conditional Agent-step hint and account for its row.
- [x] Update the switching instructions in Threads and verify the two provider links.

## Tests

- `test/core/doctor.test.ts` — extend the formatter cases to check the default and a remapped model shortcut. Supply a missing-adapter detail in a fixture and verify that it still prints.
- `test/app.test.tsx` — extend the existing provider and model-picker tests. At 80×24, check that the Providers hint is readable and the picker description leaves the search and choices usable. Cover the available, busy, and no-alternative messages. Keep the existing cross-agent selection and next-prompt assertions.
- `test/screens/new-thread.test.tsx` — check that the hint fits and appears with two selectable agents. Extend the existing disabled-agent case to check that it is absent with one selectable agent.
- Manually follow the Threads instructions and check the links as part of implementation. No tests were run for this draft.

## Acceptance criteria

- A user can find the switching instruction in Doctor, Settings › Providers, or the Agent step when multiple choices are available.
- The picker explains how to switch from the current thread, when to wait, and where to find another agent when none is listed.
- With two eligible agents, selecting a model from the other agent shows the existing switch notice and carries recent chat context on the next prompt.
- Doctor and the New Thread hint reflect a remapped model shortcut. Pi’s existing missing-adapter detail remains visible in Doctor and the provider dialog.

## Open questions

None.
