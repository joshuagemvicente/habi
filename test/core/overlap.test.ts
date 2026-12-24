// The engine looks for files that two threads changed, beside the turns (docs/specs/1-file-overlap-warnings.md).
import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createEngine, type Engine } from "../../src/core/engine";
import {
  decodeFrame,
  encodeFrame,
  toDomainState,
} from "../../src/core/protocol";
import { defaultSettings } from "../../src/core/settings";
import type { Action } from "../../src/state/types";
import { attachmentOf } from "../../src/workspace/context";
import { manual } from "../fixtures/manual-agent";
import { makeRepo, put, sh, tempDir } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";

const PATH = process.env.PATH;
const roots: string[] = [];
const engines: Engine[] = [];
afterEach(() => {
  process.env.PATH = PATH;
  engines.splice(0).forEach((e) => e.detach());
  roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true }));
});
const waitFor = async (ok: () => boolean) => {
  for (const end = Date.now() + 8000; !ok() && Date.now() < end;)
    await Bun.sleep(10);
  expect(ok()).toBe(true);
};

function setup() {
  const root = tempDir();
  roots.push(root);
  const repo = makeRepo(join(root, "repo"));
  const sample = sampleState(defaultSettings);
  const { workspace, repository } = attachmentOf(sample, repo);
  const { agent, turns } = manual("manual");
  const actions: Action[] = [];
  const engine = createEngine({
    agents: [agent],
    onAction: (a) => actions.push(a),
    initialState: {
      ...sample,
      projects: sample.projects.map((p) => ({ ...p, path: repo })),
      workspaces: [workspace],
      repositories: [repository!],
      threads: ["a", "b"].map((id) => ({
        ...sample.threads[0]!,
        ...{ id, agentId: "manual", workspaceId: workspace.id, messages: [] },
        ...{ status: "idle" as const, approval: null, turnStartedAt: null },
      })),
      activeThreadId: "a",
      queues: {},
    },
  });
  engines.push(engine);
  const rows = (id: string) =>
    engine.getState().overlapWarnings?.[id]?.rows ?? [];
  return { root, repo, engine, turns, rows, actions };
}

test("a file written by a command warns the other thread during the turn, and a commit clears it", async () => {
  const { repo, engine, turns, rows, actions } = setup();
  await engine.send("b", "change it");
  put(repo, "a.txt", "by a shell command\n");
  turns[0]!.emit({
    type: "tool-call",
    call: { id: "1", title: "sed", kind: "execute", status: "done" },
  });
  await waitFor(() => rows("a").length === 1);
  expect(rows("a")).toEqual([{ path: "a.txt", threadId: "b" }]);
  expect(rows("b")).toEqual([]);
  expect(engine.getState().threads[1]!.status).toBe("running");

  // A terminal that connects now gets it too.
  const frame = decodeFrame(
    encodeFrame({
      ...{ v: 3, type: "snapshot", seq: 1 },
      state: toDomainState(engine.getState()),
    }),
  );
  expect(JSON.stringify(frame)).toContain('"overlapWarnings":{"a":{"rows"');

  await turns[0]!.end();
  sh(repo, "commit", "-qam", "done");
  engine.openThread("a"); // committed outside habi: seen at the next look
  await waitFor(() => rows("a").length === 0);
  const sent = actions.filter(
    (a) => a.type === "workspace-put" && a.overlapWarnings,
  );
  expect(sent).toHaveLength(2); // only what changed is sent
}, 20_000);

test("a deleted thread's warning goes with it", async () => {
  const { repo, engine, turns, rows } = setup();
  await engine.send("b", "change it");
  put(repo, "a.txt", "x\n");
  await turns[0]!.end();
  await waitFor(() => rows("a").length === 1);
  engine.deleteThread("b");
  await waitFor(() => rows("a").length === 0);
}, 20_000);

test("a thread that moves to another repository takes its warning with it", async () => {
  const { root, repo, engine, turns, rows } = setup();
  await engine.send("b", "change it");
  put(repo, "a.txt", "x\n");
  await turns[0]!.end();
  await waitFor(() => rows("a").length === 1);
  await Bun.sleep(3000); // the looks that the turn asked for are over: only the move can ask for one
  const other = attachmentOf(engine.getState(), makeRepo(join(root, "other")));
  engine.commit({
    type: "workspace-put",
    workspaces: [other.workspace],
    repositories: [other.repository!],
    attach: [{ threadId: "b", workspaceId: other.workspace.id, subdir: "" }],
  });
  await waitFor(() => rows("a").length === 0);
}, 20_000);

test("a file written as the turn began counts, also where the file system's clock is a little behind", async () => {
  const { repo, engine, rows } = setup();
  await engine.send("b", "change it");
  put(repo, "a.txt", "x\n");
  const at = (engine.getState().threads[1]!.turnStartedAt! - 8) / 1000;
  utimesSync(join(repo, "a.txt"), at, at);
  engine.openThread("a");
  await waitFor(() => rows("a").length === 1);
}, 20_000);

test("a slow look at the files holds up no prompt and no quit", async () => {
  const { root, engine, turns } = setup();
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\ncase "$1" in status) sleep 5;; esac\nexec "${Bun.which("git")}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  process.env.PATH = `${bin}:${PATH}`;
  engine.openThread("a");
  const from = Date.now();
  expect(await engine.send("a", "go")).toBe(true);
  await turns[0]!.end();
  expect(await engine.send("a", "again")).toBe(true);
  await turns[1]!.end();
  await engine.quit();
  expect(Date.now() - from).toBeLessThan(4000);
});
