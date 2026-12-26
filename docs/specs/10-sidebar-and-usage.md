# 10. Sidebar and usage

Status: draft · Priority: Medium · Depends on: PRs 16 to 19 come after PR 15, in order

The look follows Claude Code's Command Center, for Habi's threads. The headings are the user's own groups. There is no view by project.

```text
Threads
[All 10]  Needs you 1
─────────────────────────────
▾ Work  2
  ⠹ Fix questionnaire scroll
    Working · 2m
    habi · fix/question-scroll
    Claude · Opus 5.5
  ◆ Landing page copy
    Needs you · 21:18
    coucou · design/feedback
    Codex · GPT-6.2 Sol

  Show more
```

## PR 15. Status words

**Now.** `○ ◐ ◆ ✕ •` have no explanation.

**Change.** The second line of a thread starts with its status in words.

| State                      | Mark    | Word        |
| -------------------------- | ------- | ----------- |
| A turn runs                | spinner | `Working`   |
| Waits for an answer        | `◆`     | `Needs you` |
| Finished, not opened since | `●`     | `New reply` |
| The last turn failed       | `✕`     | `Failed`    |
| Nothing to do              | `○`     | `Ready`     |

The first match counts, in this order: Needs you, Working, Failed, New reply, Ready. A waiting subagent makes its parent `Needs you`. With Reduce motion the spinner stands still. ASCII marks stay available. Only the spinner redraws, not the whole list.

**Done when** each state has a test, also in ASCII and with Reduce motion.

## PR 16. Command Center look

**Change.** A heading per group with its count, threads indented below it, one empty line between groups, and the whole row of the selected thread highlighted. Group actions, folding, pins, the filter, the right-click menu and all keys stay. Threads without a group stay at the bottom.

**Done when** the existing sidebar tests pass with the new look, at the smallest and a wide size.

## PR 17. Thread details

**Change.** Four lines per thread: title; status and time; folder and branch; provider and model.

- Time: how long the turn has run, else the last activity. Today as `21:18`, earlier as `Dec 24`, another year with the year.
- Long folder and branch names are shortened in the middle. A folder without Git shows only its name.
- The sidebar is 36 columns wide instead of 28 when the conversation keeps enough room.
- Density `compact` keeps one line per thread.

**Done when** all four lines are right for a worktree, a plain folder, a detached checkout and a thread without a chosen model.

## PR 18. All and Needs you

**Change.** Two tabs under the title, with counts. A click or `w` in the sidebar switches. `Needs you` shows only threads that wait for an answer, themselves or through a subagent, with their group headings. Empty: `Nothing needs you.` Habi starts on `All`.

**Done when** answering the last question empties the tab, and the open thread stays open while hidden.

## PR 19. Show more

**Change.** The list shows the 10 threads used last. `Show more` shows 10 more. These always show: the open thread, pinned ones, and any that is Working, Needs you, Failed or New reply. The filter searches all threads. The order inside a group does not change.

**Done when** 25 threads show 10, 20, 25, and an old thread that starts working appears.

## PR 20. Drag to resize

**Change.** Drag the sidebar's right edge left or right to change its width: at least 24 columns, and the conversation keeps at least 40. The width is saved in the settings when the mouse is released. Only the width can be dragged. Threads and groups cannot.

**Done when** a drag changes the width live, the limits hold, a restart keeps the width, a smaller window fits, and dragging does not select text.

## PR 21. Weekly usage

**Now.** The bar shows only the highest limit, without its name. Claude reports two limits with the same name, `Weekly limit`: one for the account and one for a single model.

**Change.** Show both account limits: `5h 25% (2h 0m) · week 41% (3d)`.

- Keep each limit's window and pool from the provider's report, and pick the account's by them, not by the name.
- From 80% a limit has the warning colour, from 95% the error colour.
- With little room, drop the reset times first, then the lower limit.
- A provider that reports one limit shows one. One that reports none shows nothing.

**Done when** Claude's and Codex's reports each have a test, with the model's own weekly limit left out, at wide and narrow sizes.
