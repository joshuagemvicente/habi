# habi Phase 3 (Part H) Specification: Composer History and Clear Keys

Written: 2026-12-22. Status: Done. This document adds Part H to Phase 3 (`SPEC-phase3`, Parts A to F; Part G is `SPEC-cli-executable.md`).

## 1. Goal

Make the composer keys do what users of other coding agents expect: recall earlier prompts, search them, and clear the prompt without closing habi.

Rule: write a failing test first, write the code, then run `bun check` and `bun test`. Make one local git commit for the step.

## 2. Implementation Step

| Step   | Task                                                                                                                                                                                 | Files                                                                                                                    | Verification                                                            | Status |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ------ |
| **36** | **Composer history and clear keys:** Add prompt history on `↑`/`↓`, history search on `Ctrl+R`, clear on `Esc Esc`, and clear before quit on `Ctrl+C`. Section 3 gives the behavior. | `src/components/Composer.tsx`, `src/screens/MainScreen.tsx`, `src/app.tsx`, `src/keys.ts`, `test/composer-keys.test.tsx` | Tests pass for each rule in section 3. The F1 help shows the four keys. | Done   |

## 3. Behavior

These keys apply only when the prompt has focus and no dialog or approval is open.

### `↑` / `↓`: history

- `↑` moves the cursor up. On the first visual row, it recalls the next older prompt.
- `↓` moves the cursor down. On the last visual row, it recalls the next newer prompt. After the newest prompt, it restores the unsent draft.
- After `↑` recalls a prompt, the cursor is at the start. After `↓`, it is at the end. Thus, each further press in the same direction recalls one more prompt.
- An open `/`, `#`, or `@` popup keeps `↑`/`↓`. A recalled prompt must not open a popup, or the popup would take the next press.
- If the prompt is empty and the thread has queued prompts, `↑` picks a queued prompt, as it does now.

### `Ctrl+R`: history search

- `Ctrl+R` opens the composer's popup with the thread's earlier prompts, newest first. The text typed after that filters the list. Upper and lower case are equal.
- `↑`/`↓` or `Ctrl+R` again moves through the list. `Enter` or `Tab` puts the prompt in the composer and does not send it. `Esc` closes the popup and restores the draft.
- The action id is `prompt-history`. Users can rebind it in `keybindings`.

### `Esc Esc`: clear the prompt

- Two `Esc` presses in 800 ms clear the prompt. After the first press, the status bar shows `Esc again to clear`.
- The current `Esc` actions come first: close a popup, leave the queue, stop a turn, or go back to the parent thread. A press that does one of these does not count as the first press.

### `Ctrl+C`: clear, then quit

- If the prompt has text or attachments, `Ctrl+C` clears it and habi stays open. If the prompt is empty, `Ctrl+C` quits by the current rules, with the second press when an agent runs.
- This rule follows the `quit` action if the user rebinds it. "Quit habi" in the command palette always quits.

## 4. Decisions

| Topic                | Decision                                                                                                                                                                                               | Reason                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| History source       | The `user` messages of the current thread, plus the last cleared draft. Skip empty prompts and adjacent duplicates. In a subagent's thread, skip the first message, because the parent agent wrote it. | The messages are already in the database, so history survives a restart with no new table. |
| Cleared draft        | `Esc Esc` and `Ctrl+C` keep the cleared text and its attachments as the newest history entry until the user leaves the thread.                                                                         | A wrong key press must not lose a long prompt.                                             |
| Recalled attachments | A prompt recalled from a message brings back its text only.                                                                                                                                            | A queued or steered prompt is also text only.                                              |

Not in this step: history across threads or projects, a stash key, and an external editor key.
