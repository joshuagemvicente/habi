# likha transcript design

Written 2026-12-16. The transcript is the pane that shows one thread's conversation: your prompts,
the agent's replies, its thinking, its tool calls and their output. This document compares how
other coding-agent UIs lay that out, then fixes likha's design. `docs/SPEC-phase1.md` sections 6,
7, 8 and 10 are updated to match; if the two disagree, the spec wins.

Status: **approved and built 2026-12-16** (the look, on sample data in `src/state/seed.ts`); for thinking, tool calls, fold keys and the diff preview; section 6
lists what is still open.

## 1. What the reference tools do

| | OpenCode (TUI, OpenTUI like us) | T3 Code (desktop / web GUI) | Claude Code CLI |
|---|---|---|---|
| Your prompt | Left border in the agent's colour, raised background, 1 row padding, 2 columns indent. No name, no time. Attachments as `file` / `dir` badges, images inline. | Own row component; attachments split into images, files, video; images above the text. | `>` prefix, dimmed block. |
| Agent reply | No frame; text indented 3 columns. Streams as markdown until the message completes. | Row headed with the app name, markdown, streams in place. | `⏺` bullet before the text. |
| End of a turn | Footer: agent name, model, duration; `interrupted` when cancelled. Parts hidden as the width shrinks. | Separate "Working… / elapsed" row while active. | Spinner line with elapsed time and tokens while active. |
| Thinking | Muted block with a "Thinking" spinner; when done "Thought" plus its duration; can collapse to one summary line. | "Thinking" activity rows. | "Thinking…" line, collapsed by default. |
| Tool call | One inline row: spinner while running, then icon + summary. Waiting for permission in warning colour, failure in error colour, denied struck through. Read shows the path, grep and glob the pattern and match count. | Grouped "work log": consecutive tool entries fold into one summary row that expands. | `⏺ Read(path)` row, result on the next line under `⎿`. |
| Command output | Command with working folder, spinner, output below; folded to 10 lines (tail kept, "earlier lines omitted"), expandable. | Inside the work group. | Last lines shown, `… +N lines` with a key to expand. |
| Edit | Raised block with an inline diff: line numbers, syntax colours, added / removed backgrounds; unified or split chosen by width. | Changed-files tree and diff stats outside the timeline. | Diff shown under the edit row. |
| Approval | Tool row in warning colour while it waits; the question is in the prompt area. | Pending-approval row in the timeline, with the actions on it. | Question replaces the prompt. |
| Errors | Indented red `Error: …` line; failed tools red, click to expand the error. | — | Red text under the tool row. |

Sources: OpenCode `packages/tui/src/routes/session/index.tsx`, `message-parts.tsx`,
`util/collapse-tool-output.ts`; T3 Code `apps/web/src/components/chat/MessagesTimeline*.tsx`,
`TimelinePendingApprovalRow.tsx` (both read through DeepWiki on 2026-12-16).
WARN: the Claude Code column is from memory of using the CLI; it is closed source and was not
checked against code.

## 2. What likha takes, and why

1. **Your prompt has a left bar, the agent's reply has none** (OpenCode, Claude Code). The bar is
   a heavy `┃` in the accent colour, so the difference is a shape as well as a colour. No raised
   background: likha's look allows a fill only on the selected list row (spec section 9).
2. **The agent's reply is indented 2 columns, plain markdown** (all three). No name on every
   reply: the agent is already in the pane title.
3. **One footer line per turn**: status glyph, agent, duration, and `cancelled` or `error` when it
   did not end normally (OpenCode). While running it is the live turn timer (E-02).
4. **Thinking folds to one line**: `▸ Thought for 3s`; while it streams, `◐ Thinking 0:02` with
   its last line dim below (OpenCode, Claude Code).
5. **Every tool call is one row**: status glyph, kind word, target, result summary (OpenCode).
   Kind is a word, not only an icon, so it reads without colour.
6. **Output folds, keeping the tail** (OpenCode, Claude Code): command output shows its last 3
   lines and `… 12 more lines`; an edit shows at most 6 diff lines and `… F3 full diff`.
7. **A run of tool calls is one live row** (decided 2026-12-16; close to T3 Code's work log): two
   or more tool calls in a row show only the newest one, like a ticker: each new call replaces the
   row in place, and a count says how many came before, `▸ ✓ read  src/store.ts  84 lines  · 6
   calls`. Unfolding shows every call, one row each. The newest call's output preview (command
   tail, diff) stays under the row. A failed call in the run adds `· 1 failed` to the count, so it
   is never hidden without a trace.
8. **An approval is visible in the transcript too** (T3 Code): the waiting tool row says
   `◆ … waiting for approval`, so scrolling up never hides why the thread stopped. The choice
   itself stays in the approval bar (spec section 3).
9. **Images show inline** with a caption line; terminals without image support get a block-
   character picture (OpenTUI's `blocks` protocol), so there is no separate text-only fallback.
10. **Errors are one line, `✕ Error: …`** in the error colour, indented like the reply.

Not taken: agent and model name on every message (the title has it), a raised background on your
prompt (look rule above), a separate "Working…" row (the turn footer does this), struck-through
text for rejected calls (terminals draw strikethrough unevenly; the word `rejected` is used).

## 3. Blocks

Every message in the transcript is one block. Blocks are separated by one empty row, except that
consecutive tool rows stack without a gap. Every block but your prompt starts after a 2-column
gutter, where the block cursor `▶` shows; a tool row then has a 2-column fold column (`▸`, `▾` or
empty), so lone tool rows sit 2 columns right of a run's `▸`. Command output shows `… n earlier
lines` above its tail. The short forms apply when the transcript is narrower than 80 columns
(it is 78 at an 80-column terminal and 88 at 120). Long output and diff lines are cut, not
wrapped. A click anywhere on a foldable block folds it (on mouse-up, not after a drag, so selecting text does not fold); hover shades it. The mockups below predate the gutter.

| Block | First row | Below it | Folds |
|---|---|---|---|
| Your prompt | `┃ text` (wraps, bar on every row), time dim at the right (E-01) | — | no |
| Thinking | `▸ Thought for 3s` dim; streaming: `◐ Thinking 0:02` | expanded: the text, dim, indented | yes, folded by default |
| Agent reply | markdown, indented 2 | headings, lists, links, code blocks with syntax colours | no |
| Tool: read | `✓ read    src/settings/store.ts      84 lines` | — | no |
| Tool: search | `✓ search  "theme" in src/            6 matches` | — | no |
| Tool: run | `✓ run     bun test settings          exit 0 · 0:02` | last 3 output lines after `│` | yes, tail shown |
| Tool: edit | `✓ edit    src/settings/page.tsx  +12 −3` | up to 6 diff lines (`diff` element, line numbers) | yes, preview shown |
| Tool: other | `✓ fetch   https://…` or `✓ other   title` | output, if any, like run | yes |
| Tool run (2+ calls in a row) | `▸` + the newest call's row + `· 6 calls` (`· 1 failed` when one failed); replaced in place as calls arrive | its output preview; unfolded: every call, one row each | yes, folded by default |
| Image | `▣ image   screenshot.png · 1280×720` | the picture, at most 10 rows high, aspect kept | no |
| Error | `✕ Error: rate limited, try again in 20 s` | — | no |
| Turn footer | `✓ mock · 0:42` / `◐ mock · 0:14` / `✕ mock · cancelled after 0:05` | — | no |

Status glyphs on tool rows (spec `glyph`): `○` pending, `◐` running, `◆` waiting for approval,
`✓` done, `✕` failed, `⊘` rejected. Each also writes a word where the row has room (`waiting for
approval`, `failed`, `rejected`), so status never relies on colour alone.

Widths: the kind word takes 8 columns. The target fills the rest, with the summary after it. When
the row is too narrow, the target is shortened in the middle (`src/…/page.tsx`), never the
summary.

## 4. Mockups

### 120x32, an `edit` turn waiting for approval

```text#src/components/Transcript.tsx at 120x32
┌─ Threads ──────────────────┐┌─ add dark mode · mock · webshop · ◆ waiting 0:14 ──────────────────────────────────────┐
│ + New thread            ^N ││ ┃ add a dark mode toggle to the settings page and keep the                        14:02 │
│ ▾ ui work (2)              ││ ┃ choice after a restart                                                                │
│   ◆ add dark mode          ││                                                                                        │
│     webshop · mock         ││ ▸ Thought for 3s                                                                       │
│   ○ tidy readme •          ││                                                                                        │
│     likha · mock           ││   I'll add the toggle in two steps:                                                    │
│ ▾ Ungrouped (1)            ││                                                                                        │
│   ○ bump deps              ││   1. Add a `theme` field to the settings store                                         │
│     api · mock             ││   2. Render the toggle on the settings page                                            │
│                            ││                                                                                        │
│                            ││ ▸ ◆ edit    src/settings/page.tsx  +12 −3         waiting for approval · 4 calls       │
│                            ││     │ 41    <Section title="Look">                                                     │
│                            ││     │ 42  +   <Toggle label="Dark mode" value={theme === "dark"} />                    │
│                            ││     │ 43    </Section>                                                                 │
│                            ││     │ … F3 full diff                                                                   │
│                            ││                                                                                        │
│                            ││   ◆ mock · waiting for approval · 0:14                                                 │
│                            ││                                                                                        │
│                            ││                                                                                        │
│                            ││                                                                                        │
│                            ││                                                                                        │
│                            ││                                                                                        │
│                            ││                                                                                        │
│                            │└────────────────────────────────────────────────────────────────────────────────────────┘
│                            │┏━ ▸ ◆ Approval needed ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
│                            │┃ edit  src/settings/page.tsx  +12 −3                          F3 view diff · Esc reject ┃
│                            │┃ ▶ Allow once                                                                           ┃
│                            │┃   Always allow                                                                         ┃
│                            │┃   Reject                                                                               ┃
└────────────────────────────┘┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
 likha │ ^←→ pane · ^B threads · ^N new · F3 diff · Esc reject · F1 help                  ◐ 0 running · ◆ 1 waiting 
```

### 120x32, a finished turn with a code block, an image, a folded group, and a streaming reply

```text#src/components/Transcript.tsx at 120x32, scrolled
│ ┃ why does the header overflow on mobile? here is a screenshot                          14:10 │
│                                                                                              │
│ ▸ ✓ search  ".nav" in src/                         3 matches · 5 calls                       │
│                                                                                              │
│   ▣ image   header-mobile.png · 1170×2532                                                    │
│     ▗▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▖                                                                       │
│     ▐ (picture, ≤10 rows) ▌                                                                  │
│     ▝▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▘                                                                       │
│                                                                                              │
│   The nav uses a fixed width. Make it shrink:                                                │
│                                                                                              │
│     .nav {                                                                                   │
│       min-width: 0;                                                                          │
│       flex: 1 1 auto;                                                                        │
│     }                                                                                        │
│                                                                                              │
│   ✓ mock · 0:21                                                                              │
│                                                                                              │
│ ┃ apply it                                                                              14:11 │
│                                                                                              │
│ ◐ Thinking 0:02                                                                              │
│   checking which file defines .nav                                                           │
│                                                                                              │
│   ◐ mock · 0:03                                                                              │
```

The code block is drawn by `markdown` with syntax colours; the fences are hidden (`concealCode`).

### 80x24, the same waiting turn

```text#src/components/Transcript.tsx at 80x24
┌─ add dark mode · mock · webshop · ◆ waiting 0:14 ────────────────────────────┐
│ ┃ add a dark mode toggle to the settings page and keep                 14:02 │
│ ┃ the choice after a restart                                                 │
│                                                                              │
│ ▸ Thought for 3s                                                             │
│                                                                              │
│   I'll add the toggle in two steps:                                          │
│ ▸ ◆ edit    src/settings/page.tsx  +12 −3          waiting · 4 calls         │
│     │ 42  +   <Toggle label="Dark mode" value={theme === "dark"} />          │
│     │ … F3 full diff                                                         │
│   ◆ mock · waiting · 0:14                                                    │
│                                                                              │
│                                                                              │
│                                                                              │
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
┏━ ▸ ◆ Approval needed ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃ edit  src/settings/page.tsx  +12 −3                  F3 view diff · Esc reject ┃
┃ ▶ Allow once                                                                 ┃
┃   Always allow                                                               ┃
┃   Reject                                                                     ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
 likha │ ^B threads · ^N new · Esc reject · F1 help                      ◐ 0 · ◆ 1 
```

Under 90 columns: command output keeps 2 tail lines, a diff preview keeps 1 changed line, and long
words in the summary give way to the short form (`waiting` instead of `waiting for approval`).

### Folding with the keyboard and the mouse

When the transcript has focus, a block cursor `▶` marks one foldable block (thinking, run output,
edit preview, tool run); its first row gets `theme.bg.overlay`, the one allowed fill.

```text
▶ ▸ ✓ search  ".nav" in src/   3 matches · 5 calls     ← cursor here; Enter unfolds:
  ▾ ✓ read    src/components/Header.tsx   120 lines
    ✓ read    src/styles/nav.css          48 lines
    ✓ search  "min-width" in src/         2 matches
    ✓ read    src/styles/base.css         210 lines
    ✓ search  ".nav" in src/              3 matches
```

While a run streams, the folded row changes in place: `◐ read src/a.ts` becomes
`◐ search "x" in src/ · 2 calls`, then `◐ run bun test · 3 calls` with its output tail below.

| Key (both modes) | Action |
|---|---|
| `[` / `]` | Cursor to the previous / next foldable block (scrolls it into view) |
| Enter or Space | Fold / unfold the block under the cursor |
| F3 | Diff of the edit under the cursor, else the latest edit (spec 5.1) |
| Click on a block's first row | Fold / unfold it |

Fold state lives in the `Transcript` component, not in app state: it is a view choice, lost when
you switch threads, and needs no reducer action.

## 5. Mock scripts

The mock must produce every block so each one can be seen and tested in Phase 1:

| Prompt contains | Turn |
|---|---|
| `edit` | as today (spec 8), plus a thought, a `read` and a `search` before the edit |
| `run` | a `run` tool call with 15 output lines, exit 0, then a short reply |
| `image` | a reply with an image (a small PNG kept in `src/agents/fixtures/`) |
| `fail` | a few words, then `error` |
| `demo` | every block type in one turn, including a run of 5 tool calls; for manual checks |
| anything else | a thought, then a markdown reply with a heading, a list and a code block |

## 6. Decisions and open questions

Decided 2026-12-16:

1. **Thinking**: shown, folded by default.
2. **Tool calls**: a run of calls is one live row showing the newest call, replaced in place;
   it unfolds to every call (section 2, item 7).
3. **Fold keys**: `[` and `]` move the block cursor, Enter or Space folds; a click also folds.
4. **Diff preview**: up to 6 lines at 120 columns, 1 at 80, then `… F3 full diff`.

Still open (the proposal holds until you change it):

5. **Image height**: at most 10 rows. Smaller (6) so a screenshot never pushes the reply off screen?
6. **Times**: only on your prompts (proposal) or also on each turn footer?
