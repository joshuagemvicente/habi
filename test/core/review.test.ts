// The engine keeps what was there before a turn, so what the turn changed can be reviewed (docs/specs/11-review-and-reply.md).
import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startingHost } from "../../src/agents/mcp/habi-server";
import { createEngine, type Engine } from "../../src/core/engine";
import { defaultSettings } from "../../src/core/settings";
import { attachmentOf } from "../../src/workspace/context";
import { createReviews } from "../../src/workspace/review";
import { manual, type Turn } from "../fixtures/manual-agent";
import { makeRepo, tempDir } from "../fixtures/repo";
import { sampleState } from "../fixtures/sample";

const roots: string[] = [];
const engines: Engine[] = [];
afterEach(() => {
  engines.splice(0).forEach((e) => e.detach());
  roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true }));
});
const waitFor = async (ok: () => boolean) => {
  for (const end = Date.now() + 10_000; !ok() && Date.now() < end;)
    await Bun.sleep(5);
  expect(ok()).toBe(true);
};

function setup(prepare?: (dir: string) => void) {
  const root = tempDir();
  roots.push(root);
  const repo = makeRepo(join(root, "repo"));
  const dir = join(root, "review");
  prepare?.(dir);
  const sample = sampleState(defaultSettings);
  const { workspace, repository } = attachmentOf(sample, repo);
  const turns: Turn[] = [];
  const agents = [manual("one", {}, turns).agent];
  const engine = createEngine({
    agents,
    tasks: startingHost(() => agents),
    initialState: {
      ...sample,
      projects: sample.projects.map((p) => ({ ...p, path: repo })),
      workspaces: [workspace],
      repositories: [repository!],
      threads: [
        {
          ...sample.threads[0]!,
          ...{ id: "t", agentId: "one", messages: [], status: "idle" },
          ...{ approval: null, workspaceId: workspace.id },
        },
      ],
      activeThreadId: "t",
      queues: {},
    },
    reviewDir: dir,
  });
  engines.push(engine);
  const paths = async () =>
    (await createReviews(dir).pending(workspace.id, repo)).files.map(
      (f) => f.path,
    );
  const ended = () =>
    waitFor(() => engine.getState().threads[0]!.status === "idle");
  const write = (name: string) => writeFileSync(join(repo, name), `${name}\n`);
  return { dir, engine, turns, paths, ended, write };
}

test("what a turn changes is to be reviewed, during it and after; what the user changed is not", async () => {
  const s = setup();
  s.write("mine.ts");
  s.engine.send("t", "go");
  await waitFor(() => s.turns.length === 1);
  s.write("agent.ts");
  expect(await s.paths()).toEqual(["agent.ts"]);
  await s.turns[0]!.end();
  await s.ended();
  await s.engine.settled();
  s.write("later.ts");
  expect(await s.paths()).toEqual(["agent.ts"]);
  s.engine.send("t", "again");
  await waitFor(() => s.turns.length === 2);
  s.write("agent2.ts");
  expect(await s.paths()).toEqual(["agent.ts", "agent2.ts"]);
}, 20_000);

test("a turn starts also when the review cannot be kept, and the folders of unknown checkouts go", async () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  const s = setup((dir) => writeFileSync(dir, "a file is in the way"));
  s.engine.send("t", "go");
  await waitFor(() => s.turns.length === 1);
  expect(said).toHaveBeenCalled();
  said.mockRestore();
  let old = "";
  setup((dir) => mkdirSync((old = join(dir, "gone")), { recursive: true }));
  await waitFor(() => !existsSync(old));
}, 20_000);
