// A prompt is never lost and never silently sent twice: every submission ends as accepted, not sent, or unknown.
import { afterEach, describe, expect, test } from "bun:test";
import type { Attachment } from "../../src/agents/types";
import {
  createServiceCore,
  type ClientLink,
  type ServiceCore,
} from "../../src/core/service";
import {
  createServiceClient,
  type ServiceClient,
} from "../../src/core/service-client";
import { queuedText, type AppState } from "../../src/state/types";
import { createFakeAgent } from "../fixtures/fake-agent";
import { cuttable } from "../fixtures/links";
import { sampleState } from "../fixtures/sample";

// Its own history: other files share the sample's thread objects.
const fresh = (): AppState => {
  const state = sampleState();
  return {
    ...state,
    threads: state.threads.map((t) =>
      t.id === "t1"
        ? { ...t, messages: [{ role: "user", text: "earlier words", at: 1 }] }
        : t,
    ),
  };
};

const services: ServiceCore[] = [];
const clients: ServiceClient[] = [];
afterEach(async () => {
  clients.splice(0).forEach((c) => c.detach());
  await Promise.all(services.splice(0).map((s) => s.stop()));
});

const file: Attachment = { name: "a.png", source: new Uint8Array([1, 2, 3]) };

function start(initialState: AppState = fresh(), extra: object = {}) {
  const prompts: string[] = [];
  const attached: (Attachment[] | undefined)[] = [];
  const agent = {
    ...createFakeAgent({ id: "fake", label: "Fake", tickMs: 1 }),
    // A turn that lasts until the test ends it with a cancel.
    prompt: (
      r: { text: string; threadId: string; images?: Attachment[] },
      emit: (e: { type: "done"; reason: "cancelled" }) => void,
    ) => {
      prompts.push(r.text);
      attached.push(r.images);
      return new Promise<void>((resolve) => {
        ends.set(
          r.threadId,
          () => (emit({ type: "done", reason: "cancelled" }), resolve()),
        );
      });
    },
    cancel: (id: string) => ends.get(id)?.(),
  };
  const ends = new Map<string, () => void>();
  const service = createServiceCore({
    agents: [agent],
    initialState,
    ...extra,
  });
  services.push(service);
  return { service, prompts, attached };
}

function connect(service: ServiceCore) {
  let next: () => Promise<ClientLink> = () => new Promise(() => {});
  const first = cuttable(service);
  const client = createServiceClient({
    link: first.link,
    initialState: fresh(),
    reconnect: () => next(),
  });
  clients.push(client);
  return {
    client,
    ...first,
    /** Lets the running reconnect loop attach to this service. */
    back: async (to: ServiceCore) => {
      wake?.(cuttable(to).link);
      next = async () => cuttable(to).link;
      for (let i = 0; i < 100 && !client.isSynced(); i++) await Bun.sleep(10);
      expect(client.isSynced()).toBe(true);
      await Bun.sleep(1);
    },
    hold: () => (next = () => new Promise((r) => (wake = r))),
  };
}
let wake: ((link: ClientLink) => void) | undefined;

const idle = "t1";
const userTexts = (s: AppState, id = idle) =>
  s.threads
    .find((t) => t.id === id)!
    .messages.flatMap((m) => (m.role === "user" ? [m.text] : []));

describe("sending", () => {
  test("while the link is down or not synced nothing is accepted, so the composer keeps it; the status says so", async () => {
    const { service, prompts } = start();
    const c = connect(service);
    expect(c.client.getConnection()).toBe("");
    c.hold();
    c.cut();
    expect(c.client.getConnection()).toBe("Reconnecting… Your draft is safe.");
    expect(c.client.send(idle, "hello", [file])).toBe(false);
    expect(c.client.queue(idle, "hello")).toBe(false);
    expect(c.client.steer(idle, "hello")).toBe(false);
    expect(c.client.getUnsent()).toEqual([]);
    await c.back(service);
    expect(c.client.getConnection()).toBe("");
    expect(c.client.send(idle, "hello", [file])).toBe(true);
    await service.engine.settled();
    expect(prompts).toEqual(["hello"]);

    const silent: ClientLink = {
      send: () => {},
      onFrame: () => () => {},
      close: () => {},
    };
    const unsynced = createServiceClient({
      link: silent,
      initialState: fresh(),
    });
    expect(unsynced.send(idle, "hello")).toBe(false);
  });

  test("two terminals send at once: one is accepted, the other gets its text and files back with the reason", async () => {
    const { service, prompts } = start();
    // Both decide before either sees the other's turn.
    const a = connect(service);
    const held: (() => void)[] = [];
    const inner = service.connectInMemory({ serialize: true });
    const b = createServiceClient({
      initialState: fresh(),
      link: {
        ...inner,
        onFrame: (l) =>
          inner.onFrame((f) =>
            f.type === "event" ? void held.push(() => l(f)) : l(f),
          ),
      },
    });
    clients.push(b);
    expect(a.client.send(idle, "from a")).toBe(true);
    expect(b.send(idle, "from b", [file])).toBe(true);
    await service.engine.settled();
    await Bun.sleep(1);
    expect(prompts).toEqual(["from a"]);
    expect(a.client.getUnsent()).toEqual([]);
    expect(b.getUnsent()).toMatchObject([
      {
        threadId: idle,
        text: "from b",
        images: [file],
        state: "not-sent",
        note: "Message was not sent. This thread is busy.",
      },
    ]);
    b.dismiss(b.getUnsent()[0]!.id);
    expect(b.getUnsent()).toEqual([]);
  });

  test("a transport that throws never sent it", async () => {
    const c = connect(start().service);
    c.throw();
    expect(c.client.send(idle, "hello", [file])).toBe(true);
    await Bun.sleep(1);
    expect(c.client.getUnsent()).toMatchObject([
      { text: "hello", images: [file], state: "not-sent" },
    ]);
  });

  test("a second send waits while the first has no answer yet", async () => {
    const { service, prompts } = start();
    const c = connect(service);
    c.lose("acks");
    expect(c.client.send(idle, "one")).toBe(true);
    expect(c.client.send(idle, "one")).toBeString();
    await service.engine.settled();
    expect(prompts).toEqual(["one"]);
  });
});

describe("a link that drops before the answer", () => {
  test("accepted by the same service: not given back, not sent again", async () => {
    const { service, prompts } = start();
    const c = connect(service);
    c.lose("acks");
    c.client.send(idle, "hello", [file]);
    c.hold();
    c.cut();
    await Bun.sleep(1);
    expect(c.client.getUnsent()).toMatchObject([
      { state: "checking", text: "hello" },
    ]);
    await c.back(service); // asks while git may still answer: it did come, so it is not "never sent"
    await service.engine.settled();
    await Bun.sleep(1);
    expect(c.client.getUnsent()).toEqual([]);
    expect(prompts).toEqual(["hello"]);
    expect(userTexts(c.client.getState()).at(-1)).toBe("hello");
  });

  test("lost on the way to the same service: given back; a late copy is refused, so it cannot run twice", async () => {
    const { service, prompts } = start();
    const c = connect(service);
    c.lose("requests");
    c.client.send(idle, "hello", [file]);
    c.hold();
    c.cut();
    await c.back(service);
    const [unsent] = c.client.getUnsent();
    expect(unsent).toMatchObject({
      text: "hello",
      images: [file],
      state: "not-sent",
    });
    const late = await c.client.sendCommand(
      { type: "send", threadId: idle, text: "hello" },
      unsent!.id,
    );
    expect(late.ok).toBe(false);
    expect(prompts).toEqual([]);
  });

  test("a new service that has it in the thread's history: accepted", async () => {
    const { service } = start();
    const c = connect(service);
    c.lose("acks");
    c.client.send(idle, "hello");
    await service.engine.settled();
    const saved = structuredClone(service.engine.getState().threads);
    c.hold();
    c.cut();
    const second = start({ ...fresh(), threads: saved });
    await c.back(second.service);
    expect(c.client.getUnsent()).toEqual([]);
    expect(second.prompts).toEqual([]);
  });

  test("a new service that does not know: delivery is unknown, the same words sent earlier do not count, nothing is replayed", async () => {
    const { service } = start();
    const c = connect(service);
    c.lose("acks");
    const earlier = userTexts(c.client.getState())[0]!;
    c.client.send(idle, earlier, [file]);
    c.hold();
    c.cut();
    const second = start();
    await c.back(second.service);
    expect(c.client.getUnsent()).toMatchObject([
      {
        text: earlier,
        images: [file],
        state: "unknown",
        note: "Connection lost before confirmation. Check the conversation before retrying.",
      },
    ]);
    expect(second.prompts).toEqual([]);
  });

  test("a receipt that was dropped for age is unknown, never called unsent", async () => {
    const { service } = start(fresh(), { maxReceipts: 1 });
    const c = connect(service);
    c.lose("requests");
    c.client.queue(idle, "later");
    const other = connect(service).client;
    for (let i = 0; i < 3; i++)
      await other.sendCommand({
        type: "group-create",
        id: `g${i}`,
        name: "G",
      });
    c.hold();
    c.cut();
    await c.back(service);
    expect(c.client.getUnsent()).toMatchObject([{ state: "unknown" }]);
  });

  test.each(["queue", "steer"] as const)(
    "%s: a refusal and a lost link give the text back too",
    async (how) => {
      const { service } = start();
      const c = connect(service);
      expect(c.client[how]("no-such-thread", "gone")).toBe(true);
      await Bun.sleep(1);
      expect(c.client.getUnsent()).toMatchObject([
        {
          text: "gone",
          state: "not-sent",
          note: "Message was not sent. The thread no longer exists.",
        },
      ]);
      c.client.dismiss(c.client.getUnsent()[0]!.id);
      c.lose("requests");
      c.client[how](idle, "lost");
      c.hold();
      c.cut();
      await c.back(service);
      expect(c.client.getUnsent()).toMatchObject([
        { text: "lost", state: "not-sent" },
      ]);
    },
  );
});

describe("queued prompts", () => {
  test("a prompt with an image waits, comes back with Edit, cannot steer, and is sent with its image", async () => {
    const { service, prompts, attached } = start();
    const { client } = connect(service);
    const tick = () => Bun.sleep(20);
    const queue = () => service.engine.getState().queues[idle] ?? [];
    client.send(idle, "one");
    await tick();

    expect(client.queue(idle, "", [])).toBe(false);
    const block = { ...file, at: 5 };
    client.queue(idle, "look [Image #1]", [block]);
    client.queue(idle, "plain");
    await tick();
    expect(queue()).toEqual([
      { text: "look [Image #1]", images: [block] },
      "plain",
    ]);
    expect(client.getState().queues[idle]).toEqual(queue());
    client.steerQueued(idle, 0);
    await tick();
    expect(queue()).toHaveLength(2);

    // Send now cancels the running turn and sends the image with the text.
    client.sendNow(idle, 0);
    for (let i = 0; i < 100 && prompts.length < 2; i++) await Bun.sleep(10);
    expect(prompts[1]).toBe("look [Image #1]");
    expect(attached[1]).toEqual([block]);
    expect(queue()).toEqual(["plain"]);

    client.queue(idle, "again [Image #1]", [{ ...file, at: 6 }]);
    await tick();
    client.takeQueued(idle, 1);
    await tick();
    expect(queue()).toEqual(["plain"]);
    // Edit: the image comes back with its text.
    expect(client.getUnsent().at(-1)).toMatchObject({
      text: "again [Image #1]",
      images: [{ name: "a.png", at: 6 }],
    });
  });

  const queued = () => ({
    ...fresh(),
    queues: { [idle]: ["first", "second"] },
  });

  test("Send now acts on the prompt the user saw; when another terminal took it, nothing else is sent", async () => {
    const { service, prompts } = start(queued());
    const c = connect(service);
    const row = queuedText(c.client.getState().queues[idle]![0]!);
    service.engine.dispatch({
      type: "queue-remove",
      threadId: idle,
      index: 0,
    });
    const ack = await c.client.sendCommand({
      type: "send-now",
      threadId: idle,
      index: 0,
      text: row,
    });
    expect(ack).toMatchObject({ ok: false, error: "The queue changed." });
    expect(prompts).toEqual([]);
    expect(c.client.getState().queues[idle]).toEqual(["second"]);
  });

  test("Send now that cannot start puts the prompt first in the queue and says why", async () => {
    const state = queued();
    state.threads = state.threads.map((t) => ({ ...t, agentId: "gone" }));
    const { service } = start(state);
    const c = connect(service);
    const why = c.client.sendNow(idle, 1);
    expect(service.engine.getState().queues[idle]).toEqual(["second", "first"]);
    expect(await why).toBe("The thread's agent is not available.");
  });

  test("Send now in a folder that is gone says so, and the prompt stays queued", async () => {
    const state = queued();
    const { projectId } = state.threads.find((t) => t.id === idle)!;
    state.projects = state.projects.map((p) =>
      p.id === projectId ? { ...p, path: "/nowhere/habi-test" } : p,
    );
    const { service, prompts } = start(state);
    const c = connect(service);
    expect(await c.client.sendNow(idle, 0)).toContain("not available");
    expect(service.engine.getState().queues[idle]).toEqual(["first", "second"]);
    expect(prompts).toEqual([]);
  });

  test("Edit takes the prompt out of the queue and hands it over only when the service agrees", async () => {
    const { service } = start(queued());
    const c = connect(service);
    c.client.takeQueued(idle, 0);
    await Bun.sleep(1);
    expect(c.client.getUnsent()).toMatchObject([
      { text: "first", state: "taken", threadId: idle },
    ]);
    expect(c.client.getState().queues[idle]).toEqual(["second"]);

    // The link drops after the service took it out: the text still comes back.
    c.lose("acks");
    c.client.takeQueued(idle, 0);
    c.hold();
    c.cut();
    await c.back(service);
    expect(c.client.getUnsent()).toMatchObject([
      { text: "first" },
      { text: "second", state: "taken" },
    ]);
    // Down: the queue keeps its prompts.
    c.hold();
  });

  test("steering a queued prompt is one step: it is steered, or it is still queued", async () => {
    const { service } = start(queued());
    const c = connect(service);
    c.client.send(idle, "go");
    c.client.steerQueued(idle, 1);
    await Bun.sleep(5);
    const { queues, threads } = service.engine.getState();
    const steers = threads.find((t) => t.id === idle)!.steers ?? [];
    expect(
      [...(queues[idle] ?? []), ...steers.map((s) => s.text)].sort(),
    ).toEqual(["first", "second"]);
  });

  test("a prompt that waits for a cancelled turn (Send now) is queued again when the service stops first", async () => {
    const { openDb, loadState, saveState } = await import("../../src/core/db");
    const { mkdtempSync } = await import("node:fs");
    const path = `${mkdtempSync("/tmp/habi-q-")}/habi.db`;
    const db = openDb(path);
    const state = queued();
    saveState(db, null, state, true);
    const agent = {
      ...createFakeAgent({ id: "fake", label: "Fake" }),
      prompt: () => new Promise<void>(() => {}),
      cancel: () => {}, // a turn that does not end
    };
    const service = createServiceCore({
      agents: [agent],
      initialState: state,
      db,
      quitTimeoutMs: 50,
    });
    await service.engine.send(idle, "go");
    service.engine.sendNow(idle, 1);
    expect(service.engine.getState().queues[idle]).toEqual(["second", "first"]);
    await service.stop();
    const again = openDb(path);
    expect(
      loadState(again, state.settings, state.projects[0]!.path).queues[idle],
    ).toEqual(["second", "first"]);
    again.close();
  });
});
