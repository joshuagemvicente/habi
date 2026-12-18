# likha

likha is a terminal app that runs your coding agents in threads, with approvals in one place.

It starts the agent you already have installed and signed in to. The agent owns the model, the tools
and the login. likha owns the threads, the approvals and the screen. It never calls a model API itself.

## Status

likha is in early development. Expect missing features and breaking changes.

| Agent | Status |
|---|---|
| Claude Code | Works |
| Mock (a scripted agent, for trying the UI at no cost) | Works |
| Codex, OpenCode | Planned |

Current limits:

- Threads are not saved. They are lost when you quit.
- Threads do not have their own git worktree yet. Two threads in one folder change the same files.
- Native Windows is not tested.

## Safety

**Agents work directly in the folder you select.** Commit your work before you start a thread.

New threads start in Supervised mode, where the agent asks before commands and file changes. In Full
access mode, the agent runs commands and edits files without asking. Use it only where you can afford
to lose the files.

## Requirements

- [Bun](https://bun.sh) 1.3.14 or newer
- A terminal of 80x24 or larger
- For Claude Code threads: [Claude Code](https://code.claude.com/docs) 2.1.327 or newer, signed in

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

| Where | Key | Action |
|---|---|---|
| Everywhere | `Ctrl+C` | Quit, and stop all agents |
| | `F2` | Open or close settings |
| | `F12` | Show or hide the log panel |
| Main screen | `Tab`, `Shift+Tab` | Go to the next or previous pane |
| | `Ctrl+B` | Go to the thread list |
| | `Ctrl+N` | New thread |
| | `Ctrl+P` | Change the permission mode |
| | `Ctrl+O` | Plan mode on or off |
| | `Esc` | Go back to the prompt; from the prompt, cancel the running turn |
| Prompt | `Enter` | Send |
| | `Shift+Enter`, `Ctrl+J` | New line |
| Approval | `↑` `↓`, then `Enter` | Choose an answer |
| | `Esc` | Reject |
| Transcript | `[` `]` | Go to the previous or next block that folds |
| | `Enter` | Fold or unfold it |
| Thread list | `↑` `↓` | Select a thread or group |
| | `Enter` | Open the thread, or fold the group |
| | `a` | Add a group |
| | `m` | Move the thread to a group |
| | `r`, `x` | Rename or delete the group; its threads are kept |

The mouse works too.

## Permission modes

| Mode | What the agent may do |
|---|---|
| Supervised (default) | Asks before commands and file changes |
| Auto-accept edits | Edits files without asking; asks before other actions |
| Auto | The agent approves routine actions itself; others still ask |
| Full access | Runs commands and edits files without asking |

Plan mode is separate: the agent proposes a plan and changes no files. The agent enforces these modes,
not likha. Some Claude Code settings and models do not allow every mode.

You can change the mode for new threads in settings (`F2`). likha saves settings in
`~/.config/likha/settings.json`.

## How it works

```
UI         src/app.tsx, screens/, components/   shows state, reads keys
State      src/state/                           one reducer holds all data
Agents     src/agents/                          turns agent messages into likha events
Process    claude-agent-acp → your claude       a child process, over stdin and stdout
```

likha talks to agents through [ACP](https://agentclientprotocol.com), the Agent Client Protocol. Each
agent implements one small interface, `Agent` in [`src/agents/types.ts`](src/agents/types.ts), and
reports the same events. The UI does not know which agent it shows.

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
  screens/      whole screens; they arrange components
  components/   UI pieces: props in, JSX out
  hooks/        theme and syntax colours
  state/        data types, reducer, store, settings, sample data
  agents/       the Agent interface, the ACP client, Claude Code, the mock
docs/           plan, specs and design notes
scripts/        a manual check of the Claude Code adapter
```

Rules of thumb:

- `.tsx` only for files with JSX; everything else is `.ts`.
- Types live once, in `state/types.ts` or `agents/types.ts`, and are imported everywhere else.
- Components never use hex colours: call `useTheme()`.
- Components never hold app data: the screen or `app.tsx` passes it in as props.
- Tests sit next to the file they test.

## Roadmap

- Phase 3: finish Claude Code: live checks and mode changes
- Phase 4: more agents, side by side
- Phase 5: a git worktree for each thread, and saved threads
- Phase 6: review real git diffs
- Phase 7: native adapters, where ACP is not enough
- V2: several agents in one thread: the thread's agent hands a task to another agent, such as Codex

[`docs/PLAN.md`](docs/PLAN.md) has the details.

## Contributing

Bug reports and small pull requests are welcome. Open an issue before you start large work, so we can
agree on the approach. Run `bun test` and `bun check` before you open a pull request.

## Credits

The design takes ideas from T3 Code, Orca and OpenCode. The UI uses [OpenTUI](https://github.com/anomalyco/opentui).

## License

[MIT](LICENSE)

likha is an independent project. It is not affiliated with or endorsed by Anthropic. It starts your own
`claude` program, and has no login of its own. Check that your use follows the terms of your account.
