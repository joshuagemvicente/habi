// Git is asked about the checkout before and after every turn. A slow git must not stop the service, nor let a turn start unchecked.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startingHost, type TaskState } from "../../src/agents/mcp/habi-server";
import { loadState, openDb, saveState } from "../../src/core/db";
import { createEngine, type Engine } from "../../src/core/engine";
import { defaultSettings } from "../../src/core/settings";
import { attachmentOf } from "../../src/workspace/context";
import { manual } from "../fixtures/manual-agent";
import { makeRepo, sh, tempDir } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";

const PATH = process.env.PATH;
const realGit = Bun.which("git")!;
const roots: string[] = [];
const engines: Engine[] = [];
afterEach(() => {
  process.env.PATH = PATH;
  engines.splice(0).forEach((e) => e.detach());
  roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true }));
});

const waitFor = async (ok: () => boolean) => {
  for (const end = Date.now() + 5000; !ok() && Date.now() < end;)
    await Bun.sleep(5);
  expect(ok()).toBe(true);
};

/** Threads a, b (edit) and look (plan mode) in one repository, and `far` in another worktree of it. */
function setup() {
  const root = tempDir();
  roots.push(root);
  const repo = makeRepo(join(root, "repo"));
  const tree = join(root, "tree");
  sh(repo, "worktree", "add", "-qb", "side", tree);
  const sample = sampleState(defaultSettings);
  const main = attachmentOf(sample, repo);
  const known = {
    workspaces: [main.workspace],
    repositories: [main.repository!],
  };
  const far = attachmentOf({ ...sample, ...known }, tree);
  const thread = (id: string, workspaceId: string, plan = false) => ({
    ...sample.threads[0]!,
    ...{ id, sessionId: `s-${id}`, agentId: "manual", workspaceId, plan },
    ...{ status: "idle" as const, messages: [], approval: null },
  });
  const state = {
    ...sample,
    ...known,
    projects: sample.projects.map((p) => ({ ...p, path: repo })),
    workspaces: [main.workspace, far.workspace],
    threads: [
      thread("a", main.workspace.id),
      thread("b", main.workspace.id),
      thread("look", main.workspace.id, true),
      thread("far", far.workspace.id),
    ],
    activeThreadId: "a",
    queues: {},
  };
  const db = openDb(":memory:");
  saveState(db, null, state, true);
  const { agent, turns } = manual("manual");
  const tasks = startingHost(() => [agent]);
  const engine = createEngine({
    ...{ agents: [agent], tasks, initialState: state, db },
    quitTimeoutMs: 1000,
  });
  engines.push(engine);
  // A git that takes `seconds` for every answer.
  const slow = (seconds: number) => {
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nsleep ${seconds}\nexec "${realGit}" "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    process.env.PATH = `${bin}:${PATH}`;
  };
  const threadOf = (id: string) =>
    engine.getState().threads.find((t) => t.id === id)!;
  const queue = (id: string) => engine.getState().queues[id] ?? [];
  const id = main.workspace.id;
  return { repo, tree, db, engine, tasks, turns, slow, threadOf, queue, id };
}

/** The longest time the event loop stood still while `work` ran. */
async function longestStall(work: () => Promise<unknown>) {
  let last = performance.now();
  let longest = 0;
  const beat = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  };
  const timer = setInterval(beat, 5);
  await work();
  beat();
  clearInterval(timer);
  return longest;
}

test("a slow git holds up neither the service nor another thread, at a start, an end and a delegation", async () => {
  const { engine, tasks, turns, slow, threadOf, repo } = setup();
  await engine.send("far", "work");
  slow(0.2); // three answers: 600 ms for each look at a checkout
  let shown = "";
  const stall = {
    start: await longestStall(async () => {
      const sent = engine.send("a", "hello");
      turns[0]!.emit({ type: "text", delta: "still here" });
      await Bun.sleep(100);
      shown = `${turns.length} ${JSON.stringify(threadOf("far").messages)}`;
      await sent;
    }),
    end: await longestStall(async () => {
      void turns[1]!.end();
      await Bun.sleep(10);
      await waitFor(() => !engine.turnsIn(repo).length);
    }),
    delegation: await longestStall(async () => {
      await tasks.delegate("s-a", {
        ...{ requestId: "r", title: "T", prompt: "p", mode: "review" },
      });
    }),
  };
  for (const ms of Object.values(stall)) expect(ms).toBeLessThan(150);
  expect(shown).toStartWith("1 "); // no agent works in a checkout that is not checked yet
  expect(shown).toContain("still here");
  expect(turns.map((t) => t.text)).toEqual([
    "work",
    "hello",
    expect.stringContaining("p"),
  ]);
});

test("a branch switched outside, and a folder that is gone, still stop a start", async () => {
  const { repo, tree, engine, turns, slow, queue } = setup();
  sh(repo, "switch", "-qc", "elsewhere");
  rmSync(tree, { recursive: true });
  slow(0.02);
  expect(await engine.send("a", "hello")).toBe(false);
  expect(engine.whyNotHere("a")).toContain("main → elsewhere");
  expect(await engine.send("far", "hello")).toBe(false);
  expect(engine.whyNotHere("far")).toContain("not available");
  engine.queue("b", "kept");
  engine.sendNow("b", 0);
  await engine.settled();
  expect(queue("b")).toEqual(["kept"]);
  expect(turns).toEqual([]);
});

test("a git that fails does not mark a folder that is there as gone", async () => {
  const { repo, engine, id } = setup();
  const state = () => engine.getState().workspaces.find((w) => w.id === id)!;
  sh(repo, "config", "core.repositoryFormatVersion", "99"); // git refuses to answer
  await engine.observe(id);
  expect(state().state).toBe("ready");
  expect(engine.whyNotHere("a")).toBeUndefined();
  rmSync(repo, { recursive: true });
  await engine.observe(id);
  expect(state().state).toBe("unavailable");
});

test("a switch seen while git still answers is not taken for the state after it", async () => {
  const { engine, turns, slow, id } = setup();
  slow(0.05);
  const sent = engine.send("a", "hello");
  // Something else saves another observation: the first answer is old now, and git is asked again.
  const w = engine.getState().workspaces.find((x) => x.id === id)!;
  engine.commit({
    type: "workspace-put",
    workspaces: [{ ...w, branch: "refs/heads/old" }],
  });
  expect(await sent).toBe(false);
  expect(engine.whyNotHere("a")).toContain("old → main");
  expect(turns).toEqual([]);
});

test("a start that waits for git holds the checkout: no switch, no second edit turn, one turn per thread", async () => {
  const { repo, engine, turns, slow, threadOf, queue } = setup();
  slow(0.03);
  const first = engine.send("a", "one");
  expect(engine.hold(repo)).toBeNull();
  expect(engine.agentBusy("manual")).toBe(true);
  expect(engine.hasActiveTurns()).toBe(true);
  expect(await engine.send("a", "again")).toBe(false);
  expect(await engine.send("b", "two")).toBe(true);
  expect(threadOf("b").waitingCheckout).toBe(true);
  expect(await first).toBe(true);
  expect(turns.map((t) => t.text)).toEqual(["one"]);
  void turns[0]!.end();
  await Bun.sleep(5);
  expect(engine.hold(repo)).toBeNull(); // the branch the turn left is not known yet
  await engine.settled();
  expect(turns.map((t) => t.text)).toEqual(["one", "two"]);
  expect(queue("b")).toEqual([]);
});

test("a stop while git answers: nothing starts, the prompt is not lost, and the checkout is free", async () => {
  const { engine, tasks, turns, slow, threadOf, queue } = setup();
  slow(0.03);
  const sent = engine.send("a", "one");
  await engine.send("b", "two");
  engine.cancel("a");
  expect(await sent).toBe(false); // the terminal gives the text back
  await engine.settled();
  expect(turns.map((t) => t.text)).toEqual(["two"]);

  engine.queue("look", "queued");
  engine.sendNow("look", 0);
  engine.cancel("look");
  await engine.settled();
  expect(queue("look")).toEqual(["queued"]);

  const work = { requestId: "r", title: "T", prompt: "p", mode: "review" };
  const task = tasks.delegate("s-a", { ...work, mode: "review" });
  await waitFor(() => engine.getState().threads.some((t) => t.parentId));
  const child = engine.getState().threads.find((t) => t.parentId)!.id;
  expect(await tasks.cancel("s-a", child)).toMatchObject({
    status: "cancelled",
  });
  expect(await task).toMatchObject({ taskId: child, status: "cancelled" });
  expect(threadOf(child).messages).toEqual([]);

  const gone = engine.send("far", "bye");
  engine.deleteThread("far");
  expect(await gone).toBe(false);
  expect(turns).toHaveLength(1);
});

test("the same request twice at once starts one task", async () => {
  const { tasks, engine, turns, slow } = setup();
  slow(0.03);
  const ask = () =>
    tasks.delegate("s-a", {
      ...{ requestId: "r", title: "T", prompt: "p", mode: "review" },
    });
  const [one, two] = (await Promise.all([ask(), ask()])) as TaskState[];
  expect(two!.taskId).toBe(one!.taskId);
  expect([one, two].filter((t) => t!.duplicate)).toHaveLength(1);
  await engine.settled();
  expect(turns).toHaveLength(1);
});

test("a queued prompt stays saved until its turn begins, also over a quit", async () => {
  const { db, engine, turns, slow } = setup();
  slow(0.1);
  engine.queue("a", "one");
  engine.sendNow("a", 0);
  const saved = () =>
    loadState(db, defaultSettings, setupRoot(engine)).queues.a;
  expect(saved()).toEqual(["one"]);
  const close = db.close;
  db.close = () => {}; // to read it after the quit
  await engine.quit();
  expect(saved()).toEqual(["one"]);
  expect(turns).toEqual([]);
  db.close = close;
});

test("a switch by the turn itself is not someone else's; a message sent meanwhile goes after it", async () => {
  const { repo, engine, turns, slow, threadOf } = setup();
  slow(0.03);
  await engine.send("a", "one");
  sh(repo, "switch", "-qc", "mine");
  void turns[0]!.end();
  await waitFor(() => threadOf("a").status === "idle");
  expect(await engine.send("a", "two")).toBe(true);
  expect(turns.map((t) => t.text)).toEqual(["one", "two"]);
  expect(engine.getState().workspaces[0]).toMatchObject({
    branch: "refs/heads/mine",
  });
  expect(engine.whyNotHere("a")).toBeUndefined();
});

test("a review that starts while the end of a turn is checked does not blame someone else for its switch", async () => {
  const { repo, engine, turns, slow } = setup();
  await engine.send("a", "one");
  sh(repo, "switch", "-qc", "mine");
  slow(0.05);
  const review = engine.send("look", "read"); // asks first, so it can see the switch first
  await Bun.sleep(20);
  void turns[0]!.end();
  expect(await review).toBe(true);
  await engine.settled();
  expect(engine.getState().workspaces[0]!.branch).toBe("refs/heads/mine");
  expect(engine.whyNotHere("a")).toBeUndefined();
});

test("a stop also reaches a message that waits for the end of the turn before it", async () => {
  const { engine, turns, slow, threadOf } = setup();
  await engine.send("a", "one");
  slow(0.05);
  void turns[0]!.end();
  await waitFor(() => threadOf("a").status === "idle");
  expect(engine.busy("a")).toBe(true);
  const sent = engine.send("a", "two");
  engine.cancel("a");
  expect(await sent).toBe(false);
  await engine.settled();
  expect(turns.map((t) => t.text)).toEqual(["one"]);
});

const setupRoot = (engine: Engine) => engine.getState().workspaces[0]!.root;
