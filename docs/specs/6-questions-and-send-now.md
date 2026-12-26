# 6. Questionnaire and Send now

Status: PR 1 in review (#48), the rest draft · Priority: High · Depends on: none

## PR 1. Questionnaire scrolling

Built in #48. The questions scroll in at most half the screen, and `Send` stays below them.

## PR 2. Questionnaire focus

**Now.** `nextField` in `src/components/ApprovalBar.tsx` goes to the next row group. For Claude that is the question's own "Other" text field, so the cursor lands in a text box after every pick. A click only moves the cursor; it does not pick.

**Change**

- Enter on a single-choice option picks it, then goes to the next question. After the last question it goes to `Send`.
- The question's own text field (key `<question>_custom`) is skipped. `↓` or a click still reaches it.
- A click picks a single-choice option, or turns a multiple-choice one on or off, the same as Enter.
- Multiple choice stays on its row after Enter, so more can be picked.

**Done when**

- One question: Enter, Enter sends the first option.
- Two questions: a pick in the first goes to the first option of the second.
- A click on an option marks it, and the text field has no cursor.
- Text typed in "Other" is still sent.

## PR 3a. A click that moves slightly still counts

**Now.** `Clickable` ignores a click when the mouse moves by even one cell between press and release. Every button in Habi is affected. Reproduced on `Send now`: a still click works, a click that moves one cell does nothing.

**Change.** In `src/components/Clickable.tsx`, a press and release on the same box, at most one cell apart, is a click. A longer drag still selects text and never clicks.

**Done when** a one-cell movement on `Send now` sends, a drag of two or more cells does not, and dragging over a transcript row still copies text without folding it.

## PR 3b. Send now always answers

**Now.** The user reports that the prompt stays in the queue and nothing happens. Two causes are reproduced in the engine, beside PR 3a:

1. **Another thread is working in the same folder.** Only one editing turn may run in a folder, so `sendNow` puts the prompt back in the queue. The only sign is a short text in the bottom bar.
2. **The turn is still starting.** `sendNow` puts the prompt back first in the queue and does not stop the turn.

Also, the client drops the service's refusal ("The queue changed.", or a lost connection), and a folder problem leaves the prompt queued without a reason on the row. When the click does work, the prompt leaves the queue at once and nothing shows until the agent has stopped.

**Change**

| Situation                             | What the row or toast says                             |
| ------------------------------------- | ------------------------------------------------------ |
| The agent is being stopped            | `Sending now · stopping Claude…`                       |
| Another thread works in the folder    | `Waiting for "Fix login bug" to finish in this folder` |
| The folder has a problem              | A toast with the reason, and the prompt stays queued   |
| The service refused or is not reached | A toast with the reason, and the prompt stays queued   |

- A turn that is still starting is stopped, and the prompt goes next.
- The prompt stays visible until it is in the conversation. A crash or quit never loses it.
- The rule of one editing turn per folder stays. Send now never stops another thread.
- `Steer` on a queued row reports its refusals in the same way.

**Done when** each row of the table has a test, a click while the turn starts sends the prompt, clicking twice sends it once, and Esc after Send now keeps the prompt in the queue.
