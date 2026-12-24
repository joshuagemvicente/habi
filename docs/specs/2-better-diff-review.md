# 2. Better diff review

Status: draft for review · Target: after v0.4.0 · Priority: High · Depends on: Spec 1’s `editedPaths` for the Ctrl+G filter only

## Problem

Reviewing a multi-file edit in Ctrl+D means scrolling through the entire patch to find the file you want. A pending approval shows the action and its change count, so even a small edit takes a screen switch to inspect. Ctrl+G shows the checkout’s changes, but it offers no way to narrow the list using the active thread’s recorded edits.

The file list should ship first. It improves review in every permission mode and uses the patch data Habi already has.

## Current behaviour

- Ctrl+D and F3 use the existing `diff` action. The target is the selected transcript diff, then a waiting approval with a diff in the active thread or a child, then the active thread’s latest diff. The route stores the thread ID and tool call ID. Either diff shortcut closes the screen, and Esc takes the normal back route. `src/keys.ts:331`, `src/app.tsx:723`, `src/app.tsx:924`, `src/app.tsx:936`, `src/app.tsx:1130`, `src/state/transcript.ts:158`
- `DiffScreen` stacks every parsed file in one scrollbox. Left, Right, and Tab toggle Unified and Split. It has no file list, file selection, or bracket bindings. `src/screens/DiffScreen.tsx:14`, `src/screens/DiffScreen.tsx:44`
- `MainScreen` shows the active thread’s approval first, then a child’s. It looks up the selected request’s tool call in the requesting thread and sends only its `diffStat` to `ApprovalBar`. The approval bar pages through long titles or commands and renders the options beneath them. Questionnaires take a separate rendering path. `src/screens/MainScreen.tsx:172`, `src/screens/MainScreen.tsx:378`, `src/components/ApprovalBar.tsx:13`, `src/components/ApprovalBar.tsx:34`, `src/components/ApprovalBar.tsx:68`
- The transcript already has a compact, numbered, change-coloured preview based on `diffPreview`. Its expanded view uses OpenTUI’s `<diff>` per file. `src/state/transcript.ts:190`, `src/components/MessageView.tsx:510`
- Supported Full access modes let agents proceed without asking. Habi displays an approval when the adapter sends a request, so the approval preview is available only when there is a request to show. `src/agents/types.ts:100`, `src/agents/transports/acp/map.ts:340`, `src/agents/transports/acp/client.ts:337`, `src/agents/transports/acp/client.ts:609`
- Ctrl+G already has a file list and bracket navigation. Its `All changes` view reads the net tracked working diff against HEAD, or the empty tree for an unborn branch, and adds untracked files. `Committed` uses a separate comparison against the selected base. The app defaults to the async `workingDiff` loader and passes the checkout root to it. `src/components/GitDiffPane.tsx:76`, `src/workspace/gitdiff.ts:17`, `src/workspace/gitdiff.ts:46`, `src/workspace/gitdiff.ts:190`, `src/app.tsx:169`, `src/screens/MainScreen.tsx:515`
- `fileDiffs` strips one `a/` or `b/` prefix and uses the old name for a deletion. ACP builds patch headers from the path it receives, which can be absolute. `Place.root` is the checkout root and can differ from the agent’s working directory. `src/state/transcript.ts:128`, `src/agents/transports/acp/map.ts:84`, `src/agents/transports/acp/map.ts:107`, `src/workspace/context.ts:256`
- ACP supplies a tool-call patch when its update contains diff content. A shell change without that content can still appear in Git. `src/agents/transports/acp/map.ts:84`, `src/workspace/gitdiff.ts:65`

## Goals

- Show a selectable file list with per-file additions and deletions in multi-file Ctrl+D patches, including at 80 columns.
- Show a bounded inline diff for an approval with a usable patch. Keep ordinary approval options visible at 80×24, including with Ctrl+G open.
- Add a `This thread` view to Ctrl+G that filters current checkout changes by recorded edit-tool paths and explains what the match means.

## Non-goals

- Staging, editing, reverting, or accepting individual hunks.
- Hunk ownership, shell-command attribution, or branch comparison in `This thread`.
- External editor integration, new dependencies, or model calls.

## Design

### A. File list and navigation in Ctrl+D

- Keep `DiffScreen({ call }: { call: ToolCall | undefined })`. Build the rows from `fileDiffs(call.diff)` in patch order. Use `diffStat(file.diff)` on each list row and keep the aggregate stat in the title.
- Keep a selected index in `DiffScreen`. Start at the first file and clamp the index to the current list. The screen opens only from another route, so a different target always starts fresh.
- Render the selected patch with the existing `<diff>` settings and its `rows` or `splitRows`. File selection resets the patch scroll to the top and preserves the current Unified or Split setting. Ordinary vertical scrolling stays within the selected file.
- At widths of 100 columns and up, put the list in a 32-column left pane. Below 100, put it above the patch with up to four visible rows. On short terminals, shrink the top list before the patch viewport. A single-file patch uses the full width.
- Give the list its own scrollbox and stable row IDs. Use `scrollChildIntoView` to keep the selected row visible. Show the selection with a glyph and colour. Keep the stat visible when a long path needs truncation. Use the list index in row IDs and keys so duplicate patch headers remain selectable.
- Bind plain `[` and `]` to previous and next file, stopping at the ends. Clicking a row selects it. Keep vertical scroll, Unified/Split, and close keys. Only show the file-navigation hint when there is a choice.
- Leave the route shape, target order, and `openDiff` in place. The transcript already reports its cursor only while it has focus, so the approval’s shortcut opens the displayed request. `src/components/Transcript.tsx:104`

### B. Inline diff in the approval bar

- In `MainScreen`, pass `diff?: string` to `ApprovalBar` from the same matched tool call used for the summary. The existing requester lookup and response callback keep the patch and the response on the same request, including a child’s approval.
- In `Approval`, use `fileDiffs` to find the first file with text rows and `diffPreview` to take up to four numbered lines around its first change. Use the transcript preview’s unwrapped, truncated rows and addition, deletion, and context colours. Show a one-row file label for a multi-file patch when the preview fits.
- Keep one command/title scrollbox. PgUp and PgDn still page through it when it overflows. The preview shows a fixed excerpt, with the full patch in Ctrl+D. Use the first displayed binding for the existing `diff` action in the hint.
- Reserve the status bar’s one row and up to five rows for the task strip. Make the transcript region shrink when an approval is open. At 24 rows, this gives the approval pane a maximum of 18 rows, including its two borders. `src/components/StatusBar.tsx:70`, `src/components/TaskStrip.tsx:12`, `src/components/TaskStrip.tsx:59`, `src/components/TaskStrip.tsx:104`
- Within the pane, budget the two borders, one hint row, and one row per option first. The title and preview share the remaining space, capped at `max(1, floor(terminalHeight / 3))`. Reserve a title row, fit the file label and preview lines into the balance, and give unused preview space back to the title. Use the measured title height for paging as today. Use the main-column width for wrapping and truncation.
- Keep options outside the title scrollbox. Render option labels on single rows. If a provider supplies more options than can fit even after dropping the preview and shrinking the title, put the options in a separate bounded list that follows the selection as the user moves it. Reserve a title and hint row whenever space permits. Show the selected option’s position in that overflow state.
- Keep the `QuestionForm` path and the current approve, reject, and click actions. Give commands and calls without a usable patch the title space that would otherwise hold a preview.

### C. `This thread` in Ctrl+G

- Pass the active `Thread` to `GitDiffPane` alongside its existing `cwd={place.root}`. Use `editedPaths(thread, cwd)` from `src/state/edited.ts` for the path set. Spec 1 supplies checkout-relative paths from `done` and `running` edit calls and drops paths outside the root.
- Add a pane-only view ID `"thread"` after `Committed` in the `v` / `V` cycle. Keep the workspace `GitView` and `GitDiffLoader` signatures. For `"thread"`, request `load(cwd, "all")` with no comparison base and filter the resulting `GitFileDiff[]` by exact path membership. Git supplies the rows, stats, and file notes. The transcript supplies the match.
- Keep the existing Git refresh triggers and `r`. Recompute the path set when the thread or its messages change and apply it to the loaded files. Attribution changes alone need no Git request. Include the thread ID in the existing refresh token so a thread switch also reloads the checkout.
- Keep the effect’s cleanup guard for obsolete responses. Associate the displayed result with the checkout root and requested Git view so another checkout’s rows cannot flash during a switch. Reset or clamp selection when the thread, view, or filtered list changes. Leave Git I/O in the existing async loader.
- Mark the synthetic untracked-limit row in `gitdiff.ts` with `untrackedOverflow?: true` on `GitFileDiff`. In `This thread`, omit it from selectable files and surface the limit as a note. Keep the existing row in the other views.
- Use the existing `Committed` view for branch changes. `changedFiles` is unnecessary here because the `All changes` loader already supplies the uncommitted patches and metadata the pane needs.

Selection, preview size, and filter state stay in the UI. The SQLite schema, service protocol, ACP protocol, and saved messages need no changes. Older saved patches are read through the same parser.

## What the user sees

At 80 columns, the Ctrl+D file list is above the patch. The snippets below show default shortcuts.

```text
╭─ Diff · Apply settings patch · +4 −2 ────────────────────────────────────────╮
│ [Unified]   Split                                                           │
│ ▸ src/settings.ts   +3 −1                                                    │
│   src/validate.ts   +1 −1                                                    │
│                                                                              │
│ src/settings.ts                                                              │
│  24 − const limit = 10                                                       │
│  24 + const limit = 20                                                       │
╰──────────────────────────────────────────────────────────────────────────────╯
  [ ] file · ←→ unified or split · ↑↓ scroll · Ctrl+D or Esc close
```

```text
╭─ Approval needed ────────────────────────────────────────────────────────────╮
│ Edit src/settings.ts  +19 −1                                                 │
│  24 − const limit = 10                                                       │
│  24 + const limit = 20                                                       │
│  25 + const warnAt = 18                                                      │
│  … Ctrl+D full diff · Esc reject                                             │
│ ▸ Allow once                                                                 │
│   Reject                                                                     │
╰──────────────────────────────────────────────────────────────────────────────╯
```

The filled preview uses `Ctrl+D full diff · Esc reject`. Add `…` before the diff shortcut when rows or files are omitted. When the title needs paging, show `PgUp/PgDn · … Ctrl+D full diff` if the preview is incomplete, `PgUp/PgDn · Ctrl+D full diff` if it fits, or `PgUp/PgDn · Esc reject` for a command without a patch. An oversized option list includes `Option <n> of <total>` at the selected row.

At 80 columns, the Ctrl+G pane gets 40 columns. Its attribution copy fits on two lines.

```text
╭─ Git diff · 1 file ──────────────────╮
│ This thread (v)                     │
│ Uncommitted · matched by edit path  │
│ May include changes from others.    │
│ ▸ src/settings.ts   +3 −1            │
│                                      │
│  24 − const limit = 10               │
│  24 + const limit = 20               │
╰──────────────────────────────────────╯
```

## Edge cases and failures

- A missing or malformed patch keeps the existing Ctrl+D empty text, `This tool call has no diff (or its thread was deleted).` For a parsed file with no text hunks, show its path and `No text changes to display.` The approval bar omits the preview if there is no usable hunk.
- If a diff arrives after the approval request, show its preview on the next update to that tool call. Keep the current option selected. A different approval resets the bar through its existing request key.
- In Ctrl+G, a path can match even when the current hunks were written by another thread, a shell command, or the user. A shell-only path without edit-tool evidence stays visible in `All changes`. Once a file has no uncommitted change, it drops out of `This thread` at the next Git refresh.
- Use Git’s reported file path. A deletion can match its old path. A rename reported under its destination matches only if that destination is in the thread’s path set. Keep the existing binary, large-file, and rename notes for any matching row.
- Show `No edit-tool paths recorded for this thread.` when the path set is empty. If it has paths but none match, show `No uncommitted changes in those files.` When the untracked cap makes that result incomplete, use `No matching files in the changes shown.` and show `Some untracked files were omitted.`
- Missing checkout, non-repository, and Git errors take precedence over filter empty states. Retain the current error text and allow `r` to retry a failed read. Ctrl+D remains available from recorded patches.

## Changes from the original spec

- The file list ships first and uses a compact top layout at 80 columns. Bracket navigation is new in Ctrl+D. Choosing a row displays that file’s patch, as in the Git pane.
- The approval uses the existing compact preview. Its height is calculated after reserving options and surrounding rows. PgUp and PgDn read the long title or command, and Ctrl+D reads the rest of the patch.
- `This thread` is a view over current uncommitted Git changes matched by edit-tool path. Its copy spells out the scope and the possibility of changes from others.
- The first two parts depend only on existing patch data. Spec 1 is needed for the filter’s shared path helper.

## As built (part C)

- A file is in `This thread` when its last write falls in one of the thread's turns (`workedAt`, as in spec 1a) or the thread's edit tool named it. Paths alone would leave the view empty for agents that work with shell commands.
- The view comes right after `All changes`, one `v` away, and is made from the same read: `workingDiff` gives each file of `all` its `savedAt`, and `threadFiles` filters. The row for left-out untracked files is marked `more`.
- One empty state: `No uncommitted changes from this thread`.

## Implementation steps

1. [x] Add the file list, selection, navigation, and responsive layouts in `src/screens/DiffScreen.tsx`. Finish this as the first independently shippable part.
2. [ ] Pass the requesting call’s diff through `src/screens/MainScreen.tsx`. Add the preview and row budget in `src/components/ApprovalBar.tsx`, and verify the transcript can shrink around the bar and task strip.
3. [x] Wire `editedPaths` into `src/components/GitDiffPane.tsx` through the active thread prop. Add the pane view, scope async results, and mark untracked overflow in `src/workspace/gitdiff.ts`.
4. [ ] Update `web/content/docs/changes.mdx` and `web/content/docs/keybindings.mdx` alongside each part. Document bracket navigation, full patch review from an approval, and the scope of `This thread`.

## Tests

- `test/screens/DiffScreen.test.tsx` — At 80×24 and at 100 columns, check the list placement, per-file stats, default selection, click, bracket bounds, and a selected row beyond the compact list’s viewport. Update the existing long-line case to visit both files in both views. Cover single-file, empty, and malformed patches.
- `test/components/ApprovalBar.test.tsx` — At 80×24, cover a short patch, a long multi-file patch, a wrapped title, and long option labels. Check every option fits for a normal request, then use an oversized option list and verify that its last choice is reachable. Cover title paging, missing patches, and the existing questionnaire.
- `test/app.test.tsx` — Render an approval with Ctrl+G and the task strip visible at 80×24. Verify the parent shows a child’s patch when the child is asking, Ctrl+D opens that patch, and closing it leaves the request pending. Then exercise Enter, Esc, and mouse responses on the displayed request.
- `test/app.test.tsx` — Use the injected Git loader to test both cycle directions, exact matching of absolute tool-call paths to checkout-relative Git paths, a thread in a subfolder, and switching threads in the same checkout. Resolve an old load after a checkout switch and verify it never displays. Cover no matches, Git failure, and manual reload.
- `test/workspace/gitdiff.test.ts` — Cover the marker on the existing untracked-limit row. In the pane test, verify the marker produces a note without adding a selectable file.

## Acceptance criteria

- At 80×24, Ctrl+D lists the files and their stats. `[` / `]` and a click reach any file, and the selected patch opens at its top.
- At 80×24, a large approval patch leaves every normal option on screen, including beside Ctrl+G and above a full task strip. The user can open the complete patch and return to the same pending decision.
- Ctrl+G cycles to `This thread`, which displays only current uncommitted changes in checkout-relative files matched by that thread’s recorded edit calls. The pane explains the path match and shared authorship.
- The existing diff shortcuts, approval responses, and Git views remain usable with saved threads. The new review actions write no checkout data.

## Open questions

None.
