// v0.4 section 13: what the task tools promise an agent. The engine with stand-in agents; no agent program runs.
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  startingHost,
  type DelegateInput,
  type HostError,
  type TaskState,
} from "../../src/agents/mcp/habi-server";
import type { Agent } from "../../src/agents/types";
import { loadState, openDb, saveState } from "../../src/core/db";
import { createEngine, type Engine } from "../../src/core/engine";
import { defaultSettings } from "../../src/core/settings";
import { promptBody, TASK_LIMITS } from "../../src/state/tasks";
import type {
  Action,
  AppState,
  Thread,
  Workspace,
} from "../../src/state/types";
import { attachmentOf } from "../../src/workspace/context";
import { after as afterTurn, manual } from "../fixtures/manual-agent";
import { makeRepo, sh } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";

const engines: Engine[] = [];
afterEach(() => engines.splice(0).forEach((e) => e.detach()));

/** Parent threads p1..p3 on agent "main", sessions s1..s3. */
function setup(
  opts: {
    agents?: Agent[];
    db?: Database;
    state?: AppState;
    parent?: Partial<Thread>;
    cancelTimeoutMs?: number;
    onAction?: (action: Action) => void;
  } = {},
) {
  const main = manual("main");
  const agents = [main.agent, ...(opts.agents ?? [])];
  const sample = sampleState(defaultSettings);
  const parent = (n: number): Thread => ({
    ...sample.threads[0]!,
    id: `p${n}`,
    title: `parent ${n}`,
    agentId: "main",
    sessionId: `s${n}`,
    status: "idle",
    messages: [],
    ...opts.parent,
  });
  const initialState = opts.state ?? {
    ...sample,
    threads: [1, 2, 3].map(parent),
    activeThreadId: "p1",
    queues: {},
  };
  if (opts.db && !opts.state) saveState(opts.db, null, initialState, true);
  const tasks = startingHost(() => agents);
  const engine = createEngine({
    agents,
    tasks,
    initialState,
    db: opts.db,
    cancelTimeoutMs: opts.cancelTimeoutMs,
    onAction: opts.onAction,
    quitTimeoutMs: 50,
  });
  engines.push(engine);
  afterTurn.turn = engine.settled;
  let n = 0;
  const delegate = (input: Partial<DelegateInput> = {}, session = "s1") =>
    tasks.delegate(session, {
      requestId: `auto-${++n}`,
      title: "T",
      prompt: "do it",
      mode: "review",
      ...input,
    });
  const thread = (id: string) =>
    engine.getState().threads.find((t) => t.id === id)!;
  return { engine, tasks, turns: main.turns, delegate, thread };
}

const ok = (state: TaskState | HostError): TaskState => {
  if ("error" in state) throw new Error(state.error);
  return state;
};
/** One after another, as an agent's calls come. */
const each = async <T, R>(items: T[], run: (item: T) => Promise<R>) => {
  const out: R[] = [];
  for (const item of items) out.push(await run(item));
  return out;
};
const code = (state: object) => ("code" in state ? state.code : state);
const restart = (db: Database) =>
  loadState(db, defaultSettings, sampleState().projects[0]!.path);

describe("states", () => {
  test("an edit task behind the parent's own turn says queued and why; it runs when the folder is free", async () => {
    const { engine, tasks, turns, delegate } = setup();
    await engine.send("p1", "parent work");
    const { taskId, ...queued } = ok(await delegate({ mode: "edit" }));
    expect(queued).toMatchObject({
      status: "queued",
      waitingFor: "folder-busy",
      runs: [{ run: 1, status: "queued" }],
    });
    expect(turns).toHaveLength(1);
    await turns[0]!.end();
    expect(tasks.status("s1", taskId)).toMatchObject({ status: "running" });
    expect(turns[1]).toMatchObject({ threadId: taskId, text: "do it" });
    await turns[1]!.end("changed a.ts");
    expect(tasks.status("s1", taskId)).toMatchObject({
      status: "done",
      result: "changed a.ts",
    });
    // The end woke the parent, with what it needs to go on.
    expect(turns[2]).toMatchObject({ threadId: "p1" });
    expect(turns[2]!.text).toContain("finished: changed a.ts");
    expect(turns[2]!.text).toContain(`[taskId ${taskId}, run 1]`);
  });

  test("a prompt the user types into a finished child is a run too, not an old 'done'", async () => {
    const { engine, tasks, turns, delegate } = setup();
    const { taskId } = ok(await delegate());
    await turns[0]!.end("first");
    await turns[1]!.end(); // the parent's wake-up
    await engine.send(taskId, "and the tests?");
    expect(tasks.status("s1", taskId)).toMatchObject({
      status: "running",
      run: 2,
    });
    expect(tasks.status("s1", taskId)).not.toHaveProperty("result");
    expect(turns.at(-1)!.text).toBe("and the tests?"); // the user's words, unchanged
    await turns.at(-1)!.end("second");
    expect(tasks.status("s1", taskId)).toMatchObject({
      status: "done",
      result: "second",
    });
  });

  test("a cancel that the agent does not confirm says cancelling, and refuses a follow-up until it ends", async () => {
    const deaf = manual("deaf", { cancel() {} });
    const { tasks, delegate } = setup({
      agents: [deaf.agent],
      cancelTimeoutMs: 20,
    });
    const { taskId } = ok(await delegate({ agent: "deaf" }));
    expect(await tasks.cancel("s1", taskId)).toMatchObject({
      status: "cancelling",
    });
    const more = { requestId: "more", taskId, prompt: "go on" };
    expect(code(await tasks.send("s1", more))).toBe("task_cancelling");
    // It finished instead of stopping: the state says so, and the refused request can be sent now.
    await deaf.turns[0]!.end("finished anyway");
    expect(tasks.status("s1", taskId)).toMatchObject({ status: "done" });
    expect(await tasks.send("s1", more)).toMatchObject({ acceptedRun: 2 });
  });
});

describe("review instructions", () => {
  test("every review child is told to change nothing, with or without a plan mode; the answer says what enforces it", async () => {
    const noPlan = manual("codexlike", { planMode: false });
    const noModes = manual("pilike", { planMode: false, permissions: [] });
    const { turns, delegate, thread } = setup({
      agents: [noPlan.agent, noModes.agent],
      parent: { permission: "full" },
    });
    const started = await each(["main", "codexlike", "pilike"], async (agent) =>
      ok(await delegate({ agent, prompt: "look at a.ts" })),
    );
    expect(started.map((s) => s.reviewEnforcement)).toEqual([
      "agent-plan-mode",
      "agent-supervised-mode",
      "instructions-only",
    ]);
    const prompts = [turns, noPlan.turns, noModes.turns].map((t) => t[0]!);
    for (const p of prompts) {
      expect(p.text).toContain("Do not create, edit, move or delete files");
      expect(promptBody(p.text)).toBe("look at a.ts");
    }
    expect(prompts.map((p) => [p.plan, p.permission])).toEqual([
      [true, "full"], // plan mode wins over the permission mode
      [false, "supervised"],
      [false, "supervised"],
    ]);
    // The user sees in the child's thread exactly what its agent got.
    expect(thread(started[1]!.taskId).messages[0]).toMatchObject({
      role: "user",
      text: prompts[1]!.text,
    });
  });
});

describe("idempotency", () => {
  test("the same request starts one task; other input with its id is a conflict; a new id is new work", async () => {
    const { tasks, turns, delegate } = setup();
    const request = { requestId: "r1", prompt: "look" };
    const first = ok(await delegate(request));
    expect(await delegate(request)).toMatchObject({
      taskId: first.taskId,
      duplicate: true,
    });
    // `wait` is how to answer, not what to do.
    expect(await delegate({ ...request, wait: true })).toMatchObject({
      duplicate: true,
    });
    expect(code(await delegate({ ...request, prompt: "other" }))).toBe(
      "request_conflict",
    );
    // One id space for both tools.
    expect(
      code(
        await tasks.send("s1", {
          requestId: "r1",
          taskId: first.taskId,
          prompt: "look",
        }),
      ),
    ).toBe("request_conflict");
    expect(turns).toHaveLength(1);
    // Another thread's id is its own.
    expect(ok(await delegate(request, "s2")).taskId).not.toBe(first.taskId);
    expect(ok(await delegate({ ...request, requestId: "r2" })).taskId).not.toBe(
      first.taskId,
    );
    expect(turns).toHaveLength(3);
  });

  test("a restart keeps it: the retry finds the interrupted task and starts nothing", async () => {
    const db = openDb(":memory:");
    const before = setup({ db });
    const request = { requestId: "r1", prompt: "look" };
    const { taskId } = ok(await before.delegate(request));
    // A crash: nothing more is saved.
    const after = setup({ db, state: restart(db) });
    expect(await after.delegate(request)).toMatchObject({
      taskId,
      status: "interrupted",
      duplicate: true,
    });
    expect(after.turns).toEqual([]);
    // The prompt of a run that had started survived the crash.
    expect(after.thread(taskId).messages[0]).toMatchObject({ role: "user" });
  });

  test("a deleted child does not free its request", async () => {
    const { engine, turns, delegate } = setup();
    const { taskId } = ok(await delegate({ requestId: "r1" }));
    engine.deleteThread(taskId);
    expect(code(await delegate({ requestId: "r1" }))).toBe("task_deleted");
    expect(turns).toHaveLength(1);
  });

  test("a request that cannot be saved starts nothing, and can be repeated", async () => {
    const db = openDb(":memory:");
    const { engine, turns, delegate } = setup({ db });
    db.run("ALTER TABLE task_requests RENAME TO gone");
    db.run(
      "CREATE TABLE task_requests (parent_id, request_id, intent, task_id, run CHECK (run < 0))",
    );
    const threads = engine.getState().threads.length;
    expect(code(await delegate({ requestId: "r1" }))).toBe("not_saved");
    expect(turns).toEqual([]);
    expect(engine.getState().threads).toHaveLength(threads);
    db.run("DROP TABLE task_requests");
    db.run("ALTER TABLE gone RENAME TO task_requests");
    expect(await delegate({ requestId: "r1" })).toMatchObject({
      status: "running",
    });
  });
});

describe("a worktree habi has no record of", () => {
  const roots: string[] = [];
  afterEach(() =>
    roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })),
  );

  /** p1 works in a repository; the worktree "tree" of it is new to habi. */
  function inRepo(agents: Agent[] = []) {
    const repo = makeRepo();
    roots.push(dirname(repo));
    const tree = join(dirname(repo), "tree");
    sh(repo, "worktree", "add", "-q", "-b", "side", tree);
    const db = openDb(":memory:");
    const sample = sampleState(defaultSettings);
    const at = attachmentOf(sample, repo);
    const state: AppState = {
      ...sample,
      projects: sample.projects.map((p) => ({ ...p, path: repo })),
      workspaces: [at.workspace],
      repositories: [], // the task brings this record too
      threads: [
        {
          ...sample.threads[0]!,
          id: "p1",
          agentId: "main",
          sessionId: "s1",
          status: "idle",
          messages: [],
          workspaceId: at.workspace.id,
          subdir: "",
        },
      ],
      activeThreadId: "p1",
      queues: {},
    };
    saveState(db, null, state, true);
    const actions: Action[] = [];
    const saved = () =>
      ["workspaces", "repositories", "threads", "task_requests"].map(
        (table) => db.query(`SELECT * FROM ${table}`).all().length,
      );
    const s = setup({ db, state, agents, onAction: (a) => actions.push(a) });
    return { ...s, db, repo, tree, actions, saved };
  }

  test("a full queue refuses the task and leaves no record; the same request is accepted later", async () => {
    const { engine, tasks, turns, delegate, tree, actions, saved } = inRepo();
    const all = await each(Array(20).fill({}), async () =>
      ok(await delegate({ worktree: tree })),
    );
    const other = join(dirname(tree), "other");
    sh(tree, "worktree", "add", "-q", "-b", "other", other);
    const before = engine.getState();
    const rows = saved();
    actions.length = 0;
    const request = { requestId: "r1", worktree: other };
    expect(code(await delegate(request))).toBe("queue_full");
    expect(actions).toEqual([]);
    expect(engine.getState()).toBe(before);
    expect(saved()).toEqual(rows);

    await tasks.cancel("s1", all[19]!.taskId);
    const { taskId } = ok(await delegate(request));
    expect(await delegate(request)).toMatchObject({ taskId, duplicate: true });
    expect(engine.getState().workspaces.map((w) => w.root)).toContain(other);
    expect(turns.some((t) => t.threadId === taskId)).toBe(false); // it waits
  });

  test("a request that cannot be saved leaves no record; a retry saves all of it before the agent starts", async () => {
    let atStart: unknown;
    const spy = manual("spy");
    const prompt = spy.agent.prompt;
    spy.agent.prompt = (input, emit) => {
      const { workspaces, repositories, threads } = restart(db);
      const child = threads.find((t) => t.parentId)!;
      atStart = {
        root: workspaces.find((w) => w.id === child.workspaceId)?.root,
        repositories: repositories.length,
        requests: db.query("SELECT task_id FROM task_requests").all(),
      };
      return prompt(input, emit);
    };
    const { engine, delegate, db, tree, actions, saved } = inRepo([spy.agent]);
    const before = engine.getState();
    const rows = saved();
    const request = {
      requestId: "r1",
      agent: "spy",
      mode: "edit",
      worktree: tree,
    } as const;
    db.run(
      "CREATE TRIGGER full BEFORE INSERT ON task_requests BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    expect(code(await delegate(request))).toBe("not_saved");
    expect(actions).toEqual([]);
    expect(engine.getState()).toBe(before);
    expect(saved()).toEqual(rows);
    expect(spy.turns).toEqual([]);

    db.run("DROP TRIGGER full");
    const { taskId, folder } = ok(await delegate(request));
    expect(folder).toBe(tree);
    expect(actions[0]).toMatchObject({
      type: "task-start",
      thread: { id: taskId },
      workspaces: [{ root: tree }],
    });
    expect(atStart).toEqual({
      root: tree,
      repositories: 1,
      requests: [{ task_id: taskId }],
    });
  });

  test("a folder that became a worktree is not taken over by a request that is refused", async () => {
    const { engine, delegate, db, tree, actions } = inRepo();
    const [known] = engine.getState().workspaces;
    const { repositoryId, branch, head, ...plain } = known!;
    const folder = { ...plain, id: "plain", root: tree, kind: "folder" };
    engine.commit({ type: "workspace-put", workspaces: [folder as Workspace] });
    const before = engine.getState();
    actions.length = 0;
    db.run(
      "CREATE TRIGGER full BEFORE INSERT ON task_requests BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    expect(code(await delegate({ worktree: tree }))).toBe("not_saved");
    expect(actions).toEqual([]);
    expect(engine.getState()).toBe(before);
  });

  test("two requests at once for one new worktree share its record, and only one edits", async () => {
    const { engine, turns, delegate, tree } = inRepo();
    const edit = { mode: "edit", worktree: tree } as const;
    await Promise.all([delegate(edit), delegate(edit)]);
    await engine.settled();
    const { workspaces } = engine.getState();
    expect(workspaces.filter((w) => w.root === tree)).toHaveLength(1);
    expect(turns).toHaveLength(1);
  });

  test("an edit waits for the turn that edits there; a branch switched since is noticed and refused", async () => {
    const { engine, turns, delegate, tree, thread } = inRepo();
    const edit = { mode: "edit", worktree: tree } as const;
    const first = ok(await delegate(edit));
    expect(await delegate(edit)).toMatchObject({ waitingFor: "folder-busy" });
    expect(turns).toHaveLength(1);
    sh(tree, "switch", "-q", "-c", "elsewhere");
    const threads = engine.getState().threads.length;
    expect(await delegate(edit)).toMatchObject({
      code: "invalid_worktree",
      error: expect.stringContaining("changed externally: side → elsewhere"),
    });
    expect(engine.getState().threads).toHaveLength(threads);
    // The user continues on it in /workspace, so the known record keeps what changed.
    const { workspaceId } = thread(first.taskId);
    expect(
      engine.getState().workspaces.find((w) => w.id === workspaceId)?.changed,
    ).toEqual({ from: "side", to: "elsewhere" });
  });
});

describe("limits", () => {
  test("a loop of 42 calls runs 4, queues 16 and refuses the rest with what to do", async () => {
    const { tasks, turns, delegate } = setup();
    const all = await each(Array(42).fill({}), () => delegate());
    const count = (status: string) =>
      all.filter((t) => "status" in t && t.status === status).length;
    expect([count("running"), count("queued")]).toEqual([
      TASK_LIMITS.runningPerThread,
      TASK_LIMITS.queuedPerThread,
    ]);
    expect(all[4]).toMatchObject({ waitingFor: "thread-limit" });
    expect(all[41]).toMatchObject({
      code: "queue_full",
      error: expect.stringContaining("Nothing was started. End your turn"),
    });
    expect(turns).toHaveLength(4);
    // A place that opens goes to the oldest one that waits.
    await turns[0]!.end();
    const children = turns.filter((t) => t.threadId !== "p1");
    expect(children).toHaveLength(5);
    expect(children[4]!.threadId).toBe(ok(all[4]!).taskId);
    // Cancelling a queued one gives its place back without a turn.
    const last = ok(all[19]!).taskId;
    expect(await tasks.cancel("s1", last)).toMatchObject({
      status: "cancelled",
    });
    expect(turns.some((t) => t.threadId === last)).toBe(false);
  });

  test("one agent takes 6 at once and the service 12; a free place goes to the parent with the fewest", async () => {
    const others = ["b", "c"].map((id) => manual(id));
    const { turns, delegate } = setup({ agents: others.map((o) => o.agent) });
    const four = (session: string, agent: string) =>
      each(Array(4).fill({}), async () =>
        ok(await delegate({ agent }, session)),
      );
    await four("s1", "b");
    const second = await four("s2", "b");
    expect(second.map((t) => t.waitingFor)).toEqual([
      undefined,
      undefined,
      "agent-limit",
      "agent-limit",
    ]);
    await four("s3", "c");
    // 4 + 2 + 4 run. p2 may run two more, on an agent with room: then the service is full.
    expect(
      await each(
        ["c", "c"],
        async (agent) => ok(await delegate({ agent }, "s2")).status,
      ),
    ).toEqual(["running", "running"]);
    // p1 asked first, but has four children at work already.
    const late = ok(await delegate({ agent: "b" }, "s1"));
    expect(late.waitingFor).toBe("thread-limit");
    // One of p1's ends: 11 run, "b" has a free place. p1 (3) goes before p2 (4).
    await others[0]!.turns[0]!.end();
    expect(others[0]!.turns.at(-1)!.threadId).toBe(late.taskId);
    expect(turns.map((t) => t.threadId)).toEqual(["p1"]); // the wake-up is not counted or held back
  });

  test("the user's own turns are not held back, and quit starts nothing that waits", async () => {
    const db = openDb(":memory:");
    const { engine, turns, delegate } = setup({ db });
    const all = await each(Array(5).fill({}), async () => ok(await delegate()));
    expect(await engine.send(all[4]!.taskId, "now, please")).toBe(true); // a fifth child turn, by the user
    expect(turns).toHaveLength(5);
    await engine.quit();
    expect(turns).toHaveLength(5);
  });
});

describe("finding tasks", () => {
  test("list_tasks gives the caller's own tasks only, the newest first", async () => {
    const { tasks, turns, delegate } = setup();
    const ids = await each(
      ["a", "b"],
      async (title) => ok(await delegate({ title })).taskId,
    );
    const other = ok(await delegate({}, "s2")).taskId;
    await turns[0]!.end("found it");
    const list = tasks.list("s1") as TaskState[];
    expect(list.map((t) => [t.taskId, t.title, t.status])).toEqual([
      [ids[1]!, "b", "running"],
      [ids[0]!, "a", "done"],
    ]);
    expect(tasks.context("s1")).toMatchObject({
      thread: { id: "p1", isChildTask: false },
      tasks: { running: 1, queued: 0, total: 2 },
    });
    // Not another thread's task, by any tool.
    const input = { requestId: "x", taskId: other, prompt: "hi" };
    for (const answer of [
      tasks.status("s1", other),
      await tasks.cancel("s1", other),
      await tasks.wait("s1", other, 1),
      await tasks.send("s1", input),
      await tasks.send("s1", { ...input, taskId: "p2" }), // nor another thread itself
    ])
      expect(code(answer)).toBe("unknown_task");
    expect(tasks.status("s2", other)).toMatchObject({ status: "running" });
    expect(code(tasks.list("nobody"))).toBe("unknown_caller");
  });

  test("a child has no use of the tools, even with a session of its own", async () => {
    const { tasks, turns, delegate } = setup();
    const { taskId } = ok(await delegate());
    turns[0]!.emit({ type: "session", sessionId: "s-child" });
    for (const answer of [
      await delegate({}, "s-child"),
      tasks.list("s-child"),
      await tasks.send("s-child", { requestId: "x", taskId, prompt: "me" }),
    ])
      expect(code(answer)).toBe("child_thread");
  });
});

describe("follow-ups", () => {
  test("a finished child goes on in its own thread; a retry sends nothing twice; the writer is named", async () => {
    const { engine, tasks, turns, delegate, thread } = setup();
    const { taskId } = ok(await delegate());
    turns[0]!.emit({ type: "session", sessionId: "child-session" });
    await turns[0]!.end("two findings");
    await turns[1]!.end();
    const threads = engine.getState().threads.length;
    const input = { requestId: "f1", taskId, prompt: "show finding 2" };
    expect(await tasks.send("s1", input)).toMatchObject({
      status: "running",
      run: 2,
      acceptedRun: 2,
    });
    expect(await tasks.send("s1", input)).toMatchObject({
      acceptedRun: 2,
      duplicate: true,
    });
    expect(turns).toHaveLength(3);
    expect(turns[2]).toMatchObject({
      threadId: taskId,
      sessionId: "child-session",
      plan: true,
    });
    expect(turns[2]!.text).toContain("Follow-up from main, the agent that");
    expect(turns[2]!.text).toContain("The user did not write it.");
    expect(turns[2]!.text).toContain("change nothing"); // still a review
    expect(promptBody(turns[2]!.text)).toBe("show finding 2");
    expect(engine.getState().threads).toHaveLength(threads);
    await turns[2]!.end("here");
    expect(turns[3]!.text).toContain(`[taskId ${taskId}, run 2]`);
    expect(thread(taskId).task!.runs!.map((r) => r.status)).toEqual([
      "done",
      "done",
    ]);
  });

  test("a child at work gets it after its run, also while it waits for an approval, which stays open", async () => {
    const { tasks, turns, delegate, thread } = setup();
    const { taskId } = ok(await delegate());
    const request = { id: "q", toolCallId: "c", title: "Run rm", options: [] };
    turns[0]!.emit({ type: "approval-request", request });
    await Bun.sleep(60); // the event buffer
    expect(tasks.status("s1", taskId)).toMatchObject({
      status: "waiting-approval",
      waitingOn: expect.stringContaining("user"),
    });
    const sent = ok(
      await tasks.send("s1", {
        requestId: "f1",
        taskId,
        prompt: "yes, allow it",
      }),
    );
    expect(sent.runs[1]).toMatchObject({ run: 2, status: "queued" });
    expect(thread(taskId).approval).toEqual(request);
    expect(turns).toHaveLength(1);
    await turns[0]!.end("one");
    const next = turns.find((t) => t.threadId === taskId && t !== turns[0])!;
    expect(promptBody(next.text)).toBe("yes, allow it");
    // Each run reports its own result.
    expect(turns.find((t) => t.threadId === "p1")!.text).toContain("one");
  });

  test("a run that fails or is cancelled takes the queued follow-ups with it, and the report says so", async () => {
    const { tasks, turns, delegate } = setup();
    const failing = ok(await delegate()).taskId;
    await tasks.send("s1", {
      requestId: "f1",
      taskId: failing,
      prompt: "more",
    });
    await turns[0]!.fail("usage limit");
    expect(tasks.status("s1", failing)).toMatchObject({
      status: "failed",
      result: "usage limit",
      runs: [{ status: "failed" }, { status: "cancelled" }],
    });
    expect(turns[1]!.text).toContain("1 queued follow-up was not sent");
    const stopped = ok(await delegate()).taskId;
    await tasks.send("s1", {
      requestId: "f2",
      taskId: stopped,
      prompt: "more",
    });
    expect(await tasks.cancel("s1", stopped)).toMatchObject({
      status: "cancelled",
      runs: [{ status: "cancelled" }, { status: "cancelled" }],
    });
    expect(turns.filter((t) => t.threadId === stopped)).toHaveLength(1);
    // Cancelling again changes nothing; a new follow-up starts it again.
    expect(await tasks.cancel("s1", stopped)).toMatchObject({
      status: "cancelled",
    });
    const again = { requestId: "f3", taskId: stopped, prompt: "differently" };
    expect(await tasks.send("s1", again)).toMatchObject({
      status: "running",
      acceptedRun: 3,
    });
  });

  test("it cannot widen what the child may do, nor go around plan mode or an agent that is off", async () => {
    const { engine, tasks, turns, delegate, thread } = setup({
      parent: { permission: "full" },
    });
    const { taskId } = ok(await delegate({ mode: "edit" }));
    await turns[0]!.end();
    await turns[1]!.end();
    expect(thread(taskId).permission).toBe("full");
    engine.dispatch({ type: "permission-cycle", threadId: "p1" }); // full → supervised
    const send = (requestId: string) =>
      tasks.send("s1", { requestId, taskId, prompt: "more" });
    expect(await send("f1")).toMatchObject({ acceptedRun: 2 });
    expect(turns[2]!.permission).toBe("supervised");
    await turns[2]!.end();
    await turns[3]!.end();
    engine.togglePlan("p1");
    expect(code(await send("f2"))).toBe("plan_mode");
    engine.togglePlan("p1");
    engine.changeSettings({
      ...engine.getState().settings,
      providers: [{ id: "main", enabled: false }],
    });
    expect(code(await send("f3"))).toBe("agent_unavailable");
    expect(turns).toHaveLength(4);
  });
});

describe("restart", () => {
  test("queued and running tasks are interrupted, keep their prompts, and start again only when the parent says so", async () => {
    const db = openDb(":memory:");
    const before = setup({ db });
    await before.engine.send("p1", "parent work");
    const prompt = "add the flag\n\n---\n\nkeep the old name"; // a Markdown rule is not habi's mark
    const review = ok(await before.delegate({ title: "R" })).taskId;
    const edit = ok(
      await before.delegate({ title: "E", mode: "edit", prompt }),
    ).taskId;
    const state = restart(db);
    const after = setup({ db, state });
    expect(after.turns).toEqual([]);
    expect(after.engine.hasActiveTurns()).toBe(false);
    expect(
      (after.tasks.list("s1") as TaskState[]).map((t) => [t.title, t.status]),
    ).toEqual([
      ["E", "interrupted"],
      ["R", "interrupted"],
    ]);
    expect(state.queues.p1).toHaveLength(2); // the parent reads it when the user goes on
    // The edit child never got its task: the follow-up brings it.
    await after.tasks.send("s1", {
      requestId: "c1",
      taskId: edit,
      prompt: "go on",
    });
    expect(after.turns[0]!.text).toContain(prompt);
    expect(after.turns[0]!.text).toContain("go on");
    await after.tasks.send("s1", {
      requestId: "c2",
      taskId: review,
      prompt: "go on",
    });
    expect(promptBody(after.turns[1]!.text)).toBe("go on");
  });

  test("a clean quit interrupts too, and does not call it a cancel", async () => {
    const path = `${process.env.TMPDIR ?? "/tmp"}/habi-quit-${crypto.randomUUID()}.db`;
    const { engine, delegate } = setup({ db: openDb(path) });
    const { taskId } = ok(await delegate());
    await engine.quit();
    const db = openDb(path);
    expect(restart(db).threads.find((t) => t.id === taskId)!.task!.status).toBe(
      "interrupted",
    );
    db.close();
  });
});

test("wait: a repeated call waits for the same task, and no wake-up follows", async () => {
  const { tasks, turns, delegate } = setup();
  const { taskId } = ok(await delegate());
  const waits = [1, 2].map(() => tasks.wait("s1", taskId, 1000));
  await turns[0]!.end("seen");
  for (const w of waits)
    expect(await w).toMatchObject({ status: "done", result: "seen" });
  expect(turns).toHaveLength(1);
});
