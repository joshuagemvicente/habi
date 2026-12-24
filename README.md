# habi

Website: [habicli.cc](https://habicli.cc)

habi is a terminal orchestrator that runs your coding agents in threads, with a shared background service,
approvals, and cross-agent delegation in one place.

It starts the agents you already have installed and signed in to. Each agent owns the model, the tools
and the login. habi owns the threads, the approvals, the background service and the screen. It never
calls a model API itself.

## Status (Alpha)

habi is in early alpha. Expect missing features and breaking changes.

| Agent           | Status | Launch / ACP                                                 |
| --------------- | ------ | ------------------------------------------------------------ |
| Claude Code     | Works  | `claude-agent-acp` (pinned) → your `claude`                  |
| Codex           | Works  | `codex-acp` (pinned) → your `codex`                          |
| Antigravity CLI | Works  | `agy acp`                                                    |
| Pi              | Works  | `pi-acp` (`delegate_task` off; uses pi's own approval rules) |
| Gemini CLI      | Works  | `gemini --acp` (session load fallback; no effort option)     |
| OpenCode        | Works  | `opencode acp` (v2; subagents off, use `delegate_task`)      |

Current limits:

- Threads in one checkout change the same files; New Thread can make a separate worktree. Only a
  delegated edit task waits while another turn edits in its checkout.
- habi makes no worktrees of bare repositories or ones with submodules, and does not commit or push.
- Native Windows is not tested.

## Safety

**Agents work directly in the folder you select.** Commit your work before you start a thread.

New threads start in Supervised mode, where the agent asks before commands and file changes. In Full
access mode, the agent runs commands and edits files without asking. Use it only where you can afford
to lose the files.

## Requirements

- [Bun](https://bun.sh) 1.3.14 or newer
- A terminal of 80x24 or larger (works across Ghostty, iTerm2, Kitty, WezTerm, Alacritty, macOS Terminal,
  Warp, VS Code, Windows Terminal, tmux and Zellij, with automatic fallbacks for missing terminal features)
- At least one supported coding agent CLI installed (missing agents are hidden from pickers and can be
  installed from inside habi with confirmation)
- Sign in to an agent with `/connect` (or `/login`), or with the agent's own CLI (`claude auth login`,
  `codex login`, `agy login`, etc.)

## Quick start

Install with the shell installer (macOS / Linux):

```bash
curl -fsSL https://habicli.cc/install.sh | bash
```

To update, run `habi update`. `habi --version` shows what you have. While it is open, habi checks for a newer
version at most once an hour and shows a notice in the status bar; turn that off with "Check for updates" in
Settings (`updateCheck`).

Versions follow [semver](https://semver.org): `v0.2.0` adds features, `v0.1.1` only fixes. To release one, raise
`version` in `package.json`, merge it to `main`, then run
`gh release create v0.2.0 --target main --generate-notes`. habi then offers it to everyone. Merging alone does
not.

To uninstall later (pass `--purge` to also delete `~/.habi`):

```bash
curl -fsSL https://habicli.cc/uninstall.sh | bash
```

Or install directly from a local git clone:

```bash
bun install
bun add -g .
```

If your shell does not find `habi`, add the bin directory to your `PATH` (`~/.local/bin` for `install.sh`, or `~/.bun/bin` for `bun add -g .`):

```bash
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH"
```

Now run `habi` from any project directory:

```bash
habi                         # start habi in the current directory
habi /path/to/project        # start habi in a specific directory
habi --version               # show the habi version
habi --help                  # show CLI usage
habi update                  # install the newest version
habi doctor                  # inspect terminal capabilities, fallbacks, agents and service state
habi service status          # check the background service (pid, protocol version, socket path)
habi service stop            # stop the background service cleanly
habi service restart         # restart the background service
```

_(You can also run directly from the repo without linking via `bun src/index.tsx`.)_

Start your first thread:

1. Press `Ctrl+N` (or press `i` on the welcome screen if no agent CLI is installed yet).
2. Pick your project: `↓` and `↑` highlight a folder, `→` goes into it, and `Enter` opens it. You can
   also type the path directly.
3. Send a prompt. Open habi in a second terminal to watch the same thread stream live.

## Keys

Press `?` (outside text inputs) or type `/help` to see every key. `Ctrl+K` opens the command palette:
type to find any action, then press `Enter`. Legacy function keys (`F1`–`F5`, `F12`) also continue to
work as aliases. Every rebindable action can be customized in `~/.habi/settings.json` under `"keybindings"`.

| Where       | Key / Command                       | Action                                                                                    |
| ----------- | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| Everywhere  | `Ctrl+K` (`⌘K`)                     | Command palette: search and run any action                                                |
|             | `Ctrl+N`                            | New thread                                                                                |
|             | `Ctrl+B`                            | Show or hide the thread sidebar                                                           |
|             | `Tab`, `Shift+Tab`                  | Go to the next or previous pane                                                           |
|             | `?` or `/help`                      | Keyboard shortcuts & multiplexer warnings                                                 |
|             | `Ctrl+,` or `/config` (`/settings`) | Settings                                                                                  |
|             | `/connect` (`/login`)               | Sign in or manage agent providers                                                         |
|             | `Ctrl+D` or `/diff`                 | Full diff of the edit at cursor, waiting approval, or latest (`[` `]` file)               |
|             | `Ctrl+G`                            | Project git diff pane (`[` `]` file, `n` `p` change, `r` reload)                          |
|             | `Ctrl+T`                            | Running subagents under the prompt (`↑` `↓` choose, `Enter` open, `x` stop, `X` stop all) |
|             | `/tasks`                            | Every subagent of every thread, running and ended (`Enter` open, `x` stop)                |
|             | `Ctrl+\` or `/logs`                 | Toggle debug log console                                                                  |
|             | `Ctrl+C`                            | Quit this terminal (press twice if an agent works in standalone mode)                     |
| Prompt      | `Enter`                             | Send; while the agent works, steer the turn or queue the prompt                           |
|             | `⌘/^Enter`, `Ctrl+X`                | While the agent works: the other of steer and queue (`Ctrl+X` works in any terminal)      |
|             | `Shift+Enter`, `Ctrl+J`             | New line                                                                                  |
|             | `Ctrl+P`, `Ctrl+O`                  | Permission mode, plan mode                                                                |
|             | `Ctrl+L` or `/model`                | Switch the thread's model or agent                                                        |
|             | `/`, `#`, `@`                       | After a space: built-in & agent commands, open pull requests, project files               |
|             | `Ctrl+V`                            | Attach clipboard image (macOS); dropped image files attach too                            |
|             | `Esc`                               | Cancel the running turn                                                                   |
| Approval    | `↑` `↓`, `j` `k`, then `Enter`      | Choose an answer; `Esc` rejects                                                           |
| Thread list | `a`, `m`, `r`, `x`                  | New group, move, rename, delete                                                           |
|             | `p`                                 | Pin the thread to the top of its group                                                    |
|             | `u`                                 | Undo a delete or a move, for 5 s                                                          |

The mouse works too. `Ctrl+click` opens a link in a reply (terminals without OSC 8 hyperlinks show URLs inline).

## What habi can do

- **Shared background service.** The first `habi` auto-starts a local Unix-socket service (`ws+unix://`)
  owned by your user (`0700` socket directory, no TCP port). Open a second terminal to watch the same
  thread live, close your terminal without killing a running turn, and let it auto-exit cleanly after the
  idle grace period (configurable via `serviceGraceSeconds`, default 60 s).
- **In-app agent installer.** Uninstalled agents are hidden from pickers and can be installed directly
  from the Welcome screen, New Thread, `/connect`, or `/config › Providers` (always previewing the exact
  command before confirmation, with live output and `Esc` abort).
- **Queue and steer.** Send while the agent works: habi steers the prompt into the running turn, or
  queues it for the next turn. `/config › Threads › Follow-up` chooses what `Enter` does, and `⌘/^Enter`
  (or `Ctrl+X` in any terminal) does the other.
- **Worktrees.** New Thread (`Ctrl+N`) starts in the current checkout, an existing worktree, or a new one
  on its own branch, after a review. `/workspace` shows a thread's checkout: fetch, switch branch, compare,
  open its pull request, move the thread, or remove a worktree that habi made. The branch always stays.
- **Attachments.** `Ctrl+V` attaches the clipboard's image (macOS). Dropped image files attach too.
  Pastes of 32 KiB or more become attachments rather than prompt text.
- **Questions.** When an agent asks a question with options, habi shows an interactive form.
- **Subagents & delegation.** Claude Code subagents show inline in their parent's transcript. Delegated
  tasks (`delegate_task` over ACP or tokenized local HTTP MCP) open in their own thread cards.
  Agents are told to use it before their own subagents or a shell command. It takes an agent, a model, an
  effort and an existing git worktree.
- **Switch agents.** `Ctrl+L` (or `/model`) lists installed agents' models, by agent and provider, with the
  ones used last on top; type to search. Picking another agent switches the thread and hands off the
  conversation summary on the next prompt.
- **Earlier sessions.** `/resume` lists earlier sessions of the folder (including sessions from the agent's
  own CLI) and opens them with full history via `session/resume` or `session/load`.
- **Themes, glyphs & density.** `/theme` switches between Auto (terminal dark/light) and 10 developer
  themes with live preview. `/config › General › Appearance` also configures `glyphs` (`unicode` / `ascii`),
  `density` (`comfortable` / `compact`), `thinking` fold state, and `reduceMotion`.
- **Terminal fallbacks & custom keybindings.** Reads OpenTUI `renderer.capabilities` to fall back cleanly
  when Kitty keyboard, OSC 8 hyperlinks, inline images, or desktop notifications (`notifyFallback`) are
  missing, and warns when `tmux`, `Zellij`, or `screen` captures an active keybinding.

## Permission modes

| Mode                 | What the agent may do                                       |
| -------------------- | ----------------------------------------------------------- |
| Supervised (default) | Asks before commands and file changes                       |
| Auto-accept edits    | Edits files without asking; asks before other actions       |
| Auto                 | The agent approves routine actions itself; others still ask |
| Full access          | Runs commands and edits files without asking                |

Plan mode is separate: the agent proposes a plan and changes no files. The agent enforces these modes,
not habi. Agents without permission modes (such as Pi) hide the mode picker and use their own approval rules.

## Your data

habi keeps its files in `~/.habi` (set `HABI_HOME` to use another folder):

- `habi.db`: your threads, groups and queued prompts.
- `settings.json`: your settings, including `keybindings`, `glyphs`, `density`, `notifyFallback`, and
  `serviceGraceSeconds`.
- `handoffs/`: what came before in a thread, for the next agent after a switch.
- `worktrees/`: the worktrees that habi made (set `worktreeRoot` in the settings for another folder).
- `service.log` & `service.json`: background service log and runtime metadata.

habi never reads, stores or sends an agent's login. Each agent keeps its own login. The only secret
that habi stores is a Claude API key, if you give one, in the system keychain.

## How it works

```
UI         src/app.tsx, screens/, dialogs/, components/   shows state, reads keymap & theme
State      src/state/                                     pure reducer, selectors, React store adapter
Core       src/core/                                      engine, v1 protocol, background service, client,
                                                          SQLite, settings, terminal capabilities, doctor
Workspace  src/workspace/                                 git diffs, files, projects, skills, PRs, images
Agents     src/agents/                                    Agent seam, ACP & HTTP MCP servers, installer,
                                                          transports, registry-driven providers
Process    claude-agent-acp, codex-acp, agy acp,          child processes owned by the background service
           pi-acp, gemini --acp
```

habi talks to agents behind one small interface, `Agent` in [`src/agents/types.ts`](src/agents/types.ts), so
both [ACP](https://agentclientprotocol.com) and future native SDK adapters emit the same events.

## Development

```bash
bun dev        # run, and restart when a file changes
bun test       # run tests offline (uses test fixtures)
bun check      # type check
```

```
src/
  index.tsx     entrypoint: loads production React, then main.tsx
  main.tsx      CLI commands (`doctor`, `service`, `--service`) or TUI client
  app.tsx       global keymap dispatch, screen routing, size check
  keys.ts       unified keymap, chord parser/matcher, conflict checks, multiplexer warnings
  theme.ts      palettes, semantic textStyle scale, unicode/ascii glyph sets
  core/         engine, v1 protocol, service core/server/client/CLI, SQLite, settings, terminal, doctor
  state/        data types, pure reducer, selectors, React store adapter
  workspace/    git diffs, file picker, projects, skills, PRs, images
  agents/       Agent interface, provider registry, installer, auth
    mcp/        transport-agnostic & tokenized local HTTP habi MCP servers
    transports/ shared process lifecycle and generalized ACP client/mapper
    providers/  one folder per harness (claude/, codex/, antigravity/, pi/, gemini/)
  screens/      whole screens; they arrange components
  dialogs/      floating modal overlays
  components/   UI pieces: props in, JSX out
  hooks/        theme/glyphs, keymap, syntax colours, and URL opening
test/           unit & integration tests mirroring src/, plus test/fixtures/
web/            habicli.cc homepage and docs, with its own dependencies (see web/README.md)
```

Rules of thumb:

- `.tsx` only for files with JSX; everything else is `.ts`.
- Types live once, in `state/types.ts` or `agents/types.ts`, and are imported everywhere else.
- Components never use hex colours or raw `TextAttributes`: use `useTheme()`, `useGlyphs()`, and `textStyle`.
- Components never hold app data: the screen or `app.tsx` passes it in as props.
- Tests mirror `src/` under `test/`, with shared fakes in `test/fixtures/`.

## Specs and documentation

The optional [Habi skill](skills/habi/SKILL.md) teaches agents to use Habi's task tools; see [Delegation](web/content/docs/delegation.mdx#install-the-habi-skill) for how to install it.

The v0.4 iteration is complete. See [Worktrees and branches](web/content/docs/worktrees.mdx), [Delegation](web/content/docs/delegation.mdx), and the maintainer [Workspace guide](docs/workspaces.md) for its behavior and limits.

We create specs for concrete iterations rather than maintaining numbered phase plans. Once an iteration is implemented, verified, and accepted, we update lasting documentation and remove the completed spec. Git history preserves the decisions.

## Contributing

Bug reports and pull requests are welcome. Run `bun test` and `bun check` before opening a pull request.

## Credits

The design takes ideas from T3 Code, Orca and OpenCode. The UI uses [OpenTUI](https://github.com/anomalyco/opentui).

## License

[MIT](LICENSE)

habi is an independent project. It is not affiliated with or endorsed by Anthropic, OpenAI, or Google. It
starts your own installed agent programs, and has no login of its own. Check that your use follows the
terms of your account.
