<p align="center">
  <a href="https://habicli.cc">
    <picture>
      <source srcset=".github/assets/logo-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset=".github/assets/logo-light.svg" media="(prefers-color-scheme: light)">
      <img src=".github/assets/logo-light.svg" alt="habi" width="210">
    </picture>
  </a>
</p>
<p align="center">All your coding agents in one terminal.</p>
<p align="center">
  <a href="https://github.com/joshuagemvicente/habi/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/joshuagemvicente/habi?style=flat-square" /></a>
  <a href="https://github.com/joshuagemvicente/habi/actions/workflows/ci.yml"><img alt="Build status" src="https://img.shields.io/github/actions/workflow/status/joshuagemvicente/habi/ci.yml?style=flat-square&branch=main" /></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/joshuagemvicente/habi?style=flat-square" /></a>
</p>

[![habi with four threads and the Git diff of one](.github/assets/screenshot.png)](https://habicli.cc)

---

### Installation

```bash
curl -fsSL https://habicli.cc/install.sh | bash
```

Then run `habi` in your project and press `Ctrl+N` to start a thread.

habi runs on macOS and Linux. It uses [Bun](https://bun.sh) and installs it if it is missing. To update, run `habi update`. For other ways to install, betas and removal, see the [installation guide](https://habicli.cc/docs/installation).

> [!WARNING]
> habi is in early alpha, and agents change files in the folder you choose. Commit your work first. New threads ask before they run commands or change files; in Full access mode they do not.

### Agents

habi runs the agents that are installed on your computer, with your own accounts. If one is missing, habi can install it for you.

- [**Claude Code**](https://habicli.cc/docs/claude-code)
- [**Codex**](https://habicli.cc/docs/codex)
- [**Antigravity**](https://habicli.cc/docs/antigravity)
- [**Gemini CLI**](https://habicli.cc/docs/gemini-cli)
- [**OpenCode**](https://habicli.cc/docs/opencode)
- [**Pi**](https://habicli.cc/docs/pi)

### Features

- **Threads that keep running.** Close the terminal and the agent goes on. Open a second one to watch the same thread.
- **Switch agents in a thread.** Press `Ctrl+L`, and the next agent gets the conversation so far.
- **Agents that work together.** One agent can give a task to another, in a thread that you can follow.
- **Worktrees.** Give a thread its own branch and folder, so parallel work stays apart.
- **Review.** Press `Ctrl+D` for one edit. Press `Ctrl+G` to accept or reject what the agents changed, block by block, and to see all changes in the project.
- **You decide.** Choose for each thread what the agent may do without asking.

### Documentation

For keys, settings and everything else, [**head over to our docs**](https://habicli.cc/docs).

### Contributing

Bug reports and pull requests are welcome. Please read the [contributing guide](./CONTRIBUTING.md) first.

---

[MIT](LICENSE) · Inspired by T3 Code, Orca and OpenCode · Built with [OpenTUI](https://github.com/anomalyco/opentui)

habi is an independent project, not affiliated with or endorsed by Anthropic, OpenAI or Google. Check that your use of each agent follows the terms of your account.
