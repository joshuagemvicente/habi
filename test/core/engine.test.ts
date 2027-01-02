// Headless unit tests for the orchestrator engine (src/core/engine.ts) — zero React, zero OpenTUI.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startingHost } from "../../src/agents/mcp/habi-server";
import { createFakeAgent } from "../fixtures/fake-agent";
import type { Agent, AgentEvent } from "../../src/agents/types";
import { makeRepo, sh } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";
import { loadMessages, openDb, saveState } from "../../src/core/db";
import { createEngine } from "../../src/core/engine";
import { attachmentOf } from "../../src/workspace/context";
import { defaultSettings } from "../../src/core/settings";

const waitFor = async (ok: () => boolean, ms = 1500) => {
  const deadline = Date.now() + ms;
  while (!ok() && Date.now() < deadline) await Bun.sleep(10);
  expect(ok()).toBe(true);
};

describe("createEngine (headless orchestrator)", () => {
  test("send streams events, persists completed turns to SQLite, and notifies background threads only", async () => {
    const db = openDb(":memory:");
    const agent = createFakeAgent({ tickMs: 1 });
    const notices: string[] = [];
    const initial = sampleState(defaultSettings);
    saveState(db, null, initial, true);
    const engine = createEngine({
      agents: [agent],
      initialState: initial,
      db,
      onNotify: (msg) => notices.push(msg),
    });

    // Send on background thread t4 (active is t1): should notify when done.
    expect(await engine.send("t4", "hello background")).toBe(true);
    await waitFor(
      () =>
        engine.getState().threads.find((t) => t.id === "t4")?.status === "idle",
    );
    expect(notices).toEqual(["bump deps finished"]);

    // Reload from SQLite: the turn was persisted.
    expect(
      loadMessages(db, "t4").some(
        (m) => m.role === "user" && m.text === "hello background",
      ),
    ).toBe(true);
    engine.detach();
    db.close();
  });

  test("a session closes a while after its turn: later while a terminal shows the thread, never during a turn", async () => {
    const released: string[] = [];
    let can = true;
    let finish!: () => void;
    const agent: Agent = {
      ...createFakeAgent({ tickMs: 1 }),
      prompt: (_request, emit) =>
        new Promise<void>((resolve) => {
          finish = () => (emit({ type: "done", reason: "end" }), resolve());
        }),
      release: async (id) => (released.push(id), can),
    };
    let viewed = true;
    const engine = createEngine({
      agents: [agent],
      initialState: sampleState(defaultSettings),
      isViewed: (id) => viewed && id === "t4",
      restMs: { idle: 40, viewed: 400 },
    });
    const ended = () =>
      waitFor(
        () =>
          engine.getState().threads.find((t) => t.id === "t4")?.status ===
          "idle",
      );
    expect(await engine.send("t4", "one")).toBe(true);
    await Bun.sleep(100);
    expect(released).toEqual([]); // the turn runs
    finish();
    await ended();
    await Bun.sleep(150);
    expect(released).toEqual([]); // on screen
    await waitFor(() => released.length === 1);

    viewed = false;
    can = false;
    expect(await engine.send("t4", "two")).toBe(true);
    finish();
    await ended();
    await waitFor(() => released.length === 3); // refused: it asks again
    can = true;
    await waitFor(() => released.length === 4);
    await Bun.sleep(100);
    expect(new Set(released)).toEqual(new Set(["t4"]));
    expect(released).toHaveLength(4);
    engine.detach();
  });

  test("a look at a thread with a history starts no agent once the agent is known; typing does", async () => {
    const opened: string[] = [];
    const agent: Agent = {
      ...createFakeAgent({ tickMs: 1 }),
      commands: [],
      open: async (request) => void opened.push(request.threadId),
    };
    const engine = createEngine({
      agents: [agent],
      initialState: sampleState(defaultSettings),
    });
    engine.openThread("t4"); // the first one: its commands and models are not known yet
    expect(opened).toEqual(["t4"]);
    agent.commands.push({ name: "init", description: "Set up" });
    engine.openThread("t4");
    expect(opened).toEqual(["t4"]);
    engine.openThread("t4", true);
    expect(opened).toEqual(["t4", "t4"]);
    engine.detach();
  });

  test("a goal that was stopped: its session stays open, and typing does not start the agent", async () => {
    const calls: string[] = [];
    let finish!: (reason: "end" | "cancelled") => void;
    const agent: Agent = {
      ...createFakeAgent({ tickMs: 1 }),
      open: async () => void calls.push("open"),
      prompt: (_request, emit) =>
        new Promise<void>((resolve) => {
          finish = (reason) => (emit({ type: "done", reason }), resolve());
        }),
      release: async () => (calls.push("release"), true),
    };
    const engine = createEngine({
      agents: [agent],
      initialState: sampleState(defaultSettings),
      restMs: { idle: 20, viewed: 20 },
    });
    expect(await engine.send("t4", "/goal all tests pass")).toBe(true);
    finish("cancelled");
    await Bun.sleep(120);
    engine.openThread("t4", true);
    expect(calls).toEqual([]);
    expect(await engine.send("t4", "go on")).toBe(true);
    finish("end");
    await waitFor(() => calls.includes("release"));
    engine.detach();
  });

  test("delegate_task serializes edit children per folder while running review children immediately", async () => {
    let finishParent!: () => void;
    let finishChild!: () => void;
    const started: string[] = [];
    const base = createFakeAgent({ tickMs: 1 });
    const agent: Agent = {
      ...base,
      id: "claude",
      label: "Claude Code",
      prompt(req, emit) {
        started.push(`${req.threadId}:${req.text}`);
        if (req.text === "parent") {
          emit({ type: "session", sessionId: "sess-parent" });
          return new Promise<void>((resolve) => {
            finishParent = () => {
              emit({ type: "done", reason: "end" });
              resolve();
            };
          });
        }
        return new Promise<void>((resolve) => {
          finishChild = () => {
            emit({ type: "text", delta: "child done" });
            emit({ type: "done", reason: "end" });
            resolve();
          };
        });
      },
    };
    const agents = [agent];
    const tasks = startingHost(() => agents);
    const baseState = sampleState(defaultSettings);
    const initial = {
      ...baseState,
      threads: [
        { ...baseState.threads[0]!, agentId: "claude" },
        ...baseState.threads.slice(1),
      ],
    };
    const engine = createEngine({ agents, tasks, initialState: initial });

    await engine.send("t1", "parent");
    await waitFor(() => started.includes("t1:parent"));

    // Delegate an edit child: waits because parent is editing in the same folder.
    const edit = await tasks.delegate("sess-parent", {
      requestId: "r-edit",
      title: "Edit child",
      prompt: "do edit",
      mode: "edit",
    });
    expect("taskId" in edit).toBe(true);
    if (!("taskId" in edit)) throw new Error("expected taskId");
    await Bun.sleep(20);
    expect(started.some((s) => s.endsWith(":do edit"))).toBe(false);

    // Delegate a review child: runs immediately in parallel.
    const review = await tasks.delegate("sess-parent", {
      requestId: "r-review",
      title: "Review child",
      prompt: "do review",
      mode: "review",
    });
    expect("taskId" in review).toBe(true);
    await waitFor(() => started.some((s) => s.endsWith("do review")));

    // Finish parent: edit child now starts automatically.
    finishParent();
    await waitFor(() => started.some((s) => s.endsWith(":do edit")));
    finishChild();
    engine.detach();
  });

  test("top-level threads in one checkout take turns in order; another worktree works at the same time", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "habi-shared-")));
    const repo = makeRepo(join(root, "repo"));
    const tree = join(root, "tree");
    sh(repo, "worktree", "add", "-q", "-b", "side", tree);
    const started: string[] = [];
    const finish: Record<string, () => void> = {};
    const agent: Agent = {
      ...createFakeAgent({ tickMs: 1 }),
      prompt: ({ threadId, cwd }) => {
        started.push(`${threadId} ${cwd}`);
        return new Promise<void>((done) => (finish[threadId] = done));
      },
    };
    const s = sampleState();
    const threads = (
      [
        ["a", repo, false],
        ["b", join(repo, "packages/api"), false],
        ["c", repo, false],
        ["plan", repo, true],
        ["d", tree, false],
      ] as const
    ).map(([id, , plan]) => ({
      ...s.threads[0]!,
      id,
      projectId: id,
      status: "idle" as const,
      approval: null,
      messages: [],
      plan,
    }));
    const paths = [repo, join(repo, "packages/api"), repo, repo, tree];
    const engine = createEngine({
      agents: [agent],
      initialState: {
        ...s,
        projects: threads.map((t, i) => ({
          ...s.projects[0]!,
          id: t.id,
          path: paths[i]!,
        })),
        threads,
      },
    });
    const thread = (id: string) =>
      engine.getState().threads.find((t) => t.id === id)!;
    for (const t of threads)
      expect(await engine.send(t.id, `for ${t.id}`)).toBe(true);
    expect(started).toEqual([`a ${repo}`, `plan ${repo}`, `d ${tree}`]);
    expect(thread("b").waitingCheckout).toBe(true);
    expect(engine.getState().queues.b).toEqual(["for b"]);
    expect(engine.hold(repo)).toBeNull(); // no switch or removal under a turn

    finish.a!();
    await waitFor(() => started.length === 4);
    expect(started[3]).toBe(`b ${join(repo, "packages/api")}`);
    expect(thread("b").waitingCheckout).toBeUndefined();
    expect(thread("c").waitingCheckout).toBe(true);

    engine.cancel("c"); // it gives up its place, and keeps its message
    expect(thread("c").waitingCheckout).toBeUndefined();
    expect(engine.getState().queues.c).toHaveLength(1);
    finish.b!();
    await Bun.sleep(30);
    expect(started).toHaveLength(4);
    engine.detach();
    rmSync(root, { recursive: true });
  });

  test("delegate_task passes effort and a worktree; only a worktree of the project is accepted", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "habi-wt-")));
    const [repo, tree, other] = ["repo", "tree", "other"].map((d) =>
      join(root, d),
    ) as [string, string, string];
    mkdirSync(other);
    const git = (...args: string[]) =>
      expect(Bun.spawnSync(["git", ...args]).exitCode).toBe(0);
    git("init", "-q", repo);
    git(
      ...["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t"],
      ...["commit", "-q", "--allow-empty", "-m", "x"],
    );
    git("-C", repo, "worktree", "add", "-q", "-b", "side", tree);

    const seen: { cwd: string; effort?: string }[] = [];
    const agent: Agent = {
      ...createFakeAgent({ tickMs: 1 }),
      async prompt({ cwd, effort }, emit) {
        seen.push({ cwd, effort });
        emit({ type: "done", reason: "end" });
      },
    };
    const sample = sampleState(defaultSettings);
    const tasks = startingHost(() => [agent]);
    const engine = createEngine({
      agents: [agent],
      tasks,
      initialState: {
        ...sample,
        projects: sample.projects.map((p) => ({ ...p, path: repo })),
        threads: [{ ...sample.threads[0]!, sessionId: "s" }],
      },
    });
    const delegate = (worktree: string) =>
      tasks.delegate("s", {
        ...{ title: "T", prompt: "p", mode: "edit", effort: "medium" },
        requestId: worktree,
        worktree,
      } as const);
    expect(await delegate(other)).toMatchObject({
      error: expect.stringContaining("not a git worktree"),
    });
    expect(await delegate(join(root, "missing"))).toHaveProperty("error");
    expect(seen).toEqual([]);
    const started = await delegate(tree);
    if (!("taskId" in started)) throw new Error(started.error);
    await waitFor(() => seen.length > 0);
    expect(seen[0]).toEqual({ cwd: tree, effort: "medium" });
    // After the task ends, the child keeps its folder.
    await waitFor(
      () =>
        engine.getState().threads.find((t) => t.id === started.taskId)?.task
          ?.status === "done",
    );
    expect(await engine.send(started.taskId, "more")).toBe(true);
    await waitFor(() => seen.some((s, i) => i > 0 && s.cwd === tree));
    engine.detach();
    rmSync(root, { recursive: true, force: true });
  });

  test("a subagent of a thread in a worktree works there too, in the same subfolder; not when it is gone", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "habi-wt-")));
    const repo = makeRepo(join(root, "repo"));
    const tree = join(root, "tree");
    sh(repo, "worktree", "add", "-q", "-b", "side", tree);
    const seen: string[] = [];
    const agent: Agent = {
      ...createFakeAgent({ tickMs: 1 }),
      async prompt({ cwd }, emit) {
        seen.push(cwd);
        emit({ type: "done", reason: "end" });
      },
    };
    const sample = sampleState(defaultSettings);
    const at = attachmentOf(sample, join(tree, "packages/api"));
    const tasks = startingHost(() => [agent]);
    const engine = createEngine({
      agents: [agent],
      tasks,
      initialState: {
        ...sample,
        projects: sample.projects.map((p) => ({ ...p, path: repo })),
        workspaces: [at.workspace],
        repositories: [at.repository!],
        threads: [
          {
            ...sample.threads[0]!,
            sessionId: "s",
            workspaceId: at.workspace.id,
            subdir: at.subdir,
          },
        ],
      },
    });
    const task = {
      requestId: "cwd-1",
      title: "T",
      prompt: "p",
      mode: "edit",
    } as const;
    expect(await tasks.delegate("s", task)).toHaveProperty("taskId");
    await waitFor(() => seen.length > 0);
    // The parent's own turn with the result runs there as well.
    await waitFor(() =>
      engine.getState().threads.every((t) => t.status === "idle"),
    );
    expect([...new Set(seen)]).toEqual([join(tree, "packages/api")]);
    rmSync(tree, { recursive: true });
    expect(
      await tasks.delegate("s", { ...task, requestId: "cwd-2" }),
    ).toHaveProperty("error");
    engine.detach();
    rmSync(root, { recursive: true, force: true });
  });

  test("delegate_task refuses an effort the model does not have, but not by another model's levels", async () => {
    const prompts: string[] = [];
    const agent: Agent = {
      ...createFakeAgent({ tickMs: 1 }),
      models: [
        { id: "small", name: "Small" },
        { id: "big", name: "Big" },
      ],
      efforts: [{ id: "low", name: "Low" }],
      effortsModel: "small", // the last session used it
      async prompt({ model, effort }, emit) {
        prompts.push(`${model} ${effort}`);
        emit({ type: "done", reason: "end" });
      },
    };
    const sample = sampleState(defaultSettings);
    const tasks = startingHost(() => [agent]);
    const engine = createEngine({
      agents: [agent],
      tasks,
      initialState: {
        ...sample,
        threads: [{ ...sample.threads[0]!, sessionId: "s" }],
      },
    });
    const delegate = (model: string, effort: string) =>
      tasks.delegate("s", {
        ...{ title: "T", prompt: "p", mode: "review" },
        requestId: `${model} ${effort}`,
        model,
        effort,
      } as const);
    expect(await delegate("small", "high")).toEqual({
      code: "unknown_effort",
      error: 'Unknown effort "high" for small. Valid ids: low.',
    });
    expect(prompts).toEqual([]);
    expect(await delegate("small", "low")).toHaveProperty("taskId");
    expect(await delegate("big", "high")).toHaveProperty("taskId");
    await waitFor(() => prompts.includes("big high"));
    expect(prompts).toContain("small low");
    engine.detach();
  });

  test("sendNow cancels the active turn and runs the chosen prompt; a second sendNow keeps the first at front", async () => {
    const base = createFakeAgent({ tickMs: 1 });
    const cancels: string[] = [];
    const prompts: string[] = [];
    const resolvers: (() => void)[] = [];
    const agent: Agent = {
      ...base,
      prompt(req, emit) {
        prompts.push(req.text);
        return new Promise<void>((resolve) => {
          resolvers.push(() => {
            emit({
              type: "done",
              reason: cancels.length ? "cancelled" : "end",
            });
            resolve();
          });
        });
      },
      cancel(threadId) {
        cancels.push(threadId);
      },
    };
    const engine = createEngine({
      agents: [agent],
      initialState: sampleState(defaultSettings),
    });
    await engine.send("t1", "first");
    engine.queue("t1", "alpha");
    engine.queue("t1", "bravo");

    engine.sendNow("t1", 1); // bravo
    expect(engine.getState().queues["t1"]).toEqual(["bravo", "alpha"]); // saved until its turn begins
    engine.sendNow("t1", 1); // alpha goes before it
    expect(engine.getState().queues["t1"]).toEqual(["alpha", "bravo"]);

    resolvers.shift()!(); // end "first"
    await waitFor(() => prompts.includes("alpha"));
    expect(prompts).toEqual(["first", "alpha"]);
    expect(engine.getState().queues["t1"]).toEqual(["bravo"]);
    engine.detach();
  });

  test("sendNow while the turn is still starting stops it and goes next; Esc after it, or taking it out, sends nothing", async () => {
    const base = createFakeAgent({ tickMs: 1 });
    const prompts: string[] = [];
    let end = () => {};
    const agent: Agent = {
      ...base,
      prompt: (req, emit) => (
        prompts.push(req.text),
        new Promise<void>((resolve) => {
          end = () => (emit({ type: "done", reason: "cancelled" }), resolve());
        })
      ),
      cancel: () => void setTimeout(end, 5),
    };
    const engine = createEngine({
      agents: [agent],
      initialState: sampleState(defaultSettings),
    });
    const queue = () => engine.getState().queues["t1"] ?? [];
    engine.queue("t1", "next");
    const started = engine.send("t1", "first");
    engine.sendNow("t1", queue().indexOf("next"));
    await started;
    await waitFor(() => prompts.includes("next"));
    expect(prompts).toEqual(["first", "next"]);
    expect(queue()).not.toContain("next");

    engine.queue("t1", "kept");
    engine.sendNow("t1", queue().indexOf("kept"));
    engine.cancel("t1");
    await waitFor(() => !engine.busy("t1"));
    await engine.settled();
    expect(queue()[0]).toBe("kept");
    expect(prompts).toHaveLength(2);

    await engine.send("t1", "third");
    engine.sendNow("t1", 0);
    engine.dispatch({ type: "queue-remove", threadId: "t1", index: 0 });
    await waitFor(() => !engine.busy("t1"));
    await engine.settled();
    expect(prompts).toEqual(["first", "next", "third"]);
    engine.detach();
  });

  test("quit flushes buffers, saves running threads, disposes agents, and invokes onQuit", async () => {
    const db = openDb(":memory:");
    let disposed = false;
    let quitCalled = false;
    const base = createFakeAgent({ tickMs: 1 });
    const agent: Agent = {
      ...base,
      dispose() {
        disposed = true;
      },
    };
    const engine = createEngine({
      agents: [agent],
      initialState: sampleState(defaultSettings),
      db,
      onQuit: () => (quitCalled = true),
    });
    await engine.quit();
    expect(disposed).toBe(true);
    expect(quitCalled).toBe(true);
  });
});
