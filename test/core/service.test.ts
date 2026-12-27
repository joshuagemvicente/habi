import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { startingHost, type TaskState } from "../../src/agents/mcp/habi-server";
import { openDb, saveState } from "../../src/core/db";
import {
  PROTOCOL_VERSION,
  type DomainAction,
  type ServiceFrame,
} from "../../src/core/protocol";
import {
  createServiceCore,
  type ServiceCore,
  type ServicePeer,
} from "../../src/core/service";
import { createServiceClient } from "../../src/core/service-client";
import { defaultSettings } from "../../src/core/settings";
import { createFakeAgent } from "../fixtures/fake-agent";
import { manual } from "../fixtures/manual-agent";
import { makeRepo, tempDir } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";

const services: ServiceCore[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.stop()));
});

function makeService(
  extra: Partial<Parameters<typeof createServiceCore>[0]> = {},
) {
  const initialState = extra.initialState ?? sampleState();
  const agents = extra.agents ?? [
    createFakeAgent({ id: "fake", label: "Fake", tickMs: 5 }),
  ];
  const service = createServiceCore({ agents, initialState, ...extra });
  services.push(service);
  return { service, initialState, agents };
}

describe("Phase 3 Part A, Step 2: ServiceCore (in-memory link)", () => {
  test("two clients share sequenced events, and duplicate commandId executes only once", async () => {
    const { service, initialState } = makeService();
    const a = createServiceClient({
      link: service.connectInMemory({ serialize: true }),
      initialState,
      clientId: "term-a",
    });
    const b = createServiceClient({
      link: service.connectInMemory({ serialize: true }),
      initialState,
      clientId: "term-b",
    });

    expect(a.isSynced()).toBe(true);
    expect(b.isSynced()).toBe(true);

    const cmd = {
      type: "group-create" as const,
      id: "g-shared",
      name: "Backend",
    };
    const [ack1, ack2] = await Promise.all([
      a.sendCommand(cmd, "cmd-once-1"),
      b.sendCommand(cmd, "cmd-once-1"),
    ]);

    expect(ack1).toEqual({
      commandId: "cmd-once-1",
      ok: true,
      error: undefined,
    });
    expect(ack2).toEqual({
      commandId: "cmd-once-1",
      ok: true,
      error: undefined,
    });
    // Group was created exactly once across both clients and the service.
    expect(
      service.engine.getState().groups.filter((g) => g.id === "g-shared"),
    ).toHaveLength(1);
    expect(a.getState().groups.filter((g) => g.id === "g-shared")).toHaveLength(
      1,
    );
    expect(b.getState().groups.filter((g) => g.id === "g-shared")).toHaveLength(
      1,
    );
    expect(a.getLastSeq()).toBe(service.getSeq());
    expect(b.getLastSeq()).toBe(service.getSeq());

    a.detach();
    b.detach();
  });

  test("a sign-in change restarts the service's own agent, then opens the shown thread again", async () => {
    const log: string[] = [];
    const agent = {
      ...createFakeAgent({ id: "fake", label: "Fake", tickMs: 5 }),
      open: async () => void log.push("open"),
      restart: async () => void log.push("restart"),
    };
    const s = sampleState();
    const thread = {
      ...s.threads[0]!,
      agentId: "fake" as const,
      status: "idle" as const,
      approval: null,
    };
    const { service, initialState } = makeService({
      agents: [agent],
      initialState: { ...s, threads: [thread], activeThreadId: thread.id },
    });
    const client = createServiceClient({
      link: service.connectInMemory(),
      initialState,
    });
    log.length = 0; // the first open
    expect(await client.restartAgent("fake")).toBeUndefined();
    await Bun.sleep(5);
    expect(log).toEqual(["restart", "open"]);
    client.detach();
  });

  test("two clients answering the same approval: first succeeds, second gets ack ok: false", async () => {
    const { service, initialState } = makeService();
    const a = createServiceClient({
      link: service.connectInMemory(),
      initialState,
      clientId: "term-a",
    });
    const b = createServiceClient({
      link: service.connectInMemory(),
      initialState,
      clientId: "term-b",
    });

    const threadId = initialState.threads[0]!.id;
    // "run" triggers an approval request in createFakeAgent
    expect(a.send(threadId, "run bun test")).toBe(true);
    await service.engine.settled();
    await Bun.sleep(60);

    const approval = a
      .getState()
      .threads.find((t) => t.id === threadId)?.approval;
    expect(approval).not.toBeNull();
    expect(
      b.getState().threads.find((t) => t.id === threadId)?.approval?.id,
    ).toBe(approval!.id);

    const allowOption = approval!.options.find((o) => o.kind === "allow")!.id;
    const first = await a.sendCommand({
      type: "respond",
      threadId,
      requestId: approval!.id,
      optionId: allowOption,
    });
    const second = await b.sendCommand({
      type: "respond",
      threadId,
      requestId: approval!.id,
      optionId: allowOption,
    });

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(second.error).toContain("Approval");

    a.detach();
    b.detach();
  });

  test("catch-up: replays missed events inside the ring, falls back to snapshot after a ring gap", () => {
    const { service } = makeService({ maxRingEvents: 3 });

    // Generate 5 domain events via a raw peer
    const frames: ServiceFrame[] = [];
    const peer: ServicePeer = {
      send: (f) => (frames.push(f), true),
      close: () => {},
    };
    service.attachPeer(peer);
    for (let i = 1; i <= 5; i++) {
      service.handleFrame(peer, {
        v: PROTOCOL_VERSION,
        type: "command",
        commandId: `c-${i}`,
        cmd: { type: "group-create", id: `g-${i}`, name: `Group ${i}` },
      });
    }
    expect(service.getSeq()).toBe(5);
    expect(service.getRing().map((e) => e.seq)).toEqual([3, 4, 5]);

    // Client behind by 2 (afterSeq = 3) gets replay of seq 4 and 5 + synced (no snapshot)
    const replayFrames: ServiceFrame[] = [];
    const replayPeer: ServicePeer = {
      send: (f) => (replayFrames.push(f), true),
      close: () => {},
    };
    service.attachPeer(replayPeer);
    service.handleFrame(replayPeer, {
      v: PROTOCOL_VERSION,
      type: "subscribe",
      afterSeq: 3,
    });
    expect(replayFrames.map((f) => f.type)).toEqual([
      "event",
      "event",
      "synced",
    ]);
    expect((replayFrames[0] as { seq: number }).seq).toBe(4);
    expect((replayFrames[1] as { seq: number }).seq).toBe(5);

    // Client behind by 4 (afterSeq = 1, evicted from ring) gets the snapshot, its messages, and synced
    const snapFrames: ServiceFrame[] = [];
    const snapPeer: ServicePeer = {
      send: (f) => (snapFrames.push(f), true),
      close: () => {},
    };
    service.attachPeer(snapPeer);
    service.handleFrame(snapPeer, {
      v: PROTOCOL_VERSION,
      type: "subscribe",
      afterSeq: 1,
    });
    expect([...new Set(snapFrames.map((f) => f.type))]).toEqual([
      "snapshot",
      "messages",
      "synced",
    ]);
    expect((snapFrames[0] as { seq: number }).seq).toBe(5);
  });

  test("slow consumer whose send() returns false is disconnected cleanly while healthy peers stay synced", () => {
    const { service } = makeService();
    let closedReason = "";
    const slowPeer: ServicePeer = {
      send: (f) => f.type !== "event", // rejects event frames (simulated backpressure)
      close: (_code, reason) => void (closedReason = reason ?? ""),
    };
    const fastFrames: ServiceFrame[] = [];
    const fastPeer: ServicePeer = {
      send: (f) => (fastFrames.push(f), true),
      close: () => {},
    };

    service.attachPeer(slowPeer);
    service.attachPeer(fastPeer);
    service.handleFrame(slowPeer, { v: PROTOCOL_VERSION, type: "subscribe" });
    service.handleFrame(fastPeer, { v: PROTOCOL_VERSION, type: "subscribe" });

    service.handleFrame(fastPeer, {
      v: PROTOCOL_VERSION,
      type: "command",
      commandId: "c1",
      cmd: { type: "group-create", id: "g1", name: "Fast" },
    });

    expect(closedReason).toContain("Slow");
    expect(service.getClientCount()).toBe(1);
    expect(
      fastFrames.some(
        (f) => f.type === "event" && f.action.type === "group-create",
      ),
    ).toBe(true);
  });
});

describe("Phase 3 Part A, Steps 3 & 4: multi-client local UI isolation + live streaming", () => {
  test("UI focus/route/cursor stay local per terminal while prompts stream live to all clients", async () => {
    const { service, initialState } = makeService();
    const termA = createServiceClient({
      link: service.connectInMemory({ serialize: true }),
      initialState,
      clientId: "A",
    });
    const termB = createServiceClient({
      link: service.connectInMemory({ serialize: true }),
      initialState,
      clientId: "B",
    });

    // Local UI actions in termA must not affect termB
    termA.dispatch({ type: "focus", pane: "sidebar" });
    termA.dispatch({ type: "route", route: { name: "settings" } });
    expect(termA.getState().focus).toBe("sidebar");
    expect(termA.getState().route.name).toBe("settings");
    expect(termB.getState().focus).toBe("prompt");
    expect(termB.getState().route.name).toBe("main");

    // Creating a new thread in termA selects it in termA, while termB keeps its own selection
    const originalActiveB = termB.getState().activeThreadId;
    termA.dispatch({
      type: "thread-create",
      id: "t-new",
      projectId: initialState.projects[0]!.id,
      agentId: "fake",
    });
    expect(termA.getState().activeThreadId).toBe("t-new");
    expect(termB.getState().activeThreadId).toBe(originalActiveB);
    expect(termB.getState().threads.some((t) => t.id === "t-new")).toBe(true);

    // Sending a prompt in termA streams the reply live into termB as well
    expect(termA.send("t-new", "hello multi-terminal")).toBe(true);
    await Bun.sleep(250);
    const msgsA =
      termA.getState().threads.find((t) => t.id === "t-new")?.messages ?? [];
    const msgsB =
      termB.getState().threads.find((t) => t.id === "t-new")?.messages ?? [];
    expect(
      msgsA.some((m) => m.role === "agent" && m.text.includes("Dark mode")),
    ).toBe(true);
    expect(
      msgsB.some((m) => m.role === "agent" && m.text.includes("Dark mode")),
    ).toBe(true);

    termA.detach();
    termB.detach();
  });
});

describe("Phase 3 Part A, Step 7: idle grace shutdown", () => {
  test("exits after idle grace when no clients are connected and no turn runs; stays alive during a running turn", async () => {
    let shutdownCount = 0;
    const { service, initialState } = makeService({
      agents: [createFakeAgent({ id: "fake", label: "Fake", tickMs: 40 })],
      idleGraceMs: 60,
      onIdleShutdown: () => void shutdownCount++,
    });

    const link = service.connectInMemory();
    const client = createServiceClient({ link, initialState, clientId: "A" });
    const threadId = initialState.threads[0]!.id;

    // Start a turn that lasts ~200ms, then disconnect the only client right away
    expect(client.send(threadId, "explain dark mode")).toBe(true);
    expect(service.hasActiveTurns()).toBe(true);
    link.close();
    expect(service.getClientCount()).toBe(0);

    // After 90ms (> 60ms grace), turn is still running so service MUST still be alive
    await Bun.sleep(90);
    expect(shutdownCount).toBe(0);

    // Wait for turn to finish + idle grace to elapse -> service shuts down cleanly
    const deadline = Date.now() + 2000;
    while (shutdownCount === 0 && Date.now() < deadline) await Bun.sleep(25);
    expect(shutdownCount).toBe(1);
  });

  // A session/load the test ends by hand.
  const loading = () => {
    let end!: { resolve: () => void; reject: (e: Error) => void };
    const log: string[] = [];
    const agent = {
      ...createFakeAgent({ id: "fake", label: "Fake", tickMs: 5 }),
      load: () =>
        new Promise<void>((resolve, reject) => (end = { resolve, reject })),
      cancel: (id: string) => void log.push(`cancel ${id}`),
      forget: (id: string) => void log.push(`forget ${id}`),
    };
    return { agent, log, end: () => end };
  };

  test.each(["resolves", "rejects", "is deleted"])(
    "the last client quits during a session load: the service waits for it, then exits when it %s",
    async (how) => {
      let shutdowns = 0;
      const { agent, log, end } = loading();
      const { service, initialState } = makeService({
        agents: [agent],
        idleGraceMs: 40,
        onIdleShutdown: () => void shutdowns++,
      });
      const link = service.connectInMemory();
      const client = createServiceClient({ link, initialState });
      client.openSession(initialState.projects[0]!.id, "fake", {
        sessionId: "s-old",
        title: "Old",
      });
      const id = client.getState().threads.at(-1)!.id;
      expect(service.hasActiveTurns()).toBe(true);
      if (how === "is deleted") client.deleteThread(id);
      link.close();
      await Bun.sleep(80);
      expect(shutdowns).toBe(0);

      if (how === "rejects") end().reject(new Error("session is gone"));
      else end().resolve();
      await Bun.sleep(5);
      expect(service.hasActiveTurns()).toBe(false);
      const messages = service.engine
        .getState()
        .threads.find((t) => t.id === id)?.messages;
      if (how === "rejects")
        expect(messages).toContainEqual({
          role: "error",
          text: "Could not open the earlier session: session is gone",
        });
      // The agent kept the loaded session of a deleted thread: it is dropped again.
      if (how === "is deleted")
        expect(log).toEqual([`cancel ${id}`, `forget ${id}`, `forget ${id}`]);
      await Bun.sleep(80);
      expect(shutdowns).toBe(1);
    },
  );
});

describe("actions only the service may send", () => {
  const roots: string[] = [];
  afterEach(() =>
    roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })),
  );

  /** A supervised parent in a repository, with one running review child. */
  async function withChild() {
    const root = tempDir();
    roots.push(root);
    const path = makeRepo(`${root}/repo`);
    const sample = sampleState(defaultSettings);
    const initialState = {
      ...sample,
      projects: sample.projects.map((p) => ({ ...p, path })),
      threads: [
        {
          ...sample.threads[0]!,
          id: "parent",
          agentId: "manual",
          sessionId: "s",
          status: "idle" as const,
          approval: null,
          messages: [],
          permission: "supervised" as const,
        },
      ],
      activeThreadId: "parent",
      queues: {},
    };
    const db = openDb(":memory:");
    saveState(db, null, initialState, true);
    const { agent, turns } = manual("manual");
    const tasks = startingHost(() => [agent]);
    const { service } = makeService({
      agents: [agent],
      initialState,
      tasks,
      db,
    });
    const client = createServiceClient({
      link: service.connectInMemory({ serialize: true }),
      initialState,
    });
    const task = (await tasks.delegate("s", {
      requestId: "one",
      title: "review",
      prompt: "look",
      mode: "review",
    })) as TaskState;
    const child = () =>
      service.engine.getState().threads.find((t) => t.id === task.taskId)!;
    return { service, client, initialState, path, db, tasks, turns, child };
  }
  type Setup = Awaited<ReturnType<typeof withChild>>;

  const forged: [string, (s: Setup) => DomainAction][] = [
    [
      "workspace-put",
      ({ service }) => ({
        type: "workspace-put",
        workspaces: service.engine
          .getState()
          .workspaces.map((w) => ({ ...w, owner: "habi", operationId: "op" })),
        operations: [
          { id: "op", kind: "start", intent: "{}", stage: "ready", at: 1 },
        ],
      }),
    ],
    [
      "task-update",
      ({ child }) => ({
        type: "task-update",
        threadId: child().id,
        task: { ...child().task!, mode: "edit" },
        permission: "full",
        plan: false,
      }),
    ],
    [
      "task-start",
      ({ child }) => ({
        type: "task-start",
        thread: { ...child(), id: "forged", permission: "full" },
        at: 1,
      }),
    ],
    [
      "task-end",
      ({ child }) => ({
        type: "task-end",
        threadId: child().id,
        status: "done",
        result: "forged",
      }),
    ],
    [
      "checkout-wait",
      () => ({ type: "checkout-wait", threadId: "parent", on: true }),
    ],
  ];

  test.each(forged)("%s from a terminal changes nothing", async (_, make) => {
    const s = await withChild();
    const before = s.service.engine.getState();
    const saved = s.db.serialize();
    const seq = s.service.getSeq();
    const turns = s.turns.length;

    const cmd = make(s);
    const refused = { ok: false, error: "Not a command." };
    expect(await s.client.sendCommand(cmd, "forged")).toMatchObject(refused);
    // Sent again after a lost link, it has the same receipt.
    expect(await s.client.sendCommand(cmd, "forged")).toMatchObject(refused);

    expect(s.service.engine.getState()).toBe(before);
    expect(s.db.serialize().equals(saved)).toBe(true);
    expect(s.service.getSeq()).toBe(seq);
    expect(s.turns).toHaveLength(turns);
    s.client.detach();
  });

  test("the service's own still reach terminals live and by replay, and its commands work", async () => {
    const { service, client, initialState, path, tasks, turns, child } =
      await withChild();
    expect(turns).toHaveLength(1);
    const ended = tasks.wait("s", child().id, 1000);
    await turns[0]!.end("fine");
    expect(await ended).toMatchObject({ status: "done", result: "fine" });
    expect(
      await tasks.send("s", {
        requestId: "two",
        taskId: child().id,
        prompt: "and tests?",
      }),
    ).toMatchObject({ acceptedRun: 2 });
    expect(turns).toHaveLength(2);

    const sent = service.getRing().map((e) => e.action.type);
    for (const type of [
      "workspace-put",
      "task-start",
      "task-end",
      "task-update",
    ] as const)
      expect(sent).toContain(type);
    const { threads, workspaces } = service.engine.getState();
    expect(client.getState().threads).toEqual(threads);
    expect(client.getState().workspaces).toEqual(workspaces);

    const replayed: DomainAction[] = [];
    const link = service.connectInMemory({ serialize: true });
    link.onFrame((f) => void (f.type === "event" && replayed.push(f.action)));
    link.send({ v: PROTOCOL_VERSION, type: "subscribe", afterSeq: 0 });
    expect(replayed.map((a) => a.type)).toEqual(sent);

    expect(
      await client.workspace({ type: "workspace-discover", path }),
    ).toMatchObject({ ok: true, discovery: { git: "ok", root: path } });
    client.detach();
    link.close();
  });
});
