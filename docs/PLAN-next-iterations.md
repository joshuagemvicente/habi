# Next iterations (the /goal run of 2026-12-19)

Goal: the items below, each committed with tests; then a bug sweep.

## 1. # pull requests bring their details

Status: done 2026-12-19 (07277d7). A pick puts `#41 (title · url · head → base)` in the prompt, as T3 Code
gives the agent the PR's title, URL and branches.

## 2. Commands that need Claude Code's terminal

Status: done 2026-12-19.

- Found: Claude Code leaves commands that need its terminal (such as `/theme`) out of the session's list, and
  a typed one answers "/theme isn't available in this environment." (Agent SDK docs, "Commands in Agent SDK
  sessions"). So no listed command shows nothing, except two cases:
  - a bare `/model`: the SDK sets a model from an argument, and without one shows nothing (fixed in 2a27680:
    likha opens its picker);
  - `/clear`: the adapter hides it and refuses it, because Claude Code would start a session with a new id.
- NOTE: as T3 Code, likha runs these two itself: `/model` opens its picker, `/clear` starts a fresh thread on
  the same folder and agent (the old thread stays). Both are listed in the `/` popup once the agent's own
  list has come.
- NOTE: the command types could not be read from the Claude Code binary (its code is compressed), so the
  docs are the source here.

## 3. Providers (docs/SPEC-providers.md)

Status: done 2026-12-19. SPEC-providers steps 3–8 are built (step 1, the live probe, is the user's). Each step is marked in the spec's steps table.

## 4. Bug sweep

Status: not started.
