// A terminal gets the list of threads, and a thread's messages when it opens it; what is not open keeps its history.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { loadMessages, loadState, openDb, saveState } from "../../src/core/db";
import type { ClientFrame } from "../../src/core/protocol";
import { createServiceCore } from "../../src/core/service";
import { createServiceClient } from "../../src/core/service-client";
import { servicePaths } from "../../src/core/service-paths";
import {
  connectSocketClient,
  startSocketServer,
} from "../../src/core/service-server";
import type { AppState, Message, Thread } from "../../src/state/types";
import { createFakeAgent } from "../fixtures/fake-agent";
import { sampleState } from "../fixtures/sample";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const run of cleanups.splice(0).reverse()) await run();
});

/** A service that starts on a saved history, as after a restart. */
function start(change: (t: Thread) => Thread = (t) => t) {
  const home = mkdtempSync("/tmp/habi-l-");
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const db = openDb(join(home, "habi.db"));
  const saved = sampleState();
  saved.threads = saved.threads.map(change);
  for (const t of saved.threads)
    Object.assign(t, { status: "idle", approval: null, turnStartedAt: null });
  saveState(db, null, saved, true);
  const core = createServiceCore({
    agents: [
      {
        ...createFakeAgent(),
        prompt: async (_, emit) => {
          emit({ type: "text", delta: "answer" });
          emit({ type: "done", reason: "end" });
        },
      },
    ],
    initialState: loadState(db, saved.settings, saved.projects[0]!.path),
    db,
  });
  const paths = servicePaths({ name: "lazy", home });
  const server = startSocketServer({ core, ...paths });
  cleanups.push(() => server.stop());
  return { core, db, paths, saved };
}

async function connect(paths: { socketPath: string }) {
  const frames: ClientFrame[] = [];
  const link = await connectSocketClient(paths.socketPath);
  const empty: AppState = {
    ...sampleState(),
    threads: [],
    activeThreadId: "t1",
  };
  const client = createServiceClient({
    link: { ...link, send: (f) => (frames.push(f), link.send(f)) },
    initialState: empty,
  });
  cleanups.push(() => (client.detach(), link.close()));
  const thread = (id: string): Thread =>
    client.getState().threads.find((t) => t.id === id)!;
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 600 && !ok(); i++) await Bun.sleep(5);
    expect(ok()).toBe(true);
  };
  await until(client.isSynced);
  const loads = () =>
    frames.flatMap((f) => (f.type === "load" ? [f.threadId] : []));
  return { client, thread, until, loads };
}

test("opening habi loads the open thread only; another one loads when it is selected, once", async () => {
  const { core, paths, saved } = start();
  const messages = (id: string) =>
    saved.threads.find((t) => t.id === id)!.messages;
  expect(core.engine.getState().threads.flatMap((t) => t.messages)).toEqual([]);
  const { client, thread, until, loads } = await connect(paths);
  await until(() => !thread("t1").summary);
  expect(thread("t1").messages).toEqual(messages("t1"));
  expect(loads()).toEqual(["t1"]);
  expect(thread("t4").messages).toEqual([]);
  expect(thread("t4").summary).toBeDefined();
  client.dispatch({ type: "thread-select", threadId: "t4" });
  await until(() => !thread("t4").summary);
  expect(thread("t4").messages).toEqual(messages("t4"));
  client.dispatch({ type: "thread-select", threadId: "t1" });
  client.dispatch({ type: "thread-select", threadId: "t4" });
  expect(loads()).toEqual(["t1", "t4"]);
});

test("a long thread shows its last part first, and then is whole", async () => {
  const turn = (n: number): Message[] => [
    { role: "user", text: `prompt ${n}`, at: n },
    ...Array.from({ length: 9 }, (_, i): Message => ({
      role: "notice",
      text: `${n}.${i}`,
    })),
  ];
  const long = Array.from({ length: 50 }, (_, n) => turn(n)).flat();
  const { paths } = start((t) =>
    t.id === "t4" ? { ...t, messages: long } : t,
  );
  const { client, thread, until } = await connect(paths);
  const seen: [earlier: number | undefined, messages: number][] = [];
  client.subscribe(() => {
    const t = thread("t4");
    if (!t.summary) seen.push([t.earlier, t.messages.length]);
  });
  client.dispatch({ type: "thread-select", threadId: "t4" });
  await until(() => !thread("t4").summary && !thread("t4").earlier);
  // 200 messages back from the end is the prompt of turn 30.
  expect(seen[0]).toEqual([300, 200]);
  expect(seen.at(-1)).toEqual([undefined, 500]);
  expect(thread("t4").messages).toEqual(long);
});

test("a turn in a thread nobody opened goes after its history, in the database and in a terminal that opens it later", async () => {
  const { core, db, paths, saved } = start();
  const before = saved.threads.find((t) => t.id === "t4")!.messages;
  const { client, thread, until } = await connect(paths);
  const was = thread("t4").summary!.at!;
  expect(await core.engine.send("t4", "more")).toBe(true);
  await until(() => thread("t4").messages.at(-1)?.role === "turn-end");
  expect(thread("t4").summary!.at).toBe(was); // what came since is in its messages
  const full = loadMessages(db, "t4");
  expect(full.slice(0, before.length)).toEqual(before);
  expect(full.slice(before.length)).toMatchObject([
    { role: "user", text: "more" },
    { role: "agent", text: "answer" },
    { role: "turn-end" },
  ]);
  client.dispatch({ type: "thread-select", threadId: "t4" });
  await until(() => !thread("t4").summary);
  expect(thread("t4").messages).toEqual(full);
});

test("a rename from a terminal that never opened the thread keeps its history", async () => {
  const { db, paths } = start();
  const before = loadMessages(db, "t4");
  expect(before.length).toBeGreaterThan(0);
  const { client, thread, until } = await connect(paths);
  client.dispatch({ type: "thread-rename", threadId: "t4", title: "new" });
  await until(() => thread("t4").title === "new");
  expect(loadMessages(db, "t4")).toEqual(before);
});
