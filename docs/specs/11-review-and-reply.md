# 11. Review and reply

Status: draft for review · Priority: High · Four pull requests: the bug (25) first, then 22 to 24

Read a change, point at a part of it, then answer, accept or reject it, without leaving Habi. Today the diff views only show changes, and the only way to answer one sentence of a reply is to copy it by hand.

| PR  | Item                              | Size   | Needs                    |
| --- | --------------------------------- | ------ | ------------------------ |
| 22  | Quote the agent and reply         | Small  | –                        |
| 23  | Comments on diff lines            | Medium | –                        |
| 24  | Accept and reject, block by block | Large  | 23, for the block cursor |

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

## PR 23. Comments on diff lines

**Now.** `Ctrl+G` scrolls, and `n` `p` jump between changes. No line or block is selected.

**Change.**

- `n` `p` select a block, which is highlighted. A block is one run of added and removed lines. A click selects a line, and a drag selects several lines of one file.
- `c` opens a one-line field for a comment on the selected lines, or on the block when no line is selected. `Enter` keeps it, `Esc` drops it.
- Comments wait above the prompt as rows, such as `src/settings.ts:24 · why 20?`. `×` removes one, a click goes back to its lines. They belong to the thread and to its draft.
- The next prompt sends them all, and then the rows are gone. A prompt of only comments can be sent.

The agent gets the place, the lines and the comment, so it still makes sense after the file moves on:

````text
Comment on src/settings.ts, new line 24:
```diff
-const limit = 10
+const limit = 20
```
why 20?
````

Comments work in every view of `Ctrl+G`. `Ctrl+D` gets them later, if they are missed there. Like the rest of an unsent draft, they are lost when Habi closes.

**Done when** tests cover an added, a removed and an unchanged line, a range, two files, removing one, sending with and without text, queueing, and switching threads. The line numbers are right in a file with several blocks.

## PR 24. Accept and reject, block by block

**What accept means.** The agent has already written the file, as in Cursor's review.

- **Accept** stages the block (`git add`, for that block only). The file does not change.
- **Reject** takes the block out of the file.

Staging needs no storage of its own: what is accepted survives a restart, shows in every Git program, and `git commit` commits exactly that.

**Change.** A new first view in `Ctrl+G`, `To review`: everything that is not staged, with new files. An accepted or rejected block leaves it, and the next one is selected. When it is empty it says `Nothing left to review`.

| Key | Function                       |
| --- | ------------------------------ |
| `a` | Accept the block               |
| `x` | Reject the block               |
| `A` | Accept the file                |
| `X` | Reject the file, after a `y`   |
| `u` | Undo the last accept or reject |

A row under the file list has the same as buttons: `Block 2 of 5 · Accept · Reject · Comment`.

**Tell the agent.** A rejected block becomes a row above the prompt, like a comment: `Rejected src/settings.ts:24`. The next prompt sends it, so the agent does not write the same thing again. The row can be removed.

### Rules that protect files

- **Read again first.** Before each action Habi reads the diff of that file again. If it differs from what is on the screen, nothing happens and the view shows the new one. Git alone is not enough: in a trial, `git apply` changed a file that had moved on since the diff was read, in 7 of 12 cases.
- **Not during a turn.** While a turn that can edit runs in the same checkout, accept and reject say `Wait until the turn ends`. Comments still work.
- **Keep what is rejected.** The patch is saved in `~/.habi/rejected/` before the file changes, the last 50 of them. `u` uses it, also after a restart of the pane.
- **New files.** Rejecting one deletes it, so it asks for `y`, and its content is saved the same way.
- **Whole files only** for a binary file, a rename, a mode change, or one that is too large to show. A submodule and a link can be accepted, not rejected.
- One command at a time. If Git fails, its reason shows and the view is read again.

### What it cannot do

- It works on what is in the checkout, not on who wrote it. Your own unstaged lines are in `To review` too.
- Changes that the agent already committed or staged itself are not in the view. They can only be commented on.
- An approval request is for a whole edit. Agents do not let Habi approve a part of it.
- It needs a Git repository.

### Trial

Made with Git and Habi's own `diff` package, outside the app: one block out of two was accepted, rejected and undone in 12 cases (separate blocks, blocks one line apart, added and removed lines, Windows line endings, no newline at the end). All 12 gave exactly the expected file and index.

**Done when** those cases are tests, together with: a new, a deleted, a renamed and a binary file, a file that changed after it was read, a running turn, an undo after a restart of the pane, a file that is partly staged, and a checkout whose thread works in a subfolder.

## PR 25. Bug: the prompt's line goes down when an image is pasted

Status: investigated, not fixed. Reproduced with the real `Composer` in OpenTUI's test renderer, on v0.6.2. Build it first: it is small, and quotes and comments put more text in the same box.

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

**Does Accept stage the block?** Recommended: yes. The other way is that Accept only hides the block in Habi. That leaves the Git index alone, but needs a new table in the database, and Git does not know what was accepted.

**How does an image block stay in one piece?** Decided on 28 December 2026: keep `[Image #1]`, and put a line break before it when it does not fit. The break is part of the text, so after a resize or an edit before it, it can be in a place where it is not needed, and an edit can still split a block. A name that never splits, such as `Image_1`, was turned down.
