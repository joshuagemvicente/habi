// The service owns every agent process: terminals ask it to restart, add or remove agents and to list sessions.
import { afterEach, describe, expect, test } from "bun:test";
import type { Agent, SavedSession } from "../../src/agents/types";
import { openDb, saveState } from "../../src/core/db";
import { AGENT_BUSY } from "../../src/core/protocol";
import { createServiceCore, type ServiceCore } from "../../src/core/service";
import {
  createServiceClient,
  type ServiceClient,
} from "../../src/core/service-client";
import { instances } from "../../src/core/settings";
import { createFakeAgent } from "../fixtures/fake-agent";
import { until } from "../fixtures/new-thread";
import { sampleState } from "../fixtures/sample";

const services: ServiceCore[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.stop()));
});

function start(agent: Partial<Agent> = {}, extra: object = {}) {
  const log: string[] = [];
  const agents: Agent[] = [
    Object.assign(createFakeAgent({ id: "fake", label: "Fake", tickMs: 1 }), {
      restart: async () => void log.push("restart"),
      ...agent,
    }),
  ];
  const service = createServiceCore({
    agents,
    initialState: {
      ...sampleState(),
      threads: sampleState().threads.map((t) => ({
        ...t,
        status: "idle" as const,
        approval: null,
      })),
    },
    createAgent: (i) => {
      if (i.agent === "nope") throw new Error("Unknown provider nope.");
      log.push(`made ${i.id}`);
      return Object.assign(createFakeAgent({ id: i.id, label: i.name }), {
        prompt: async () => void log.push(`prompt ${i.id}`),
        dispose: () => void log.push(`disposed ${i.id}`),
      });
    },
    ...extra,
  });
  services.push(service);
  const connect = (): ServiceClient =>
    createServiceClient({
      link: service.connectInMemory({ serialize: true }),
      initialState: sampleState(),
    });
  return { service, agents, log, a: connect(), b: connect() };
}

describe("restart", () => {
  test("restarts the service's agent and answers when it is done", async () => {
    const { a, log } = start();
    expect(await a.restartAgent("fake")).toBeUndefined();
    expect(log).toEqual(["restart"]);
  });

  test("another terminal's running turn refuses it, unless the user says so", async () => {
    const { a, b, log } = start({ prompt: () => new Promise<void>(() => {}) });
    b.send("t1", "work");
    expect(await a.restartAgent("fake")).toBe(AGENT_BUSY);
    expect(log).toEqual([]);
    expect(await a.restartAgent("fake", true)).toBeUndefined();
    expect(log).toEqual(["restart"]);
  });

  test("a failure comes back with its reason, and so does an agent that is not there", async () => {
    const { a } = start({
      restart: () => Promise.reject(new Error("spawn EACCES")),
    });
    expect(await a.restartAgent("fake")).toBe(
      "Could not restart Fake: spawn EACCES",
    );
    expect(await a.restartAgent("gone")).toContain("not available");
  });
});

describe("earlier sessions", () => {
  test("come from the service's agent, with the folder asked for", async () => {
    const asked: string[] = [];
    const found: SavedSession[] = [{ sessionId: "s1", title: "old" }];
    const { a } = start({
      listSessions: async (cwd) => (asked.push(cwd), found),
    });
    expect(await a.listSessions("fake", "/tmp/x")).toEqual(found);
    expect(asked).toEqual(["/tmp/x"]);
  });

  test("a failure, a list that never comes and a lost link reject with the reason; an agent without a list has none", async () => {
    const failing = start({
      listSessions: () => Promise.reject(new Error("Please sign in")),
    });
    await expect(failing.a.listSessions("fake", "/")).rejects.toThrow(
      "Please sign in",
    );
    const slow = start(
      { listSessions: () => new Promise(() => {}) },
      { listTimeoutMs: 20 },
    );
    await expect(slow.a.listSessions("fake", "/")).rejects.toThrow(
      "did not answer",
    );
    const lost = start({ listSessions: () => new Promise(() => {}) });
    const list = lost.a.listSessions("fake", "/");
    void lost.service.stop();
    await expect(list).rejects.toThrow("disconnected");
    const without = start({ listSessions: undefined });
    expect(await without.a.listSessions("fake", "/")).toEqual([]);
  });

  test("one opens in the terminal that asked, not in another that creates a thread at the same time", async () => {
    const { a, b, service } = start({
      load: async (_, emit) => emit({ type: "text", delta: "history" }),
    });
    const project = a.getState().projects[0]!.id;
    const opened = a.openSession(project, "fake", { sessionId: "s1" });
    b.dispatch({
      type: "thread-create",
      id: "other",
      projectId: project,
      agentId: "fake",
    });
    expect(await opened).toBeUndefined();
    const { threads } = service.engine.getState();
    const session = threads.find((t) => t.sessionId === "s1")!;
    expect(a.getState().activeThreadId).toBe(session.id);
    expect(b.getState().activeThreadId).toBe("other");
  });

  test("an agent that cannot open one says so", async () => {
    const { a } = start({ load: undefined });
    const project = a.getState().projects[0]!.id;
    expect(await a.openSession(project, "fake", { sessionId: "s" })).toContain(
      "cannot open",
    );
  });
});

describe("accounts", () => {
  const dad = { id: "claude_dad", agent: "claude", name: "Claude Dad" };
  const ids = (c: ServiceClient) =>
    instances(c.getState().settings).map((i) => i.id);

  test("one added in a terminal works at once in every terminal, without a service restart", async () => {
    const { a, b, agents, log } = start();
    expect(await a.addProvider(dad)).toBeUndefined();
    expect(agents.map((x) => x.id)).toEqual(["fake", "claude_dad"]);
    expect(ids(b)).toEqual(["claude_dad"]);
    expect(Object.keys(b.getAgentMeta())).toContain("claude_dad");
    b.dispatch({
      type: "thread-create",
      id: "dad",
      projectId: b.getState().projects[0]!.id,
      agentId: "claude_dad",
    });
    expect(b.send("dad", "hello")).toBe(true);
    await until(() => log.length > 1);
    expect(log).toEqual(["made claude_dad", "prompt claude_dad"]);
  });

  test("a taken id, a bad id and an unknown agent are refused and change nothing", async () => {
    const { a, agents } = start();
    await a.addProvider(dad);
    expect(await a.addProvider(dad)).toContain("in use");
    expect(await a.addProvider({ ...dad, id: "Not An Id" })).toContain("id");
    expect(await a.addProvider({ ...dad, id: "x", agent: "nope" })).toContain(
      "Unknown provider",
    );
    expect(agents.length).toBe(2);
    expect(ids(a)).toEqual(["claude_dad"]);
  });

  test("removal is refused while threads use it, else it is disposed everywhere", async () => {
    const { a, b, agents, log } = start();
    await a.addProvider(dad);
    a.dispatch({
      type: "thread-create",
      id: "dad",
      projectId: a.getState().projects[0]!.id,
      agentId: "claude_dad",
    });
    expect(await b.removeProvider("claude_dad")).toBe(
      "claude_dad has 1 thread; delete them first, or turn it off.",
    );
    a.deleteThread("dad");
    expect(await b.removeProvider("claude_dad")).toBeUndefined();
    expect(log).toEqual(["made claude_dad", "disposed claude_dad"]);
    expect(agents.length).toBe(1);
    expect(ids(a)).toEqual([]);
    expect(Object.keys(a.getAgentMeta())).toEqual(["fake"]);
    expect(await a.removeProvider("fake")).toContain("built-in");
  });

  test("a settings change from a terminal with an old list neither drops nor revives an account", async () => {
    const { a, b } = start();
    const before = b.getState().settings;
    await a.addProvider(dad);
    b.changeSettings({ ...before, density: "compact" });
    expect(ids(a)).toEqual(["claude_dad"]);
    expect(a.getState().settings.density).toBe("compact");
    const withDad = a.getState().settings;
    b.changeSettings({
      ...withDad,
      providers: withDad.providers.map((p) => ({ ...p, enabled: false })),
    });
    expect(a.getState().settings.providers).toEqual([
      { ...dad, enabled: false },
    ]);
    await a.removeProvider("claude_dad");
    b.changeSettings(withDad);
    expect(ids(a)).toEqual([]);
  });
});

describe("model lists", () => {
  test("an agent is asked once, a failure is asked again, and a restart asks again", async () => {
    let asked = 0;
    let fail = true;
    const models: { id: string; name: string }[] = [];
    const { a, agents } = start({
      listModels: async () => {
        asked++;
        if (fail) throw new Error("no network");
        models.push({ id: "m1", name: "Model 1" });
      },
    });
    Object.defineProperty(agents[0]!, "models", { get: () => models });
    expect(await a.listModels("fake", "/")).toBe("no network");
    fail = false;
    expect(await a.listModels("fake", "/")).toBeUndefined();
    expect(await a.listModels("fake", "/")).toBeUndefined();
    expect(asked).toBe(2);
    await a.restartAgent("fake");
    await a.listModels("fake", "/");
    expect(asked).toBe(3);
    expect(await a.listModels("gone", "/")).toBe(
      "This agent is not available.",
    );
  });

  test("the last list is saved and shows after a restart of the service, before the agent answers", async () => {
    const db = openDb(":memory:");
    saveState(db, null, sampleState());
    const models = [{ id: "m1", name: "Model 1" }];
    const first = start({ models }, { db });
    await until(() => Boolean(first.a.getAgentMeta().fake));
    expect(first.a.getAgentMeta().fake!.models).toEqual(models);
    const later = start({ models: [] }, { db });
    await until(() => Boolean(later.a.getAgentMeta().fake));
    expect(later.a.getAgentMeta().fake!.models).toEqual(models);
  });
});
