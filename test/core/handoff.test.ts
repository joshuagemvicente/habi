// A switch to another agent saves a handoff file with the next prompt (docs/specs/3-handoff-file.md).
import { afterEach, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { startingHost } from "../../src/agents/mcp/habi-server";
import { createEngine, type Engine } from "../../src/core/engine";
import { defaultSettings } from "../../src/core/settings";
import type { Message, Thread } from "../../src/state/types";
import { attachmentOf } from "../../src/workspace/context";
import { manual, type Turn } from "../fixtures/manual-agent";
import { makeRepo, put, tempDir } from "../fixtures/repo";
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

const talk: Message[] = [
  { role: "user", text: "Build the export", at: 1 },
  { role: "agent", text: "I made half of it.", streaming: false, at: 2 },
  { role: "turn-end", reason: "end", ms: 1 },
];

/** Thread t of agent one, with a conversation, in a repository; agent two is there to switch to. */
function setup(over: Partial<Thread> = {}, git = true) {
  const root = tempDir();
  roots.push(root);
  const repo = git ? makeRepo(join(root, "repo")) : join(root, "plain");
  mkdirSync(repo, { recursive: true });
  const dir = join(root, "home", "handoffs");
  const sample = sampleState(defaultSettings);
  const { workspace, repository } = attachmentOf(sample, repo);
  const thread: Thread = {
    ...sample.threads[0]!,
    ...{ id: "t", agentId: "one", sessionId: "s-one", messages: talk },
    ...{ status: "idle", approval: null, workspaceId: workspace.id },
    ...over,
  };
  const turns: Turn[] = [];
  const agents = [
    manual("one", {}, turns).agent,
    manual("two", {}, turns).agent,
  ];
  const engine = createEngine({
    agents,
    tasks: startingHost(() => agents),
    initialState: {
      ...sample,
      projects: sample.projects.map((p) => ({ ...p, path: repo })),
      workspaces: [workspace],
      repositories: repository ? [repository] : [],
      threads: [thread],
      activeThreadId: "t",
      queues: {},
    },
    handoffDir: dir,
  });
  engines.push(engine);
  const now = () => engine.getState().threads.find((t) => t.id === "t")!;
  const switchTo = (agentId: string) =>
    engine.dispatch({
      ...{ type: "thread-agent", threadId: "t", agentId },
      ...{ model: undefined, from: now().agentId, to: agentId },
    });
  const slowGit = (seconds: number) => {
    const bin = join(root, "bin");
    mkdirSync(bin, { recursive: true });
    // Only the list of changed files is slow.
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\ncase "$1" in status) echo $$ > "${root}/asked"; sleep ${seconds};; esac\nexec "${realGit}" "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    process.env.PATH = `${bin}:${PATH}`;
  };
  const path = join(dir, "t.md");
  const asked = () => existsSync(join(root, "asked"));
  const notices = () =>
    now().messages.flatMap((m) => (m.role === "notice" ? [m.text] : []));
  return {
    root,
    repo,
    dir,
    path,
    engine,
    turns,
    now,
    switchTo,
    slowGit,
    asked,
    notices,
  };
}
const SAVED = "Handoff file saved.";
const FAILED = "Could not save the handoff file. Continuing with chat history.";

test("the first prompt after a switch gets the history and the file's path; a switch alone writes nothing", async () => {
  const { repo, dir, path, engine, turns, switchTo, notices } = setup();
  put(repo, "made by shell.csv", "x\n");
  switchTo("two");
  switchTo("one");
  switchTo("two");
  await engine.settled();
  expect(existsSync(dir)).toBe(false);

  expect(await engine.send("t", "Go on")).toBe(true);
  expect(turns[0]!.context).toContain("[User] Build the export");
  expect(turns[0]!.context).toContain(`handoff file at "${path}"`);
  const text = readFileSync(path, "utf8");
  for (const part of [
    "- Switch: Switched agent: one -> two",
    "- Written for: two",
    "- Branch: main",
    "> Build the export",
    "- made by shell.csv (uncommitted)",
    "> I made half of it.",
  ])
    expect(text).toContain(part);
  expect(text).not.toContain("Go on"); // that is the prompt itself
  await waitFor(() => notices().includes(SAVED));
  turns[0]!.emit({ type: "context-sent" });
  await turns[0]!.end();

  await engine.send("t", "And on"); // no switch: nothing to hand off
  expect(turns[1]!.context).toBeUndefined();
  await turns[1]!.end();
  expect(notices().filter((n) => n === SAVED)).toHaveLength(1);
});

test("back to an agent with a session: both texts name the file, and the file has the whole thread", async () => {
  const { path, engine, turns, switchTo } = setup();
  switchTo("two");
  await engine.send("t", "Second agent's work");
  turns[0]!.emit({ type: "context-sent" });
  await turns[0]!.end("done by two");
  switchTo("one");
  await engine.send("t", "Back");
  const { context, fullContext, sessionId } = turns[1]!;
  expect(sessionId).toBe("s-one");
  expect(context).not.toContain("Build the export");
  expect(fullContext).toContain("[User] Build the export");
  for (const text of [context, fullContext]) expect(text).toContain(path);
  const text = readFileSync(path, "utf8");
  expect(text).toContain("- Written for: one");
  expect(text).toContain("> Build the export");
  expect(text).toContain("> done by two");
  await turns[1]!.end();
});

test("no file: a new model, a move to another checkout, a switch there and back, and one before any message", async () => {
  const model = setup();
  model.engine.dispatch({ type: "thread-model", threadId: "t", model: "m" });
  const moved = setup({ handoffFrom: 0 });
  const back = setup();
  back.switchTo("two");
  back.switchTo("one");
  const empty = setup({ messages: [] });
  empty.switchTo("two");
  for (const { engine, turns, dir, notices } of [model, moved, back, empty]) {
    expect(await engine.send("t", "Go on")).toBe(true);
    expect(turns[0]!.context ?? "").not.toContain("handoff file");
    expect(existsSync(dir)).toBe(false);
    expect(notices()).not.toContain(SAVED);
    await turns[0]!.end();
  }
  expect(moved.turns[0]!.context).toContain("[User] Build the export");
});

test("a queued prompt and a folder without git also get the file", async () => {
  const { path, engine, turns, switchTo } = setup({}, false);
  switchTo("two");
  engine.queue("t", "From the queue");
  engine.sendNow("t", 0);
  await waitFor(() => turns.length === 1);
  expect(turns[0]!.text).toBe("From the queue");
  expect(turns[0]!.context).toContain(path);
  expect(readFileSync(path, "utf8")).toContain("No Git checkout.");
  await turns[0]!.end();
});

test("a file that cannot be saved: the prompt goes with its history, and no path to an earlier file", async () => {
  const { dir, path, engine, turns, switchTo, notices } = setup();
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  writeFileSync(path, "earlier");
  const log = spyOn(console, "error").mockImplementation(() => {});
  switchTo("two");
  expect(await engine.send("t", "Go on")).toBe(true);
  expect(log.mock.calls.flat()).toEqual([
    "habi: could not save the handoff file (refused)",
  ]);
  log.mockRestore();
  expect(turns[0]!.context).toContain("[User] Build the export");
  expect(turns[0]!.context).not.toContain("handoff file");
  await waitFor(() => notices().includes(FAILED));
  expect(readFileSync(path, "utf8")).toBe("earlier");
  await turns[0]!.end();
});

test("a git that takes too long is ended", async () => {
  const { root, path, engine, turns, switchTo, slowGit } = setup();
  switchTo("two");
  slowGit(30);
  const from = Date.now();
  expect(await engine.send("t", "Go on")).toBe(true);
  expect(Date.now() - from).toBeLessThan(5000);
  expect(readFileSync(path, "utf8")).toContain("Checkout changes unavailable.");
  const pid = Number(readFileSync(join(root, "asked"), "utf8"));
  // Left alone it would run until git's own limit of 10 s.
  await waitFor(() => {
    try {
      return !process.kill(pid, 0);
    } catch {
      return true;
    }
  });
  await turns[0]!.end();
});

test("a stop while the file is prepared: nothing is sent or saved, and the next try hands off", async () => {
  const { dir, engine, turns, now, switchTo, slowGit, asked } = setup();
  switchTo("two");
  slowGit(0.3);
  const sent = engine.send("t", "Go on");
  await waitFor(asked);
  engine.cancel("t");
  expect(await sent).toBe(false);
  expect(turns).toHaveLength(0);
  expect(existsSync(dir)).toBe(false);
  expect(now().handoffFrom).toBe(0);
  expect(await engine.send("t", "Again")).toBe(true);
  expect(turns[0]!.context).toContain("handoff file");
  await turns[0]!.end();
});

test("another switch while the file is prepared: it is written for the agent that gets the prompt", async () => {
  const { path, engine, turns, now, switchTo, slowGit, asked } = setup();
  switchTo("two");
  await engine.send("t", "Work of two");
  turns[0]!.emit({ type: "context-sent" });
  await turns[0]!.end();
  switchTo("one");
  slowGit(0.3);
  const sent = engine.send("t", "Go on");
  await waitFor(asked);
  switchTo("two");
  expect(await sent).toBe(true);
  expect(now().agentId).toBe("two");
  expect(turns[1]!.context).toContain(path);
  const text = readFileSync(path, "utf8");
  expect(text).toContain("- Switch: Switched agent: one -> two");
  expect(text).toContain("- Written for: two");
  expect(text).toContain("> Work of two"); // not the file of the first switch
  await turns[1]!.end();
});

test("a deleted thread leaves no file, also when it goes while one is prepared; its children's go too", async () => {
  const { dir, engine, turns, now, switchTo, slowGit, asked } = setup();
  switchTo("two");
  await engine.send("t", "Go on");
  await turns[0]!.end();
  writeFileSync(join(dir, "child.md"), "x");
  writeFileSync(join(dir, "other.md"), "x");
  engine.dispatch({
    type: "undo",
    threads: [{ thread: { ...now(), id: "child", parentId: "t" }, at: 1 }],
  });
  slowGit(0.3);
  const sent = engine.send("t", "Again"); // context-sent never came: it still hands off
  await waitFor(asked);
  engine.deleteThread("t");
  expect(await sent).toBe(false);
  await waitFor(() => readdirSync(dir).join() === "other.md");
  await engine.quit();
  expect(readdirSync(dir)).toEqual(["other.md"]);
});
