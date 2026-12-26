# Contributing to habi

Bug reports and pull requests are welcome. For a larger change, open an issue first, so we can agree on it before you write it.

Before you open a pull request, run `bun test` and `bun check`.

## Development

```bash
bun install    # install the dependencies
bun dev        # run, and restart when a file changes
bun test       # run tests offline (uses test fixtures)
bun check      # type check
bun src/index.tsx   # run once from the repository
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

## Specs

We write specs in `docs/specs/` for concrete iterations rather than numbered phase plans. Once an iteration is implemented, verified and accepted, we update the lasting documentation and remove its spec. Git history keeps the decisions. The [workspace guide](docs/workspaces.md) explains worktrees and Git for maintainers.

## Releases

Versions follow [semver](https://semver.org): `v0.2.0` adds features, `v0.1.1` only fixes. Merging alone releases nothing.

1. Raise `version` in `package.json` and merge it to `main`.
2. Create the release:

   ```bash
   gh release create v0.2.0 --target main --generate-notes --notes-start-tag v0.1.0
   ```

`--notes-start-tag` is the last version, so the notes skip the canaries. habi then offers the release to everyone. For a beta, use a version such as `0.6.0-beta.1` and add `--prerelease`: `habi update` does not offer those.

**Canary** is a nightly preview of `main`. The Canary workflow publishes it when `main` changed and its tests pass. To publish one now, run `gh workflow run canary.yml`. Only people who ran `habi update --canary` get it.
