import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { readdirSync, rmSync } from "node:fs";
import { startingHost, type TaskState } from "../../src/agents/mcp/habi-server";
import { createEngine, type Engine } from "../../src/core/engine";
import { loadState, openDb, saveState } from "../../src/core/db";
import { defaultSettings } from "../../src/core/settings";
import { attachmentOf } from "../../src/workspace/context";
import { after as afterTurn, manual } from "../fixtures/manual-agent";
import { makeRepo, sh, tempDir } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";

const roots: string[] = [];
const engines: Engine[] = [];
afterEach(() => {
  engines.splice(0).forEach((e) => e.detach());
  roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true }));
});
function setup() {
  const root = tempDir();
  roots.push(root);
  const repo = makeRepo(join(root, "repo"));
  const tree = join(root, "tree");
  sh(repo, "worktree", "add", "-qb", "child", tree);
  const sample = sampleState(defaultSettings);
  const primary = attachmentOf(sample, repo);
  const secondary = attachmentOf(
    {
      ...sample,
      workspaces: [primary.workspace],
      repositories: [primary.repository!],
    },
    tree,
  );
  const parent = {
    ...sample.threads[0]!,
    id: "parent",
    agentId: "manual",
    sessionId: "s",
    workspaceId: primary.workspace.id,
    subdir: "packages/api",
    status: "idle" as const,
    messages: [],
  };
  const other = { ...parent, id: "other", sessionId: "other", subdir: "" };
  const state = {
    ...sample,
    projects: sample.projects.map((p) => ({ ...p, path: repo })),
    threads: [parent, other],
    activeThreadId: parent.id,
    queues: {},
    workspaces: [primary.workspace, secondary.workspace],
    repositories: [primary.repository!],
  };
  const agent = manual("manual");
  const tasks = startingHost(() => [agent.agent]);
  const engine = createEngine({
    agents: [agent.agent],
    tasks,
    initialState: state,
  });
  engines.push(engine);
  afterTurn.turn = engine.settled;
  return {
    root,
    repo,
    tree,
    engine,
    tasks,
    turns: agent.turns,
    primary,
    secondary,
  };
}

test("task runs honor a Git hold, inherit the parent's subfolder, and follow-ups wait too", async () => {
  const { repo, engine, tasks, turns } = setup();
  const release = engine.hold(repo)!;
  expect(release).toBeFunction();
  const task = (await tasks.delegate("s", {
    requestId: "one",
    title: "review",
    prompt: "look",
    mode: "review",
  })) as TaskState;
  expect(task).toMatchObject({
    status: "queued",
    waitingFor: "folder-busy",
    folder: join(repo, "packages/api"),
  });
  expect(turns).toHaveLength(0);
  release();
  await engine.settled();
  expect(turns).toHaveLength(1);
  expect(turns[0]!.cwd).toBe(join(repo, "packages/api"));
  // Claim the result so it doesn't start a parent turn.
  const ended = tasks.wait("s", task.taskId, 1000);
  await turns[0]!.end();
  await ended;
  const releaseAgain = engine.hold(repo)!;
  expect(
    await tasks.send("s", {
      requestId: "two",
      taskId: task.taskId,
      prompt: "and tests?",
    }),
  ).toMatchObject({ status: "queued", acceptedRun: 2 });
  expect(turns).toHaveLength(1);
  releaseAgain();
  await engine.settled();
  expect(turns).toHaveLength(2);
  expect(turns[1]!.cwd).toBe(join(repo, "packages/api"));
});

test("a task in a separate worktree can run while ordinary threads share a checkout lock", async () => {
  const { repo, tree, engine, tasks, turns } = setup();
  expect(await engine.send("parent", "first")).toBe(true);
  expect(await engine.send("other", "second")).toBe(true);
  const task = (await tasks.delegate("s", {
    requestId: "separate",
    title: "edit",
    prompt: "work",
    mode: "edit",
    worktree: tree,
  })) as TaskState;
  expect(task.status).toBe("running");
  expect(turns).toHaveLength(2);
  expect(turns[1]!.cwd).toBe(tree);
  expect(
    engine.getState().threads.find((t) => t.id === "other")!.waitingCheckout,
  ).toBe(true);
  expect(tasks.context("s")).toMatchObject({
    workspace: {
      folder: join(repo, "packages/api"),
      root: repo,
      branch: "refs/heads/main",
    },
  });
  await turns[0]!.end();
  expect(turns[2]).toMatchObject({ threadId: "other", cwd: repo });
});

test("a missing worktree fails the next queued run without running it in another folder", async () => {
  const { tree, engine, tasks, turns } = setup();
  const task = (await tasks.delegate("s", {
    requestId: "first",
    title: "edit",
    prompt: "work",
    mode: "edit",
    worktree: tree,
  })) as TaskState;
  const ended = tasks.wait("s", task.taskId, 1000);
  await turns[0]!.end();
  await ended;
  const release = engine.hold(tree)!;
  expect(
    await tasks.send("s", {
      requestId: "follow",
      taskId: task.taskId,
      prompt: "more",
    }),
  ).toMatchObject({ status: "queued" });
  rmSync(tree, { recursive: true, force: true });
  release();
  await engine.settled();
  expect(tasks.status("s", task.taskId)).toMatchObject({ status: "failed" });
  expect(turns.filter((t) => t.threadId === task.taskId)).toHaveLength(1);
  expect(
    engine.getState().threads.find((t) => t.id === task.taskId)!.task!.result,
  ).toContain("not available");
});

for (const from of ["workspaces", "orchestration"] as const) {
  test(`the schema change backs up and completes the ${from} branch's schema 8`, () => {
    const root = tempDir();
    roots.push(root);
    const path = join(root, "habi.db");
    const db = openDb(path);
    saveState(db, null, sampleState(defaultSettings), true);
    if (from === "workspaces") db.run("DROP TABLE task_requests");
    else
      db.run(
        "DROP TABLE workspace_operations; DROP TABLE workspaces; DROP TABLE repositories",
      );
    db.run("PRAGMA user_version = 8");
    db.close();
    const migrated = openDb(path);
    expect(migrated.query("PRAGMA user_version").get()).toEqual({
      user_version: 10,
    });
    for (const table of [
      "task_requests",
      "workspaces",
      "repositories",
      "workspace_operations",
    ])
      expect(
        migrated.query(`SELECT count(*) as n FROM ${table}`).get(),
      ).toBeDefined();
    expect(
      loadState(migrated, defaultSettings, root).threads.length,
    ).toBeGreaterThan(0);
    migrated.close();
    const backups = readdirSync(root).filter(
      (p) => p.includes("schema8-") && p.endsWith(".bak"),
    );
    expect(backups).toHaveLength(1);
    const backup = new Database(join(root, backups[0]!));
    expect(backup.query("PRAGMA user_version").get()).toEqual({
      user_version: 8,
    });
    backup.close();
  });
}

test("an edit task queued before the parent enters plan mode cannot start editing afterwards", async () => {
  const { engine, tasks, turns } = setup();
  expect(await engine.send("parent", "first")).toBe(true);
  const task = (await tasks.delegate("s", {
    requestId: "later",
    title: "edit",
    prompt: "change it",
    mode: "edit",
  })) as TaskState;
  expect(task.status).toBe("queued");
  engine.togglePlan("parent");
  expect(engine.getState().threads.find((t) => t.id === "parent")!.plan).toBe(
    true,
  );
  await turns[0]!.end();
  expect(tasks.status("s", task.taskId)).toMatchObject({ status: "failed" });
  expect(turns.filter((t) => t.threadId === task.taskId)).toHaveLength(0);
});
