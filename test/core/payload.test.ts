// What a terminal may send: a bounded frame, refused before the composer clears; and an undo that carries only itself.
import { afterEach, expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { Attachment } from "../../src/agents/types";
import {
  encodeFrame,
  MAX_CLIENT_FRAME_BYTES,
  PROTOCOL_VERSION,
  type ClientFrame,
} from "../../src/core/protocol";
import { createServiceCore } from "../../src/core/service";
import { createServiceClient } from "../../src/core/service-client";
import { servicePaths } from "../../src/core/service-paths";
import {
  connectSocketClient,
  startSocketServer,
} from "../../src/core/service-server";
import type { AppState, Thread } from "../../src/state/types";
import { sweepImages } from "../../src/workspace/images";
import { createFakeAgent } from "../fixtures/fake-agent";
import { sampleState } from "../fixtures/sample";

const MiB = 1024 * 1024;
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const run of cleanups.splice(0)) await run();
});

const idle = (): AppState => {
  const state = sampleState();
  return {
    ...state,
    threads: state.threads.map((t) => ({
      ...t,
      messages: [],
      status: "idle" as const,
      approval: null,
    })),
  };
};

/** The names of the test's image files that the state holds, as sweepImages takes them. */
const namedIn = (state: AppState) =>
  new Set(JSON.stringify(state).match(/\w+\.png/g));

function start(initialState = idle(), imageDir?: string) {
  const sent: { text: string; images?: Attachment[] }[] = [];
  const core = createServiceCore({
    agents: [
      {
        ...createFakeAgent(),
        prompt: async (r, emit) => (
          void sent.push(r),
          emit({ type: "done", reason: "end" })
        ),
      },
    ],
    initialState,
    imageDir,
  });
  const home = mkdtempSync("/tmp/habi-p-");
  const paths = servicePaths({ name: "payload", home });
  const server = startSocketServer({ core, ...paths });
  cleanups.push(async () => {
    await server.stop();
    rmSync(home, { recursive: true, force: true });
  });
  return { core, sent, paths };
}

async function connect(paths: { socketPath: string }) {
  const frames: ClientFrame[] = [];
  const link = await connectSocketClient(paths.socketPath);
  let closed = "";
  link.onClose?.((reason) => (closed = reason ?? "closed"));
  const client = createServiceClient({
    link: { ...link, send: (f) => (frames.push(f), link.send(f)) },
    initialState: idle(),
  });
  cleanups.push(() => (client.detach(), link.close()));
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 600 && !ok() && !closed; i++) await Bun.sleep(5);
    expect(closed).toBe("");
    expect(ok()).toBe(true);
  };
  await until(client.isSynced);
  return { client, frames, until };
}

const messagesOf = (client: { getState: () => AppState }, id: string) =>
  client.getState().threads.find((t) => t.id === id)!.messages;
/** All its messages are here, and at least one. */
const whole = (client: { getState: () => AppState }, id: string) => {
  const t = client.getState().threads.find((t) => t.id === id)!;
  return !t.summary && !t.earlier && t.messages.length > 0;
};

const bytes = (text: string, images?: Attachment[]) =>
  Buffer.byteLength(
    encodeFrame({
      v: PROTOCOL_VERSION,
      type: "command",
      commandId: crypto.randomUUID(),
      cmd: { type: "send", threadId: "t1", text, images },
    }),
  );
/** A prompt whose frame has exactly this size, with a file (base64) and text that UTF-8 and JSON both widen. */
const prompt = (size: number) => {
  const images = [{ name: "a.png", source: new Uint8Array(12 * MiB) }];
  const wide = 'é"\n漢'.repeat(1000);
  return { text: wide + "x".repeat(size - bytes(wide, images)), images };
};

test("a prompt of exactly the limit arrives whole; one byte more stays in the composer with its size and what to do", async () => {
  const { sent, paths } = start();
  const { client, until } = await connect(paths);
  const over = prompt(MAX_CLIENT_FRAME_BYTES + 1);
  expect(client.send("t1", over.text, over.images)).toBe(
    "This message is 32.1 MiB when sent; the limit is 32 MiB for the text and all files together. Remove a file (click × or Backspace) or use a smaller one.",
  );
  expect(client.getUnsent()).toEqual([]);
  const fits = prompt(MAX_CLIENT_FRAME_BYTES);
  expect(client.send("t1", fits.text, fits.images)).toBe(true);
  await until(() => sent.length === 1);
  expect(sent[0]!.text).toBe(fits.text);
  expect((sent[0]!.images![0] as { source: Uint8Array }).source.length).toBe(
    12 * MiB,
  );
  for (const send of [client.queue, client.steer])
    expect(send("t1", "x".repeat(MAX_CLIENT_FRAME_BYTES))).toBe(
      "This message is 32.1 MiB when sent; the limit is 32 MiB. Shorten the text.",
    );
});

test("the largest image habi attaches (20 MiB) fits, and so does the snapshot after it", async () => {
  const { sent, paths } = start();
  const { client, until } = await connect(paths);
  const image = { name: "big.png", source: new Uint8Array(20 * MiB) };
  expect(client.send("t1", "look", [image])).toBe(true);
  await until(() => sent.length === 1);
  const again = await connect(paths); // what the server sends is not under the client's limit
  await again.until(() => whole(again.client, "t1"));
  expect(messagesOf(again.client, "t1")[0]).toMatchObject({
    role: "user",
    text: "look",
  });
});

test("a history of several parts arrives whole: its frames, still unsent, are not a slow client", async () => {
  const state = idle();
  const text = (n: number) =>
    ({ role: "notice", text: String(n) + "x".repeat(5 * MiB) }) as const;
  const messages = [text(1), text(2), text(3), text(4)]; // 5 MiB each: a part (8 MiB) takes one
  const { paths } = start({
    ...state,
    threads: state.threads.map((t) => (t.id === "t2" ? { ...t, messages } : t)),
  });
  const { client, until } = await connect(paths);
  expect(messagesOf(client, "t2")).toEqual([]); // not opened: only its summary
  client.dispatch({ type: "thread-select", threadId: "t2" });
  await until(() => whole(client, "t2"));
  const got = messagesOf(client, "t2");
  expect(got.map((m) => (m as { text: string }).text.slice(0, 2))).toEqual([
    "1x",
    "2x",
    "3x",
    "4x",
  ]);
  expect(got).toEqual(messages);
});

test("an image's bytes go to a file: the agent gets the bytes, the history and a new terminal's snapshot name the file", async () => {
  const dir = mkdtempSync("/tmp/habi-i-");
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const { sent, paths } = start(idle(), dir);
  const { client, until } = await connect(paths);
  const source = Uint8Array.from([1, 2, 3]);
  expect(client.send("t1", "look", [{ name: "a.png", source }])).toBe(true);
  await until(() => sent.length === 1);
  expect(sent[0]!.images).toMatchObject([{ name: "a.png", source }]);
  const later = await connect(paths);
  await later.until(() => whole(later.client, "t1"));
  for (const terminal of [client, later.client]) {
    const message = messagesOf(terminal, "t1")[0] as {
      images: { source: string }[];
    };
    const file = message.images[0]!.source;
    expect(dirname(file)).toBe(dir);
    expect(readFileSync(file)).toEqual(Buffer.from(source));
  }
});

test("an old image stays a day after its queued prompt is taken out or its thread is deleted: an undo finds it", () => {
  const dir = mkdtempSync("/tmp/habi-i-");
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const { core } = start(idle(), dir);
  const files = ["queued.png", "sent.png"].map((name) => join(dir, name));
  const [queued, sent] = files as [string, string];
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  for (const file of files) {
    writeFileSync(file, "x");
    utimesSync(file, old, old);
  }
  const images = (source: string) => [{ name: "a.png", source }];
  const { dispatch, getState } = core.engine;
  dispatch({
    type: "user-message",
    threadId: "t1",
    text: "look",
    at: 1,
    images: images(sent),
  });
  dispatch({
    type: "queue-add",
    threadId: "t1",
    text: "next",
    images: images(queued),
  });
  dispatch({ type: "queue-remove", threadId: "t1", index: 0 });
  sweepImages(dir, namedIn(getState()));
  expect(readdirSync(dir).sort()).toEqual(["queued.png", "sent.png"]);
  expect(statSync(sent).mtimeMs).toBeLessThan(Date.now() - 60_000); // still named: nothing to do yet
  dispatch({ type: "thread-delete", threadId: "t1" });
  sweepImages(dir, namedIn(getState()));
  expect(readdirSync(dir).sort()).toEqual(["queued.png", "sent.png"]);
});

test("a client that ignores the limit is cut off, and the service goes on", async () => {
  const { paths, sent } = start();
  const code = await new Promise<number>((resolve) => {
    const ws = new WebSocket(`ws+unix://${paths.socketPath}`);
    ws.onopen = () => ws.send("x".repeat(MAX_CLIENT_FRAME_BYTES + 1));
    ws.onclose = (e) => resolve(e.code);
  });
  expect([1009, 1006]).toContain(code); // 1006: the client did not get the close frame (seen on macOS)
  const { client, until } = await connect(paths);
  client.send("t1", "still here");
  await until(() => sent.length === 1);
});

test("undo with a long history sends a small frame, and leaves another terminal's changes alone", async () => {
  const state = idle();
  const long = (t: Thread): Thread => ({
    ...t,
    messages: [
      { role: "agent", text: "x".repeat(20 * MiB), streaming: false, at: 0 },
    ],
  });
  const { core, paths } = start({
    ...state,
    threads: state.threads.map((t) => (t.id === "t2" ? long(t) : t)),
  });
  const a = await connect(paths);
  const t1 = a.client.getState().threads.find((t) => t.id === "t1")!;
  a.client.dispatch({ type: "thread-delete", threadId: "t1" });
  core.engine.dispatch({ type: "thread-rename", threadId: "t2", title: "new" });
  core.engine.changeSettings({
    ...core.engine.getState().settings,
    density: "compact",
  });
  a.client.dispatch({
    type: "undo",
    threads: [{ thread: t1, at: 0 }],
  });
  await a.until(() => a.client.getState().threads.some((t) => t.id === "t1"));
  expect(bytesOf(a.frames.at(-1)!)).toBeLessThan(2000);
  const after = core.engine.getState();
  expect(after.threads.find((t) => t.id === "t2")!.title).toBe("new");
  expect(after.settings.density).toBe("compact");
});
const bytesOf = (f: ClientFrame) => Buffer.byteLength(encodeFrame(f));
