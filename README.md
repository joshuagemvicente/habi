# likha

likha is a terminal app that runs your coding agents in threads, with approvals in one place.

It starts the agent you already have installed and signed in to. The agent owns the model, the tools
and the login. likha owns the threads, the approvals and the screen. It never calls a model API itself.

## Status

likha is in early development. Expect missing features and breaking changes.

| Agent | Status |
|---|---|
| Claude Code | Works |
| Codex | Works |
| Mock (a scripted agent, for trying the UI at no cost) | Works |
| OpenCode | Planned |

Current limits:

- Threads do not have their own git worktree yet. Two threads in one folder change the same files.
  Only a task that a thread gives to another agent waits while another turn edits in its folder.
- Some features are built and tested against a fake agent, and wait for a live check with the real
  agents: the question form, usage and limits, effort, `/resume` and the agent switch.
  [`docs/SPEC-phase2.md`](docs/SPEC-phase2.md) lists them.
- Native Windows is not tested.

## Safety

**Agents work directly in the folder you select.** Commit your work before you start a thread.

New threads start in Supervised mode, where the agent asks before commands and file changes. In Full
access mode, the agent runs commands and edits files without asking. Use it only where you can afford
to lose the files.

## Requirements

- [Bun](https://bun.sh) 1.3.14 or newer
- A terminal of 80x24 or larger
- For Claude Code threads: [Claude Code](https://code.claude.com/docs) 2.1.327 or newer
- For Codex threads: the `codex` program, 0.177 or newer
- Sign in to an agent with `F4`, or with the agent's own CLI (`claude auth login`, `codex login`)

## Quick start

likha is not on npm. Run it from source:

```bash
git clone https://github.com/joshuagemvicente/likha-orchestrator.git
cd likha-orchestrator
bun install
bun src/index.tsx
```

The threads you see at the start are samples. They use the mock agent, and their work is not real.

**Try it at no cost, with the mock agent:**

1. Press `Ctrl+N`.
2. Press `Tab` until **Agent** is highlighted, then press `→` to select **Mock**. You can also click it.
3. Press `Tab` to go back to the folder, then press `Enter`. The mock agent does not change files.
4. Send `demo`. Then try `edit` and `run` to see approvals, and `fail` to see an error.

**Then use Claude Code:**

1. Press `Ctrl+N`. Claude Code is already selected.
2. Find your project: `↓` and `↑` highlight a folder, `→` goes into it, and `Enter` opens it. You can
   also type the path.
3. Send a prompt. This uses your own Claude account.

## Keys

`F1` shows every key. `F5` opens the command palette: type to find an action, then press `Enter`.
The keys you need most:

| Where | Key | Action |
|---|---|---|
| Everywhere | `Ctrl+N` | New thread |
| | `Ctrl+B` | Show or hide the thread sidebar |
| | `Tab`, `Shift+Tab` | Go to the next or previous pane |
| | `F1`, `F2`, `F4`, `F5` | Help, settings, sign in, command palette |
| | `F3` | The diff of an edit |
| | `Ctrl+G` | The project's git diff in a pane at the right, each file whole (`[` `]` file, `n` `p` change, `r` reload) |
| | `Ctrl+C` | Quit and stop all agents (press it two times while an agent works) |
| Prompt | `Enter` | Send; while the agent works, steer the turn or queue the prompt |
| | `Shift+Enter`, `Ctrl+J` | New line |
| | `Ctrl+P`, `Ctrl+O` | Permission mode, plan mode |
| | `Ctrl+L` | The thread's model |
| | `/`, `#`, `@` | After a space: the agent's commands, open pull requests, project files |
| | `Esc` | Cancel the running turn |
| Approval | `↑` `↓`, then `Enter` | Choose an answer; `Esc` rejects |
| Thread list | `a`, `m`, `r`, `x` | New group, move, rename, delete |
| | `p` | Pin the thread to the top of its group |
| | `u` | Undo a delete or a move, for 5 s |

The mouse works too. `Ctrl+click` opens a link in a reply.

## What a thread can do

- **Queue and steer.** Send while the agent works: likha steers the prompt into the running turn, or
  queues it for the next turn. Settings (`F2` › Threads › Follow-up) choose which one `Enter` does.
  `↑` in an empty prompt picks a queued prompt.
- **Attachments.** `Ctrl+V` attaches the clipboard's image (macOS). A dropped image file attaches too.
  A paste of 32 KiB or more becomes an attachment, not prompt text.
- **Questions.** When the agent asks a question with options, likha shows a form.
- **Subagents.** A Claude Code subagent shows in its parent's transcript. A task that the agent gives to
  another agent opens from its card.
- **Switch agents.** `Ctrl+L` also lists the other agents' models. A pick from another agent switches
  the thread, and the next prompt gives the new agent a summary of the chat.
- **Earlier sessions.** `/resume` lists the agent's earlier sessions of the folder, also sessions from
  the agent's own CLI. A pick opens one in a new thread with its history.
- **Model and effort.** `Ctrl+L` (or `/model`) picks the model, and `/effort` the reasoning effort.
- **Themes.** `/theme` (or `F2` › General › Appearance) switches between Auto (terminal dark/light) and 10 curated developer themes (Catppuccin Mocha, Tokyo Night, Vesper, Gruvbox Dark, Dracula, Nord, Rosé Pine, Kanagawa, One Dark, Catppuccin Latte) with live preview.
- **Usage.** The composer's bottom border shows how full the context window is (`context 25% · 50k / 200k`), and the status bar shows the cost so far and the closest usage limit
  with its reset time, when the agent reports them.

## Permission modes

| Mode | What the agent may do |
|---|---|
| Supervised (default) | Asks before commands and file changes |
| Auto-accept edits | Edits files without asking; asks before other actions |
| Auto | The agent approves routine actions itself; others still ask |
| Full access | Runs commands and edits files without asking |

Plan mode is separate: the agent proposes a plan and changes no files. The agent enforces these modes,
not likha. Some Claude Code settings and models do not allow every mode.

You can change the mode for new threads in settings (`F2`).

## Your data

likha keeps its files in `~/.likha` (set `LIKHA_HOME` to use another folder):

- `likha.db`: your threads, groups and queued prompts. Threads come back when you start likha again,
  and a thread goes on in the same agent session.
- `settings.json`: your settings.

likha never reads, stores or sends an agent's login. Each agent keeps its own login. The only secret
that likha stores is a Claude API key, if you give one, in the system keychain.

## How it works

```
UI         src/app.tsx, screens/, dialogs/, components/   shows state, reads keys
State      src/state/                                     pure reducer, selectors, React store adapter
Core       src/core/                                      headless orchestrator engine, SQLite, settings
Workspace  src/workspace/                                 git diffs, files, projects, skills, images
Agents     src/agents/                                    Agent seam, MCP server, transports, providers
Process    claude-agent-acp → your claude                 child processes managed per transport/provider
           codex-acp → your codex
```

likha talks to agents behind one small interface, `Agent` in [`src/agents/types.ts`](src/agents/types.ts), so
both [ACP](https://agentclientprotocol.com) and future native SDK adapters emit the same events. The UI and
core engine do not know which harness or transport is running.

[`docs/PLAN.md`](docs/PLAN.md) has the full design and the reasons for it.

## Development

```bash
bun dev        # run, and restart when a file changes
bun test       # all tests; they do not need Claude Code
bun check      # type check
```

```
src/
  index.tsx     starts the app: renderer, settings, agents
  app.tsx       global keys, screen choice, size check
  theme.ts      every colour, for dark and light terminals
  core/         headless orchestrator engine, SQLite persistence, settings
  state/        data types, pure reducer, selectors, React store adapter
  workspace/    git diffs, file picker, projects, skills, PRs, images
  agents/       Agent interface, provider registry, and mock
    mcp/        transport-agnostic likha orchestration MCP server
    transports/ shared process lifecycle and ACP client/mapper
    providers/  one folder per harness (claude/, codex/, …)
  screens/      whole screens; they arrange components
  dialogs/      floating modal overlays
  components/   UI pieces: props in, JSX out
  hooks/        theme, syntax colours, and URL opening
docs/           plan, specs and design notes
scripts/        manual checks of the agent adapters and sign-in
```

Rules of thumb:

- `.tsx` only for files with JSX; everything else is `.ts`.
- Types live once, in `state/types.ts` or `agents/types.ts`, and are imported everywhere else.
- Components never use hex colours: call `useTheme()`.
- Components never hold app data: the screen or `app.tsx` passes it in as props.
- Tests sit next to the file they test.

## Roadmap

- Live checks of the features that wait for them (see Status)
- A git diff pane next to the transcript
- A git worktree for each thread
- More agents, such as OpenCode
- Native adapters, where ACP is not enough

[`docs/PLAN.md`](docs/PLAN.md) has the details.

## Contributing

Bug reports and small pull requests are welcome. Open an issue before you start large work, so we can
agree on the approach. Run `bun test` and `bun check` before you open a pull request.

## Credits

The design takes ideas from T3 Code, Orca and OpenCode. The UI uses [OpenTUI](https://github.com/anomalyco/opentui).

## License

[MIT](LICENSE)

likha is an independent project. It is not affiliated with or endorsed by Anthropic or OpenAI. It starts your own
`claude` and `codex` programs, and has no login of its own. Check that your use follows the terms of your account.
