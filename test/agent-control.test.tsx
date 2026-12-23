// A terminal never runs an agent itself: sign-in, install, accounts and /resume act on the service's agents.
import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { Agent, SavedSession } from "../src/agents/types";
import { App } from "../src/app";
import { PROTOCOL_VERSION } from "../src/core/protocol";
import { createServiceCore } from "../src/core/service";
import { createFakeAgent } from "./fixtures/fake-agent";
import { sampleState } from "./fixtures/sample";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const run of cleanups.splice(0)) await run();
});

const auth = {
  methods: [{ id: "apiKey", label: "API key", kind: "key" as const }],
  status: async () => ({ installed: true, version: "9.9.9", signedIn: true }),
  signIn: async () => {},
  signOut: async () => {},
};
/** The terminal's own copy of an agent: any use of its process is a failure. */
const infoOnly = (id: string, label: string, used: string[]): Agent => {
  const agent = createFakeAgent({ id, label });
  for (const what of ["prompt", "steer", "respond", "cancel", "forget"])
    Object.assign(agent, { [what]: () => void used.push(`${id} ${what}`) });
  return Object.assign(agent, {
    auth,
    open: async () => void used.push(`${id} open`),
    restart: async () => void used.push(`${id} restart`),
    load: async () => void used.push(`${id} load`),
    listSessions: async () => (used.push(`${id} list`), []),
  });
};

async function setup(agent: Partial<Agent>) {
  const state = sampleState();
  const idle = {
    ...state,
    threads: state.threads.map((t) => ({
      ...t,
      status: "idle" as const,
      approval: null,
    })),
  };
  const make = (id: string, label: string) =>
    Object.assign(createFakeAgent({ id, label, tickMs: 1 }), agent);
  const core = createServiceCore({
    agents: [make("fake", "Fake")],
    initialState: idle,
    createAgent: (i) => make(i.id, i.name),
  });
  cleanups.push(() => core.stop());
  const used: string[] = [];
  const terminal = async () => {
    const ui = await testRender(
      <App
        agents={[infoOnly("fake", "Fake", used)]}
        makeAgent={(i) => infoOnly(i.id, i.name, used)}
        initialState={sampleState()}
        skillNames={() => new Set<string>()}
        link={core.connectInMemory({ serialize: true })}
      />,
      { width: 120, height: 36, kittyKeyboard: true },
    );
    cleanups.push(() => ui.renderer.destroy());
    const frame = async () => (
      await Bun.sleep(30),
      await ui.renderOnce(),
      ui.captureCharFrame()
    );
    await frame();
    return { ...ui, frame };
  };
  return { core, used, terminal };
}

test("/resume: loading, the reason of a failure, r tries again, an empty list, then a pick; the terminal's agent is never used", async () => {
  const answers: (() => Promise<SavedSession[]>)[] = [
    () => Promise.reject(new Error("Fake is not signed in.")),
    async () => [{ sessionId: "old-1", title: "fix the build" }],
  ];
  let first: (list: SavedSession[]) => void = () => {};
  const { core, used, terminal } = await setup({
    listSessions: () =>
      answers.shift()?.() ?? new Promise((resolve) => (first = resolve)),
    load: async (_, emit) => emit({ type: "text", delta: "A missing import." }),
  });
  const t = await terminal();
  await t.mockInput.typeText("/resume");
  t.mockInput.pressEnter();
  let f = await t.frame();
  expect(f).toContain("Fake is not signed in.");
  expect(f).toContain("r try again");
  t.mockInput.pressKey("r");
  f = await t.frame();
  expect(f).toContain("fix the build");
  t.mockInput.pressEnter();
  f = await t.frame();
  expect(f).toContain("A missing import.");
  expect(
    core.engine.getState().threads.some((x) => x.sessionId === "old-1"),
  ).toBe(true);

  await t.mockInput.typeText("/resume");
  t.mockInput.pressEnter();
  expect(await t.frame()).toContain("Looking for earlier sessions…");
  first([]);
  expect(await t.frame()).toContain("lists no earlier sessions");
  expect(used).toEqual([]);
});

test("a sign-in change restarts the service's agent, after a question while another terminal's turn runs", async () => {
  const restarts: string[] = [];
  const { core, used, terminal } = await setup({
    restart: async () => void restarts.push("service"),
    prompt: () => new Promise<void>(() => {}),
  });
  const t = await terminal();
  core.engine.send("t2", "another terminal's work");
  t.mockInput.pressKey("F4");
  await t.frame();
  t.mockInput.pressKey("s");
  expect(await t.frame()).toContain(
    "Restart Fake now? Its running turn stops.",
  );
  expect(restarts).toEqual([]);
  t.mockInput.pressKey("y");
  await t.frame();
  expect(restarts).toEqual(["service"]);
  expect(used).toEqual([]);
});

test("an account added in one terminal can be picked for a new thread in another, and a deleted one is gone", async () => {
  const { core, used, terminal } = await setup({});
  const a = await terminal();
  const b = await terminal();
  const client = core.connectInMemory();
  const send = (cmd: object, commandId: string) =>
    client.send({
      v: PROTOCOL_VERSION,
      type: "command",
      commandId,
      cmd: cmd as never,
    });
  send(
    {
      type: "provider-add",
      instance: { id: "claude_dad", agent: "claude", name: "Claude Dad" },
    },
    "1",
  );
  for (const t of [a, b]) {
    t.mockInput.pressKey("n", { ctrl: true });
    await t.frame();
    expect(await t.frame()).toContain("Claude Dad");
  }
  send({ type: "provider-remove", id: "claude_dad" }, "2");
  expect(await a.frame()).not.toContain("Claude Dad");
  expect(await b.frame()).not.toContain("Claude Dad");
  expect(used).toEqual([]);
});
