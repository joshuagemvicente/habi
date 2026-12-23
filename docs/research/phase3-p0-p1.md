# Phase 3/4 P0 and P1: research and execution plan

Researcher: Codex. Executor: Claude Opus 5.6, medium effort.
Baseline: origin/main 6e90cc0, 2026-12-23. Branch feat/phase3-p0-p1.
Original audit: /Users/gem/.claude/plans/audit-both-phase-3-piped-quill.md.
This document supersedes the audit's implementation details, not its scope.

## Evidence and design decisions

Repository inspection confirms: service-client.ts discards send/queue/steer acknowledgements; Composer.tsx clears text AND attachments synchronously after boolean acceptance; app.tsx owns plain-text draft refs. service.ts already caches command receipts, but in memory. A disconnect therefore does NOT establish whether the command executed. Restoring every disconnected command as unsent would invite duplicates.

1. Preserve input and explain failures near their source, with a recovery action. NN/G explicitly recommends preserving original input and actionable, understandable errors: https://www.nngroup.com/articles/error-messages-scoring-rubric/ . Our decision: retain text, attachments, thread identity and newer typing; no focus stealing or repeated modal disconnect notices.
2. Distinguish acknowledgement loss from rejection. Stable caller request IDs enable deduplication, but retries need an explicit contract and receipt lifetime: https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/ . Our decision: no automatic replay of side-effectful prompts across reconnect/service restart. Reconcile available receipts/history; otherwise label delivery unknown and let the user recover/retry deliberately. Do not claim exactly-once delivery.
3. Show progress and completion accurately: https://www.nngroup.com/articles/visibility-system-status/ . Our decision: compact persistent connection status, source-local errors and loading/error/empty states for session/provider controls; confirmations only when a running turn would be interrupted.
4. Bun bounds received WebSocket messages after decompression and closes oversize messages with 1009: https://bun.sh/reference/bun/WebSocketHandler/maxPayloadLength . Backpressure is separate: https://bun.sh/docs/runtime/http/websockets . Our decision: explicit bounded limits plus client preflight of encoded UTF-8 bytes, including base64 expansion; never fix oversized undo by making limits unlimited. Verify against the repository-pinned runtime/types, since online docs describe newer Bun too.
5. Modern MCP removed JSON-RPC batching: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-06-18/changelog.mdx . Streamable HTTP specifies individual messages: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports . Our decision: confirm supported MCP versions, then reject arrays before SDK dispatch, with zero tool execution; do not generalize this to all JSON-RPC endpoints.
6. Signal 0 establishes existence, not process identity: https://nodejs.org/api/process.html#processkillpid-signal . Our decision: verify service identity, fail closed when unverifiable, bound waits, and never delete another newly started service's info/socket. Command-line checks reduce risk but are not a race-free identity proof; prefer existing socket identity plus revalidation. No broad new Windows support claim.

## P0 acceptance criteria and UX

### 1. Reliable prompt submission

Cover send, queue, steer and queued-message take/send-now paths. Track each submission by command ID and originating client/thread, with text AND attachments. Distinguish disconnected/unsynced refusal, pending, explicit rejection, confirmed acceptance and unknown outcome. Check transport send exceptions as well as asynchronous disconnect.

- While disconnected or not synced, typing and editing work; submission stays in the composer. Example: “Reconnecting… Your draft is safe.”
- Explicit rejection: preserve/restore the submitted entry. Example: “Message was not sent. This thread is busy.”
- Unknown delivery: “Connection lost before confirmation. Check the conversation before retrying.” Reconcile after snapshot where possible; never silently duplicate.
- Restoration must not overwrite newer typing or another thread's draft, lose attachments, or restore an already accepted submission twice. If the composer has new content, retain the older entry separately with a recovery action using an existing suitable UI pattern. Do not silently concatenate prompts.
- Avoid repeated Enter duplicating the same pending operation; let users continue typing the next draft.
- Regression tests: down and unsynced links, explicit rejection, two clients race, disconnect before/after acceptance, reconnect to same/new service, attachments, switching threads, newer typing, and queue/steer failures.

### 2. Agent control owned by the service

The service owns running agents, restarts, session listing and instance lifecycle. Route controls through typed service requests/responses with bounded failure handling. Keep credentials on established auth/keychain paths; never include keys in protocol receipts/logs. Add/remove configured instances without leaking their processes or invalidating unrelated busy agents; define safe deletion of an in-use instance.

Resolve executables and install path hints at actual process start, not only factory creation. Test installation after daemon startup and restart after an account change. Restart while busy must name the provider and warn the current turn will stop; idle restarts need no extra confirmation. Defer-until-next-start must remain accurate. Session picker shows loading, empty and retryable error states, and must not create a TUI-local adapter. Ignore stale results after closing/switching dialogs.

Use a protocol version bump if compatibility cannot be maintained; old/new peers need a clear upgrade/restart error, no reconnect loop and no silent unsupported command success. Service metadata must update all attached clients. Test two clients, dynamic instance add/remove, provider restart/error, session listing success/error and /resume then quit with no client-owned adapter process remaining.

### 3. Open the requested folder

After initial sync, ensure the launch directory is registered once using canonical existing path policy. Open/select it for the requesting terminal without stealing another terminal's selection. Test two simultaneous clients and duplicate/symlink paths; missing/invalid paths retain existing CLI validation. Do not select an unrelated project's conversation silently.

### 4. Bound payloads and minimize undo

Undo sends only intended domain data and does not restore unrelated settings or another terminal's edits. Design conflict behavior explicitly; avoid stale whole-state overwrites. Explicit bounded WebSocket frame and transport buffer limits, independent of attachment rules. Measure representative encoded payloads and document chosen numbers, including whether the cap is aggregate or per attachment. Account for server snapshots separately: a large history must not be rejected by an attachment-only client cap. Oversized input is rejected before composer clearing; explain actual size, allowed size and how to remove/reduce attachment, preserving text and files. Test exact boundaries, UTF-8/base64, reconnect, and undo after another client edits.

## P1 acceptance criteria

### 5. Safe lifecycle CLI

Verify PID/service-name/socket identity before signals; unrelated or unverifiable processes receive no signals. A stop timeout is nonzero; restart must not spawn when stop failed. Already stopped is an idempotent success. Cleanup only info/socket still belonging to the stopped instance. Test unrelated live PID in stale info, identity mismatch, timeout, already stopped, normal stop and concurrent replacement. Never test destructive signals against real unrelated user processes; use isolated controlled children or injected functions.

### 6. Reject MCP batches

Reject empty and nonempty arrays with HTTP 400 before dispatch; zero tool calls. Keep valid object requests, notifications and session admission behavior. Confirm negotiated MCP version expectations and test malformed primitive bodies as appropriate. Retain existing auth/Origin checks.

### 7. Session load lifecycle

openSession must release its active marker and notify idle scheduling on success AND rejection. Catch errors, surface a useful thread-local failure and avoid unhandled promises. Do not idle-exit while a load or prompt remains active. Test resolve/reject/cancel and quitting the last client mid-load.

### 8. Installer and doctor

ensure_bun progress goes to stderr so command substitution captures only the executable path. Verify with a stubbed downloader/install environment, not a real user install. Forward --service-name to doctor and test a non-default service. Preserve existing CLI output contracts.

### 9. Pi installation readiness

Readiness requires both pi and pi-acp. Verify official package/adapter instructions before editing install commands (links in src/agents/install.ts). Prefer the existing complete npm installation method as recommended where available; offer an explicit adapter step when Pi is already installed. Do not silently install extra packages or display a command different from the one executed. Test pi-only, adapter-only, both, neither, refreshed PATH and missing package manager. Preserve platform-specific choices; document untested Windows behavior.

## Execution and review gates

Start with failing behavioral regressions for each confirmed bug, then one focused commit per logical fix. Establish baseline failures before edits. Suggested order: prompt contract and recovery; service controls/protocol; folder launch; payload/undo; shutdown; MCP batches; load cleanup; installer/doctor; Pi readiness. Independent small fixes may precede larger work when practical, without multiple agents modifying shared files.

Reuse architecture and existing libraries. No broad refactor, new dependency, migration, registry removal, OpenCode deny-policy change, Phase 2/3 cleanup work or platform expansion. Do not change permission semantics outside this plan.

Run focused tests per fix, then required repository typecheck/full suite/format checks once integrated. Report baseline failures separately. Validate user-visible recovery and multi-client flows in isolated HABI_HOME; avoid paid-model calls without need. Live terminal/Windows/agent tests not run must be stated, not assumed.

Executor returns commits, changed behavior, evidence, limitations and deviations for Codex review. Do not push, merge, publish or open PRs under this task. If a central UX/reliability contract cannot be met, stop that dependent unit and report the specific tradeoff; continue independent units. Codex reviews against this plan before declaring completion.
