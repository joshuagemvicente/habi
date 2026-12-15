likha is a TUI orchestrator for your agents built from scratch, with a T3Code UI/Orca UI 

Tech Stack:
- Bun
- OpenTUI (React bindings)

## Run

```bash
bun install
bun dev        # run with file watching
bun test       # UI test with the OpenTUI test renderer
bun check      # typecheck
```

## Folder guide

```
src/
  index.tsx        starts the app: creates the renderer, renders <App />
  app.tsx          state, global keys (Tab, Ctrl+L, Ctrl+C) and the size check
  theme.ts         every colour, for dark and light terminals
  screens/         whole screens; they only arrange components (MainScreen)
  components/      UI pieces; props in, JSX out (Pane, Sidebar, Transcript, Composer, StatusBar)
  hooks/           reusable React hooks (useTheme)
  state/           data shapes and sample data (types.ts, seed.ts)
  agents/          coding agents likha drives (types now; real ones from Phase 2)
docs/
  PLAN.md          the overall plan, phases and backlog
  SPEC-phase1.md   what Phase 1 builds, step by step
```

Rules of thumb:

- `.tsx` only for files with JSX; everything else is `.ts`.
- Types live once, in `state/types.ts` or `agents/types.ts`, and are imported everywhere else.
- Components never use hex colours: call `useTheme()`.
- Components never hold app data: the screen or `app.tsx` passes it in as props.
- Tests sit next to the file they test (`app.test.tsx`).
