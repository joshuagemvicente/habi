import { afterEach, expect, test } from "bun:test";
import { rmSync, unlinkSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { defaultSettings } from "../../src/core/settings";
import type { Message, Thread, Workspace } from "../../src/state/types";
import { attachmentOf } from "../../src/workspace/context";
import { overlapsIn, workedAt } from "../../src/workspace/overlap";
import { makeRepo, put, sh, tempDir } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";

const roots: string[] = [];
afterEach(() =>
  roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })),
);
const sample = sampleState(defaultSettings);
const T = Date.now() - 1_000_000;
/** A turn of 10 s that began at T + from seconds. */
const turn = (from: number): Message[] => [
  { role: "user", text: "go", at: T + from * 1000 },
  { role: "turn-end", reason: "end", ms: 10_000 },
];

function setup() {
  const root = tempDir();
  roots.push(root);
  const repo = makeRepo(join(root, "repo"));
  const tree = join(root, "tree");
  sh(repo, "worktree", "add", "-qb", "side", tree);
  const main = attachmentOf(sample, repo);
  const side = attachmentOf(sample, tree).workspace;
  const thread = (
    id: string,
    at: Workspace,
    messages: Message[] = [],
    over: Partial<Thread> = {},
  ): Thread => ({
    ...sample.threads[0]!,
    ...{ id, messages, workspaceId: at.id, status: "idle", plan: false },
    ...{ parentId: undefined, task: undefined, turnStartedAt: null, ...over },
  });
  /** Writes a file as it would have been at T + at seconds. */
  const write = (folder: string, path: string, at: number) => {
    put(folder, path, `${path} ${at}\n`);
    utimesSync(
      join(folder, path),
      (T + at * 1000) / 1000,
      (T + at * 1000) / 1000,
    );
  };
  const look = (threads: Thread[], workspaces = [main.workspace, side]) =>
    overlapsIn({ threads, workspaces }, main.repository!.id);
  return { repo, tree, main: main.workspace, side, thread, write, look };
}

test("shared checkout: a file belongs to the thread whose turn wrote it last, and only the others are warned", async () => {
  const { repo, main, thread, write, look } = setup();
  const a = thread("a", main, turn(0));
  const b = thread("b", main, turn(100));
  write(repo, "by-a.txt", 5);
  write(repo, "by-b.txt", 105);
  write(repo, "by-hand.txt", 50); // between the turns
  expect(await look([a, b])).toEqual({
    a: { rows: [{ path: "by-b.txt", threadId: "b" }], moreFiles: 0 },
    b: { rows: [{ path: "by-a.txt", threadId: "a" }], moreFiles: 0 },
  });
  write(repo, "by-a.txt", 106); // b wrote it too: now a is told
  unlinkSync(join(repo, "a.txt")); // no time, so no name
  expect(await look([a, b])).toEqual({
    a: {
      rows: ["by-a.txt", "by-b.txt"].map((path) => ({ path, threadId: "b" })),
      moreFiles: 0,
    },
  });
  sh(repo, "add", "-A");
  sh(repo, "commit", "-qm", "done");
  expect(await look([a, b])).toEqual({});
});

test("no warning between a thread and its subagents, for a thread alone, or from one that cannot edit", async () => {
  const { repo, main, thread, write, look } = setup();
  write(repo, "x.txt", 5);
  const a = thread("a", main);
  const child = thread("child", main, turn(0), { parentId: "a" });
  expect(await look([a, child])).toEqual({});
  const other = thread("b", main);
  expect(Object.keys(await look([a, child, other]))).toEqual(["b"]);
  const plan = thread("plan", main, turn(0), { plan: true });
  expect(await look([a, plan])).toEqual({});
});

test("two turns at the same time: nobody is named", async () => {
  const { repo, main, thread, write, look } = setup();
  write(repo, "x.txt", 5);
  const threads = [
    thread("a", main, turn(0)),
    thread("b", main, turn(1)),
    thread("c", main),
  ];
  expect(await look(threads)).toEqual({
    c: { rows: [{ path: "x.txt" }], moreFiles: 0 },
  });
});

test("other worktree: the same name changed in both, committed or not, until it is in the base", async () => {
  const { repo, tree, main, side, thread, look } = setup();
  const threads = [thread("a", main), thread("b", side)];
  const based = { ...side, baseRef: "refs/heads/main" };
  const both = () => look(threads, [main, based]);
  put(tree, "a.txt", "side\n");
  put(tree, "only-side.txt", "x\n");
  sh(tree, "add", "-A");
  sh(tree, "commit", "-qm", "side");
  expect(await both()).toEqual({});
  put(repo, "a.txt", "main\n");
  put(repo, "only-main.txt", "x\n");
  expect(await both()).toEqual({
    a: { rows: [{ path: "a.txt", branch: "side" }], moreFiles: 0 },
    b: { rows: [{ path: "a.txt", branch: "main" }], moreFiles: 0 },
  });
  expect(await look(threads)).toEqual({}); // without a base, only what is not committed
  // A base that is gone does not hide what is not committed.
  put(tree, "a.txt", "side again\n");
  const gone = { ...side, baseRef: "refs/heads/gone" };
  expect(Object.keys(await look(threads, [main, gone]))).toEqual(["a", "b"]);
  sh(tree, "checkout", "-q", "a.txt");
  // Squashed into main: the branch still has its commit, but its file is the same as the base's.
  sh(repo, "checkout", "-q", "a.txt");
  sh(repo, "merge", "-q", "--squash", "side");
  sh(repo, "commit", "-qm", "squashed");
  put(repo, "a.txt", "later work\n");
  expect(await both()).toEqual({});
});

test("at most three rows, shared checkout first; the other files are counted once", async () => {
  const { repo, tree, main, side, thread, write, look } = setup();
  const threads = [
    thread("a", main),
    thread("b", main, turn(0)),
    thread("c", side),
  ];
  for (const name of ["1", "2", "3"]) {
    write(repo, name, 5);
    write(tree, name, 5);
  }
  expect((await look(threads)).a).toEqual({
    rows: [
      { path: "1", threadId: "b" },
      { path: "2", threadId: "b" },
    ],
    moreFiles: 1,
  });
  expect((await look(threads)).c!.rows).toHaveLength(3);
});

test("workedAt: finished turns and the one that runs; a steer starts no turn", () => {
  const { thread, main } = setup();
  const steered = thread("a", main, [
    { role: "user", text: "go", at: 1000 },
    { role: "user", text: "and", at: 5000, steer: "read" },
    { role: "turn-end", reason: "end", ms: 8000 },
    { role: "user", text: "on", at: 50_000 },
  ]);
  const at = (t: Thread) =>
    [500, 2000, 9500, 20_000, 51_000].map((x) => workedAt(t, x, 60_000));
  expect(at(steered)).toEqual([false, true, true, false, false]);
  expect(at({ ...steered, turnStartedAt: 50_000 })).toEqual([
    ...[false, true, true, false, true],
  ]);
});
