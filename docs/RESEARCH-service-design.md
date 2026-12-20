# Research: a background likha service, so many terminals show the same live threads

Date: 2026-12-20. Research only; no code is changed.

Goal (phase 3): open likha in terminal A, send a prompt, open likha in terminal B, and see the same thread
run live. Today each window owns its agents and its copy of the state. `loadState` (`src/state/db.ts:54`)
reads `~/.likha/likha.db` once, and each window saves its whole state, so the last write wins
(`docs/feedback.md` E1). A thread that runs in window A shows as ended in window B.

The fix that all three reference tools use: one long-lived process owns the agents, the database and the
state. Each terminal is a thin client.

Sources, read on 2026-12-20 (shallow clones):

- OpenCode `github.com/anomalyco/opencode` (the `sst/opencode` URL redirects), branch `dev`, commit
  `bbf8f4f`, version 2.6.6. Paths below are under `packages/`.
- T3 Code `github.com/pingdotgg/t3code`, commit `93dac0d`.
- tmux `github.com/tmux/tmux`, commit `edb37cc`.
- Bun: `node_modules/bun-types/docs` (bun-types 1.4.4) and probes with the installed Bun 1.4.3.

"Verified" means I read it in the source or ran it. "Inferred" means my reading, not a statement in the source.

## 1. OpenCode (`opencode serve` and the background service)

NOTE: OpenCode V2 has a new server. The V1 docs (`services/site/src/docs/v1/content/server.mdx`) describe
`opencode serve --port 4096`, an SSE stream at `/event` and `/global/event`, and an OpenAPI page at `/doc`.
V2 keeps the HTTP + SSE model and adds a managed background service. This section is about V2.

### Transport and typing (verified)

- HTTP for commands, Server-Sent Events (SSE) for push. The API is an Effect `HttpApi` in
  `protocol/src/groups/*.ts`. A script makes an OpenAPI file from it (`protocol/script/generate-openapi.ts`).
- Generated clients: a Promise client on `fetch` and an Effect client (`client/README.md`,
  `client/src/promise/generated/`, `client/src/effect/generated/`).
- One event stream: `GET /api/event` (`protocol/src/groups/event.ts:69-77`). The first event is
  `server.connected`. A `types` query filters the events.
- The stream is "Volatile by contract: a slow consumer overflows and fails the stream, and events during
  disconnection are missed" (`event.ts:77`). There are no sequence numbers and no replay.

### Event bus and slow clients (verified)

- `server/src/event-feed.ts`: each subscriber gets a `Queue.dropping` of 4,096 encoded frames
  (`SubscriberCapacity`, line 8). If the queue is full, the server removes that subscriber and fails its
  stream with `SubscriberOverflowError` (lines 66-70). Other clients do not wait.
- The event is encoded to JSON once and sent to all subscribers (lines 72-92).
- A heartbeat comment goes out every 15 seconds (`server/src/handlers/event.ts:28`).

### State, then live events (verified)

- The client opens the stream first. On `server.connected` it fetches the snapshot
  (`session.active()`). Events that arrive while the fetch runs win over the snapshot
  (`client/src/solid/data.ts:849-875`, comment "Lifecycle events received during hydration supersede the
  snapshot").
- On each reconnect the same `server.connected` event comes again, so the client fetches again
  (`client/src/shared-events.ts`, comment "server.connected always comes through so a filtered subscriber
  still sees reconnects and can resync").
- The client stops a stream that is quiet for too long and connects again with a delay
  (`client/src/solid/connection.ts:20-30, 150-185`).

### Attach or spawn, lifecycle and auth (verified)

- `opencode serve --service` runs the service. It writes a registration file at
  `$XDG_STATE_HOME/opencode/service.json` (`client/src/service-probe.ts:43-45`) with `id`, `version`,
  `url`, `pid` and a password, mode `0o600`, written to a temp file and renamed
  (`cli/src/services/service-registration.ts:41-46`).
- The singleton lock is the fixed TCP port: 127.0.0.1:0xC0DE (49374) for the normal channels
  (`cli/src/services/service-config.ts:69-80`). A second service that gets `EADDRINUSE` looks for the
  running one and exits (`cli/src/server-process.ts`, `addressInUse` and the retry loop).
- The client `ensure()` reads the registration file and calls `GET /api/info`. It checks that the `pid`
  and `version` match (`service-probe.ts:53-94`). The decision is `reuse`, `wait`, `replace` (version
  mismatch) or `fail` (`decide`, lines 22-32).
- If no service answers, the client spawns `opencode serve --service` with `detached: true`,
  `stdio: ["ignore","ignore","pipe"]` and `child.unref()` (`client/src/service-contender.ts:24-70`).
  It keeps at most two start attempts and backs off (`contenderPool`, lines 76-133).
- Each 5 s the service reads the registration file again. If another instance replaced it, it shuts
  down (`service-registration.ts:48-73`).
- Stop: `Service.stop` sends SIGTERM to the pid in the file (`client/src/promise/service.ts:103-156`).
  The service has 10 s to shut down (`client/src/service.ts:37-38`).
- I found no exit when the last client goes. The service runs until it is stopped (inferred: no idle
  timer in `cli/src` or `server/src`).
- Auth: HTTP basic, user `opencode`, a random 32-byte password (`server-process.ts`, `password`;
  `server/src/auth.ts`).

### Many clients, prompts and approvals (verified)

- All clients read the same bus, so every TUI and the web app see the same sessions.
- `POST /api/session/:id/prompt` takes an optional client `id`: "Sending the same ID again returns the
  original item instead of adding a second one, so retries are safe"
  (`protocol/src/groups/session.ts:384-390`). It returns when the message is queued, not when the turn ends.
- Approval: `POST /api/session/:sessionID/permission/:requestID/reply`
  (`protocol/src/groups/permission.ts:146`). The server keeps a `pending` map. A reply for an unknown or
  done request fails with `NotFoundError`; a good reply publishes `Permission.Event.Replied` to all
  clients and deletes the entry (`core/src/permission.ts:394-425`). So the first answer wins.

## 2. T3 Code (`apps/server` typed WebSocket RPC)

### Transport and typing (verified)

- One WebSocket at `GET /ws` (`apps/server/src/ws.ts:5076-5078`). It runs Effect RPC
  (`RpcServer.makeProtocolWithHttpEffectWebsocket`) with JSON framing (`RpcSerialization.layerJson`,
  `ws.ts:5156`).
- The contract is a package: `packages/contracts/src/rpc.ts`. Each method is `Rpc.make(name, {payload,
  success, error})` with Effect Schema types. A push channel is the same `Rpc.make` with `stream: true`
  (for example `rpc.ts:944-948`). Method names are in `WS_METHODS` (`rpc.ts:541`) and
  `ORCHESTRATION_V2_WS_METHODS` (`packages/contracts/src/orchestrationV2.ts:4444-4468`).
- So request/response and push use one socket. A "subscription" is a streaming RPC call, not a topic.
- Version gate: the URL carries the orchestration protocol version. A wrong version gets HTTP 426 with
  `orchestration_protocol_incompatible` (`ws.ts:5080-5090`; version 2 in
  `packages/contracts/src/environment.ts:15`).

### Event store, sequence numbers and catch-up (verified)

- The server is event-sourced. The `Orchestrator` writes domain events with a sequence number to an event
  store (`apps/server/src/orchestration-v2/EventStore.ts`, `EventSink.ts`) and builds projections from
  them (`ProjectionStore.ts`).
- `orchestration.subscribeThread` takes `{threadId, afterSequence?}`
  (`orchestrationV2.ts:4757-4777`). The stream items are `snapshot {snapshotSequence, projection}`,
  `event {sequence, event}`, `synchronized`, and text deltas (`orchestrationV2.ts:4927-4955`).
  `subscribeShell` does the same for the sidebar list (`orchestrationV2.ts:4608-4636`).
- Resume rule: with `afterSequence`, the server replays the missed events, then the live tail. If the gap
  is more than 128 events or 1 MiB, or the cursor is ahead of the server, it sends one new snapshot
  (`decideThreadResume`, `ThreadStream.ts:33-35, 130-149`; `ws.ts:1557-1600`). A `synchronized` marker
  tells the client that catch-up is done (`ws.ts`, "The marker shares the initial chunk").
- The client keeps the last sequence and sends it on reconnect (`packages/client-runtime/src/state/
  environmentThreads.ts:406-410, 1853`).

### Many tabs (verified, with one inference)

- Each tab opens its own socket and its own `subscribeShell` and `subscribeThread` streams. All streams
  read the same event store, so all tabs show the same state. Inferred: there is no tab-to-tab channel;
  the server is the only source of truth.

### Commands, approvals, backpressure (verified)

- Writes go through `orchestration.dispatchCommand`. Each command has a client `commandId`. The server
  keeps a receipt (`CommandReceiptStore.ts`: `commandId`, `status` accepted/rejected, `resultSequence`).
  A repeated `commandId` replays the result and does not run again (`replayCommandReceipt`,
  `Orchestrator.ts:19225-19260`).
- An approval answer is the command `runtime-request.respond {commandId, threadId, requestId, decision}`
  (`orchestrationV2.ts:4020-4030`). If the request is not `pending`, the server rejects the command
  ("Runtime request … is …", `Orchestrator.ts:13448-13452`). So only the first answer counts.
- Backpressure: stream chunks need a client `Ack`. The ack window is 1 to 4 chunks, set by the
  `ackWindow` URL parameter (`packages/shared/src/socketFrameParts.ts:7-14, 21-25`;
  `withOutputWindow`, `apps/server/src/terminal/OutputProtocol.ts:75`).
- Heartbeat: the server writes `{"_tag":"Pong"}` after 20 s with no output
  (`apps/server/src/socketHeartbeat.ts:8-11`).

### Lifecycle and auth (verified)

- Singleton lock: an open `BEGIN EXCLUSIVE` transaction on `server-owner.sqlite`. "The OS releases it when
  the process exits, even on SIGKILL" (`apps/server/src/serverOwnership.ts:221-256`). A second server gets
  `SQLITE_BUSY` and exits with `ServerAlreadyRunningError`.
- Auth: the upgrade needs a session; a WebSocket ticket travels in the query (`wsTicket`), because "WebSocket
  clients cannot set headers" (`apps/server/src/auth/EnvironmentAuth.ts:1657-1674`). Pairing, DPoP and
  scopes per RPC (`RpcAuthorization.ts`) exist because T3 Code serves remote browsers.

## 3. tmux (client-server model)

All verified in the tmux source.

- Socket path: `$TMUX_TMPDIR` or `/tmp`, then `tmux-<uid>/<label>`, label `default` (`tmux.h:94`;
  `make_label`, `tmux.c:228-292`).
- The directory is made with mode `0700`. tmux refuses it if the owner is not the user or if "other" has
  any bit (`TMUX_SOCK_PERM`, `tmux.h:97`; `tmux.c:270-285`, "has unsafe permissions").
- The socket is made under a umask that removes group and other bits (`server_create_socket`,
  `server.c:128-131`).
- Auto-start (`client_connect`, `client.c:105-180`):
  1. Try `connect()`.
  2. On `ECONNREFUSED` or `ENOENT`, take `flock(LOCK_EX)` on `<socket>.lock` (`client_get_lock`,
     `client.c:78-100`).
  3. Try `connect()` once more, because another client can start the server between the two steps.
  4. Still no server: `unlink()` the stale socket and call `server_start`, which forks and daemonizes
     (`proc_fork_and_daemon`, `proc.c:381-394`).
- Version check: each message header carries `PROTOCOL_VERSION` (8, `tmux-protocol.h:23`). A mismatch
  gets `MSG_VERSION` and the client prints "protocol version mismatch" and exits (`proc.c:140-152`,
  `client.c:680-690`).
- Exit: with `exit-empty` on (default) the server exits when no sessions are left; with
  `exit-unattached` it exits when no client is attached (`server_loop`, `server.c:283-320`).

## 4. State-sync patterns

| Pattern | What it is | Source |
|---|---|---|
| Single writer | One owner changes the state; others send it commands. | T3 `Orchestrator`; OpenCode bus. SQLite allows one writer at a time (https://sqlite.org/wal.html). |
| Event log + sequence | Each change is an event with a number that only goes up. | T3 `EventStore.ts`, `sequence` |
| Snapshot + deltas | A new client gets the state at sequence N, then events after N. | T3 `snapshot` then `event` items |
| Partial resync with a bounded backlog | Reconnect with the last offset; replay if it is in the backlog, else a full snapshot. | Redis `PSYNC` (https://redis.io/docs/latest/operate/oss_and_stack/management/replication/, "How Redis replication works"); T3 `decideThreadResume` |
| Subscribe first, then fetch | Open the stream before the snapshot, so no event falls in the gap; later events win. | OpenCode `data.ts:849-875` |
| Last-Event-ID | The SSE client sends the last `id` on reconnect. | WHATWG HTML §9.2.3-9.2.4 (https://html.spec.whatwg.org/multipage/server-sent-events.html). OpenCode V2 does not use it. |
| Idempotency key | The client makes the ID; a repeat returns the first result; a concurrent repeat gets a conflict. | IETF draft-ietf-httpapi-idempotency-key-header-09 §2.6-2.7; OpenCode prompt `id`; T3 `commandId` |
| Answer once | An approval is a pending item; the first answer resolves it; later answers fail; all clients get "resolved". | OpenCode `permission.ts:394-425`; T3 `Orchestrator.ts:13448` |
| Slow client | Bound the per-client buffer. Drop the client (it resyncs), or make it Ack. Never let it slow the others. | OpenCode `event-feed.ts:66-70`; T3 ack window; Bun `backpressureLimit` (section 5) |

NOTE: "drop the slow client and let it resync" is the simple choice. It needs a cheap resync, which a
sequence number gives.

## 5. Bun APIs for the design

| API | Status | Source |
|---|---|---|
| `Bun.serve({ unix: path })` | verified (docs and probe) | `docs/runtime/http/server.mdx:147-170` |
| `fetch(url, { unix })` | verified (docs and probe) | `docs/runtime/networking/fetch.mdx:229-235` |
| WebSocket server: `open/message/close/drain` | verified (docs) | `docs/runtime/http/websockets.mdx:45-65` |
| Pub/sub: `ws.subscribe(topic)`, `server.publish(topic, data)` | verified (docs and probe) | `websockets.mdx:208-261`. `ws.publish` skips the sender; `server.publish` sends to all. |
| `ws.send()` result: `-1` buffered with backpressure, `0` dropped, else bytes | verified (docs) | `websockets.mdx:318-328` |
| `drain` handler after `-1`; `backpressureLimit` (16 MB default) | verified (docs) | `websockets.mdx:326, 415` |
| `idleTimeout` 120 s default, automatic pings | verified (docs) | `websockets.mdx:387-398` |
| WebSocket client over a unix socket: `new WebSocket("ws+unix:///abs/path")` | verified by probe only | Bun 1.4.3 connected and got a `server.publish` message. Not in the docs. |
| WebSocket client `{ unix }` option | does not work | Probe: Bun sent the request over TCP to `localhost` ("Expected 101 status code"). |
| `Bun.spawn({ detached: true, stdio: ["ignore","ignore","ignore"] })` + `proc.unref()` | verified (types and docs) | `bun.d.ts:7738-7752` ("calls `setsid()`"); `docs/runtime/child-process.mdx:150-154` |
| bun:sqlite `BEGIN EXCLUSIVE` as a singleton lock | verified by probe | Second process: "database is locked". After `kill -9` of the owner, the next process got the lock. |

WARN: `ws+unix://` is not documented. Test it in CI on each Bun upgrade. Fallback: `Bun.connect({ unix })`
with newline-delimited JSON (NDJSON), or HTTP + SSE through `fetch({ unix })`.

WARN: `Bun.serve({ unix })` made the socket with mode `755` in the probe. Put it in a `0700` directory
(the tmux rule). Do not trust the socket file mode.

## 6. Comparison: OpenCode style (HTTP + SSE) vs T3 style (typed WebSocket RPC)

| Point | OpenCode style: HTTP + SSE | T3 style: typed WebSocket RPC |
|---|---|---|
| Fit with OpenTUI/Bun | Good. `fetch({unix})` and an SSE reader are documented. | Good. `Bun.serve` WebSocket + pub/sub are documented; the client over `ws+unix` is a probe result only. |
| Typing | OpenAPI + generated client. A build step. | One shared TypeScript union. likha has one repo and one language, so no generator is needed. |
| Reconnect / catch-up | Volatile stream; refetch the snapshot on each reconnect. | Sequence numbers; replay a small gap, else a snapshot. |
| Many clients | Bus fan-out; each client fetches its own state. | One event stream per subscription; same log for all. |
| Approvals | First reply wins; `Replied` event to all. | First `respond` wins; later ones rejected. Same result. |
| Command idempotency | Prompt `id`. | `commandId` on every command, with receipts. |
| Slow clients | Drop and fail the stream at 4,096 frames. | Ack window of 1-4 chunks. |
| Effort for likha | Medium: routes, a server, an SSE parser, plus snapshot endpoints. | Medium-low with a small hand-made protocol; high if we copy Effect RPC. |
| Debuggability | Best: `curl --unix-socket` works. | Fair: needs a WebSocket tool (for example `websocat`). |
| Remote clients later | Easy (HTTP). | Easy (WebSocket over TCP). |

NOTE: the real difference is not HTTP vs WebSocket. It is "refetch the state after each gap" (OpenCode)
vs "an ordered log with a cursor" (T3). likha sends streaming text, so a terminal that reconnects
during a long turn wants the cursor. The transport is a smaller choice.

## 7. Recommendation for likha

Library or scratch: scratch. Build it on `Bun.serve` (unix socket, WebSocket, pub/sub) and `bun:sqlite`.
Add no library. Effect RPC (T3) and the generated OpenAPI client (OpenCode) solve problems likha does not
have: many languages, remote browsers, schema migration across released clients.

The design: T3 semantics on a tmux lifecycle, with a small typed WebSocket protocol.

### 7.1 Protocol sketch (one TypeScript file, `src/protocol.ts`, shared by daemon and client)

- Frames are JSON, one per WebSocket message. Every frame has `v: 1`. The client sends its version in
  `hello`; a mismatch closes the socket with a clear message (the tmux rule).
- Client to daemon:
  - `hello { v, clientId }`
  - `subscribe { afterSeq? }`: all threads. likha state is small, so one stream for all threads is
    enough (inferred; T3 splits shell and thread streams because its data is large).
  - `command { commandId, cmd }`, where `cmd` is one of the domain `Action`s from `src/state/types.ts`
    (for example `user-message`, `queue-add`, `thread-rename`, `thread-delete`) or `respond
    { threadId, requestId, optionId, answer? }`, `cancel { threadId }`.
- Daemon to client:
  - `welcome { v, daemonId, pid }`
  - `snapshot { seq, state }`: the domain part of `AppState`.
  - `event { seq, action }`: one reducer action after the daemon applied it. `agent-events` batches stay
    as they are (`src/agents/types.ts` is plain data).
  - `synced`: catch-up is done.
  - `ack { commandId, ok, error? }`: `ok: false` for "approval already answered", "thread is gone".
- Rules:
  1. The daemon is the single writer. It runs the reducer, gives each action a `seq`, saves to SQLite,
     then publishes the event on one topic.
  2. The client applies events with `seq` = last + 1. A gap, or a reconnect, sends `subscribe
     { afterSeq }`. The daemon keeps the last N events in memory (a ring); if `afterSeq` is in the ring it
     replays, else it sends a snapshot (the Redis/T3 rule).
  3. `commandId` is made by the client (`crypto.randomUUID()`). The daemon keeps recent IDs; a repeat gets
     the first `ack` and does not run again. So one Enter is one prompt, also after a reconnect.
  4. An approval is answered once: the daemon checks that `thread.approval?.id === requestId`, then
     clears it and publishes `approval-resolved`. A second terminal gets `ack { ok: false }` and has
     already seen the event.
  5. Slow client: if `ws.send` returns `0`, or the buffer passes a limit, the daemon closes that socket.
     The client reconnects with `afterSeq`.

### 7.2 Daemon lifecycle

1. `likha` (the client) computes the socket path: `$XDG_RUNTIME_DIR/likha/sock`, else
   `/tmp/likha-<uid>/sock`. It makes the directory `0700` and checks the owner (tmux rule).
2. It tries `new WebSocket("ws+unix://…")`. If that connects, it sends `hello`.
3. If not, it takes the start lock, tries once more, then spawns `likha --daemon` with
   `Bun.spawn({ detached: true, stdio: ["ignore","ignore","ignore"] })` and `proc.unref()`, and polls the
   socket for up to about 5 s.
4. The daemon takes the singleton lock first: `BEGIN EXCLUSIVE` on `~/.likha/daemon.lock.sqlite` (T3
   rule; the OS frees it on a crash). It then unlinks a stale socket, listens, and writes
   `~/.likha/daemon.json { pid, version, socket }` with mode `0600`.
5. The daemon writes logs to `~/.likha/daemon.log`, because it has no terminal.
6. Exit: when no client is connected and no thread runs, it waits a grace time, then exits. On SIGTERM
   it cancels turns, saves, closes the DB (feedback E1 gap 1), and removes the socket.
7. `likha daemon stop|status|restart` for the user. A version mismatch on `hello` offers a restart.

### 7.3 What moves out of `src/state/store.tsx`

- To the daemon: the agents (`createAgent`, ACP child processes), the turn queue, `respond`, `cancel`,
  `delegate_task` child threads, `saveState` and `loadState`, and the domain reducer cases.
- Stays in the client: UI-only state and actions (`route`, `focus`, `focus-cycle`, `sidebar-move`,
  `sidebar-cursor`, `filter`, `sidebar-menu`, `queue-pick`, `thread-select`), the theme, and
  notifications. Each terminal keeps its own selection and cursor.
- `store.tsx` keeps one `dispatch`. A UI action goes to the local reducer. A domain action becomes a
  `command` frame. Events from the daemon run the same reducer, so the reducer code is shared (inferred:
  `src/state/reducer.ts` is pure and can run in both processes).
- `thread.status` "running" is real again in every client, so the "load as cancelled" rule in
  `loadState` applies only when the daemon itself starts.

TEST: two clients send the same `commandId`; the daemon runs it once.
TEST: two clients answer one approval; one gets `ok: true`, one gets `ok: false`.
TEST: a client misses 10 events, reconnects with `afterSeq`, and gets only those 10.
TEST: kill -9 the daemon; the next `likha` starts a new one and gets the lock.

## 8. Open decisions for the user

TODO: [phase 3] Transport.
  - A. WebSocket over a unix socket (`ws+unix://`) — recommended; one socket for commands and push.
    Risk: undocumented in Bun.
  - B. HTTP + SSE over the unix socket (`fetch({unix})`), OpenCode style — documented and easy to
    `curl`; two channels.
  - C. Raw `Bun.listen({unix})` + NDJSON — no HTTP at all; we write the framing.

TODO: [phase 3] Catch-up model.
  - A. Sequence numbers + in-memory ring + snapshot fallback (T3) — recommended.
  - B. Snapshot on each connect, no sequence (OpenCode) — simpler; a reconnect during streaming resends
    the whole state.
  - C. A persistent event log in SQLite (T3 `EventStore`) — survives a daemon restart; more work.

TODO: [phase 3] Daemon exit.
  - A. Exit after a grace time when no client is connected and no turn runs — recommended.
  - B. Run until `likha daemon stop` (OpenCode).
  - C. Exit when the last client goes, even if a turn runs — this kills the "close the terminal, come
    back later" case.

TODO: [phase 3] Daemon start.
  - A. Auto-spawn from the first `likha` (tmux, OpenCode) — recommended.
  - B. Also offer a launchd/systemd unit (T3 `t3 service install`) — later.

TODO: [phase 3] Scope of one daemon: one per user (all projects), or one per project folder. One per user
matches the shared `~/.likha/likha.db` today.

TODO: [phase 3] Auth on the socket: trust the `0700` directory only (tmux), or also a token from
`daemon.json` (OpenCode). A token matters only if a TCP listener comes later.

TODO: [phase 3] Standalone fallback: keep today's in-process mode behind a flag (OpenCode has
`--standalone`) for debugging and tests, or remove it.

WARN: Not verified: OpenCode's TUI code path from start to `ensure()` (I read `server-connection.ts`, not
the TUI entry). T3's exact multi-tab behaviour in the browser (inferred from the server code). Bun
`ws+unix://` on Linux (probed on macOS only).
