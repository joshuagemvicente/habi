# 11. Review and reply

Status: draft for review · Priority: High · Three pull requests: the bug (25), then 22, then 24

Answer one part of a reply, and accept or reject a change block by block, without leaving Habi. Today the diff views only show changes, and the only way to answer one sentence of a reply is to copy it by hand.

Comments on diff lines (PR 23) were in this spec. The user dropped them on 28 December 2026.

| PR  | Item                              | Size  | Needs |
| --- | --------------------------------- | ----- | ----- |
| 22  | Quote the agent and reply         | Small | –     |
| 24  | Accept and reject, block by block | Large | –     |

None of them changes the database or the service protocol: everything reaches the agent as text in a normal prompt, so queueing, Send now and every agent work as they do today.

## PR 22. Quote the agent and reply

**Now.** Releasing the mouse after a selection copies the text. Nothing puts it in the prompt.

**Change.** Two ways to quote:

- Select text in a reply with the mouse. A `Quote` button shows beside the place where the mouse was released, for 8 seconds or until the next key. `Ctrl+Y` does the same.
- With nothing selected, `Ctrl+Y` quotes the whole last reply. (The block cursor of the conversation stops at tool calls and images, not at replies, so there is no key for a chosen reply.)

The text goes into the prompt at the cursor as `> ` lines, with an empty line below, and the prompt gets the focus. What is already typed stays. Several quotes in one prompt are allowed. The quote is ordinary text: it can be edited or deleted.

```text
> The limit is read once, at startup.

Then changing the setting needs a restart. Can we avoid that?
```

Copying stays as it is. A selection in the prompt, the sidebar or a diff offers no quote.

**Done when** tests cover one line, several lines, a code block, a quote into a half-typed prompt, two quotes, and a selection outside the replies.

## PR 24. Accept and reject, block by block

**What accept means.** Decided by the user on 28 December 2026: as in Cursor. The agent has already written the file.

- **Accept** keeps the change and takes it out of the review. Nothing is staged, and the user's Git index is never written.
- **Reject** takes the block out of the file, and steers the agent.
- Both work while the agent is still working.

**Change.** A new first view in `Ctrl+G`, `To review`: what differs from the accepted state. An accepted or rejected block leaves it, and the next one is selected. When it is empty it says `Nothing to review.`

`n` `p`, or a click, select a block, which has a mark at its left. A block is one run of added and removed lines.

| Key | Function                       |
| --- | ------------------------------ |
| `a` | Accept the block               |
| `x` | Reject the block               |
| `A` | Accept the file                |
| `X` | Reject the file, after a `y`   |
| `u` | Undo the last accept or reject |

A row under the file list has the same as buttons: `2 of 5  Accept (a)  Reject (x)`.

**Steer the agent.** A rejected block adds a line to the prompt, such as ``I rejected your change at src/settings.ts:24 (`const limit = 20` and 6 more lines).`` The user can add the reason. `Enter` sends it the normal way: it steers a running agent that can be steered, and is queued or sent otherwise. Nothing is sent without `Enter`. Undo takes the line out again.

### How it knows what to review

Each checkout has a Git index of Habi's own in `~/.habi/review/`, with its own object store. It holds what was there before the first turn, plus what was accepted since.

- Before a turn, Habi takes the user's own changes into it, so they are not in the review.
- Accept applies the block to that index. Reject applies it backwards to the file.
- When nothing waits for a review, the next turn starts from a new copy of the repository's index.
- The folder of a checkout that Habi no longer knows is removed when the service starts.

There is no change to the database or the service protocol. If the snapshot fails, the turn starts anyway, without a review.

### Rules that protect files

- **Read again first.** Before each action Habi reads the diff of that file again. If its lines differ from what is on the screen, nothing happens and the view shows the new one. Git alone is not enough: in a trial, `git apply` changed a file that had moved on since the diff was read, in 7 of 12 cases.
- **Keep what is rejected.** The file is saved before it changes. The last 20 decisions can be undone, also after a restart. If the file changed since, undo leaves it as it is and says so. Accepted changes can be undone until a turn starts with nothing left to review.
- **New files.** Rejecting one deletes it, so it asks for `y`.
- **Whole files only** for a binary file, a mode change, text that is not UTF-8, or a file too large to show. A link, or a file of more than 5 MB, can be accepted, not rejected.
- One command at a time. If Git fails, its reason shows and the view is read again.

### What it cannot do

- It works per checkout, not per thread. Threads that share a checkout share the review.
- What the user changes while an agent works counts as the agent's.
- A change of branch between turns ends the review. It starts again with the next turn. What the agent commits itself stays in the review.
- An approval request is for a whole edit. Agents do not let Habi approve a part of it.
- It needs a Git repository.

**Done when** tests cover 12 kinds of blocks (accepted, rejected and undone), new, deleted, binary and executable files, a file that changed after it was read, a running turn, two threads, a restart, a change of branch, and the line in the prompt that steers the agent.

## PR 25. Bug: the prompt's line goes down when an image is pasted

Status: investigated, not fixed. Reproduced with the real `Composer` in OpenTUI's test renderer, on v0.6.2. Build it first: it is small, and quotes put more text in the same box.

**Cause 1: the block is split.** Near the right edge, a part of `[Image #1]` goes to the next line:

```text
❯ please have a look at this one [
  Image #1]
```

The text wraps by words, and OpenTUI may break after `[` and at the space. The block is one piece for the cursor and Backspace, but not for the wrapping. With one sentence cut at each length, in windows of 80 and 100 columns, 18 of 248 pastes split it. Typing the same characters splits it too. A no-break space does not help (9 of 30 lengths, the same as now). A name without brackets and spaces, `Image_1`, was never split (0 of 30).

**Cause 2: the box is one row too low.** `rows()` in `src/components/Composer.tsx` counts characters, not wrapped words, as its comment says. When the words need one more row than the count, the box scrolls and the first line is out of sight. Long words in a narrow window show it: three rows are needed, two are shown. It is rare in a wide window (0 of the 248). Typing does it too; a paste makes it visible because the whole block comes at once.

**Change.**

- A block that does not fit on the line starts on the next line in one piece.
- The box gets its height from the real wrapped lines, up to 6. `virtualLineCount` cannot be used, since it stays within the present height; `editorView.getTotalVirtualLineCount()` gave the right number in the trials.

**Not checked.** A real terminal, and a paste that brings text and an image together.

**Done when** the two cases above are tests, with a paste at the start, in the middle and at the end, several images, a resize, and a text of more than 6 rows.

## Decisions for the user

**Does Accept stage the block?** Decided on 28 December 2026: no, as in Cursor. See PR 24.

**How does an image block stay in one piece?** Decided on 28 December 2026: keep `[Image #1]`, and put a line break before it when it does not fit. The break is part of the text, so after a resize or an edit before it, it can be in a place where it is not needed, and an edit can still split a block. A name that never splits, such as `Image_1`, was turned down.
