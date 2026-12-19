# Review: ACP agent code (src/agents/acp*.ts)

Two reviews: Codex reviewed `acp-agent.ts` and its test, and Claude reviewed `acp.ts`.
No one has checked the findings against the code. Confirm each one before you fix it.

## Current state of the working tree

Each finding below says what was done (2026-12-19), with the commit.

- C1: fixed (see C1).
- X1, X2: fixed (see X1).
- X3: fixed (see X3).
- X5: fixed (see X5).
- C2: fixed (see C2).
- C3, C4: fixed, except one C4 point that is not a bug (see C4).
- X4: fixed (see X4).

## Codex's findings: src/agents/acp-agent.ts

### X1. High: quitting can leave a stuck adapter running (acp-agent.ts:353)
`dispose()` waits for `started` before it gets the child process to kill. If the adapter never answers `initialize`,
the kill step never runs. The store gives up after about 2 s, and the detached adapter and its children stay alive.
- Fix: keep a reference to the child and its process group from the moment it spawns. Let dispose kill it while init
  is still pending, and make pending startup reject.
- Test: a fixture that never answers `initialize`. Dispose must finish, and the process group must be gone.
- Confirmed (dispose took 5 s and left the group). Fixed together with X2: `current` holds the adapter from its spawn;
  dispose stops that group, and a startup ends when the adapter exits before it answers. Test: "X1: …".

### X2. High: an adapter crash leaves its children running (acp-agent.ts:117)
The exit handler clears `started` without killing the process group. A child that outlives its adapter can no longer
be found, and a new adapter can then run next to it.
- Fix: keep ownership of the process group until cleanup is done, and kill what's left of it when the adapter exits
  unexpectedly.
- Test: crash an adapter that has a child, then check the child is gone. A restart followed by dispose must leave no
  processes behind.
- Confirmed (the child lived on). Fixed: an unexpected exit stops the rest of the group (`stopGroup`). Test: "X2: …".

### X3. Medium: work and events continue after disposal (acp-agent.ts:350, :137)
`disposed` only blocks the final event. Notification handlers still call `turn.emit`, active turns are not marked
cancelled, a session setup still in progress can go on to send a prompt, and `prompt()` after dispose starts a new
process.
- Fix: refuse new work after dispose, mark existing turns cancelled, and block every emit during shutdown.
- Confirmed: a prompt after dispose started a new adapter. Fixed: `prompt()` after dispose does nothing, and each
  turn's emit drops events once dispose has begun (updates too). Not done: marking turns cancelled. Dispose closes
  the adapter's stdin at once, so a turn still in its setup cannot send its prompt anyway. Test: "X3: …".

### X4. Medium (security): tool permission outlives its session (acp-agent.ts:240, :341)
`withTools` only grows. Forgetting a session or restarting the adapter never removes its entry, so an MCP call that
names an old session ID still passes the admission check. Reusing a session with `tools: false` also doesn't remove
its earlier permission.
- Fix: tie permission to the live process and session. Remove it on forget and on exit, and either make a session's
  tool setting fixed or recreate the session when it changes.
- Test: an MCP call that uses an old, once-valid session ID.
- Confirmed: all three cases passed the admission check before the fix. Fixed: a session records whether it was
  declared the servers; it may call a tool only while it is prompted with tools; `forget`, a prompt without tools,
  and the process's exit take it out. Tests: the four X4 tests in `acp-agent.test.ts` (fake prompt `tools:as:<id>`).

### X5. Low: tests that depend on timing (acp-agent.test.ts:130, :291)
Fixed 300 ms sleeps, and a wall-clock limit on how long shutdown takes. Both can fail on a slow machine.
- Fix: have the fixture send a signal when it is ready, and wait for that instead of sleeping.
- Fixed: the three 300 ms sleeps before cancel, steer and dispose now wait for the turn's `session` event
  (`started()` in the test). Kept: the 2 s limits on dispose, because they test store.tsx's quit budget; and the
  sleep in the X3 test, which waits for a process that must not appear (slowness can only hide a failure there).

## Claude's findings: src/agents/acp.ts

### C1. Bug: Codex users are told to sign in to Claude (acp.ts, errorEvent, the -32000 case)
`errorEvent` turns error code -32000 into "Run `claude`, then /login". Codex uses the same path (`codex.ts` →
`createAcpAgent` → `errorEvent` at `acp-agent.ts:290`), so a Codex user who isn't signed in gets Claude's
instructions. The Codex CLI signs in with `codex login`. - Fixed: `AcpAgentOptions.signIn` (Codex: `codexSignIn`) goes into the -32000 message. Tests: `acp-map.test.ts`,
  `acp-agent.test.ts`. NOTE: the `signIn` line in `codex.ts` has no test; `createCodexAgent` exposes no options.

### C2. Misleading test file name (acp.test.ts)
It tests the ACP SDK itself, not `acp.ts`, and it imports `@agentclientprotocol/sdk` while `acp.ts` uses `/unstable`.
The tests for `acp.ts` are in `acp-map.test.ts`. Rename it, for example to `acp-sdk.test.ts`.
- Fixed: renamed to `acp-sdk.test.ts`; it now imports `/unstable`, as the code does.

### C3. Tool call content is only partly mapped (acp.ts:55-63)
Only the first diff is kept, so an edit to several files shows one of them. An update with no text content leaves
the old `output` in place.
- Fixed: every diff is kept, one patch per file. An update's `content` replaces the collection (ACP v1), so `output`
  and `diff` come from it alone. `unifiedDiff` now uses the `diff` package (9.0.0, already installed through OpenTUI
  and both adapters; now pinned): a real line diff with 3 lines of context, in place of the shortcut. The view part
  (one `<diff>` per file, because OpenTUI draws only a patch's first file) is in the F3 commit: the unfolded edit
  and the F3 diff screen show each file under its name.

### C4. Small issues
- :111: the image file extension comes from the MIME type as is, so `image/svg+xml` becomes `image.svg+xml`.
- :37, :47-52: ACP's `pending` maps to `running`, so the `"pending"` status in `ToolCall` is never produced.
- :75: `unifiedDiff` keeps `\r` from CRLF files. A new file gets the hunk header `-1,0`; diff tools use `-0,0`.
- :64: trailing whitespace.
- Fixed: the extension drops a `+suffix` (`svg`); CRLF and the new-file header come from the `diff` package
  (`stripTrailingCr`, `-0,0`); the whitespace is gone. `diffStat` and `diffPreview` parse the patch, so a removed
  line that starts with `--` counts, the `\ No newline` marker is no row, and a broken stored diff does not throw.
- Not a bug: `pending`. likha's `pending` means "waits for approval". `acp-agent.ts` sets it when a permission
  request arrives (`setStatus(…, "pending")`); ACP's own `pending` means "not started", which likha shows as running.

## Suggested order
C1 (half done) → X4 (security) → X1 + X2 together (both are about owning the process) → X3 → X5 → C2–C4.
Check with `bun test src/agents` and `bun check`.
