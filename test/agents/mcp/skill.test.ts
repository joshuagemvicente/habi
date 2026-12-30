// The habi skill against the real tools: what it names exists, what exists is named, and its eval cases play out.
// Stand-in agents only. This does not show that a model behaves better with the skill.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { guides } from "../../../src/agents/mcp/guides";
import {
  FEATURES,
  startingHost,
  UNAVAILABLE,
  type TaskHost,
  type TaskState,
} from "../../../src/agents/mcp/habi-server";
import {
  startLocalHttpMcpServer,
  type LocalHttpMcpServer,
} from "../../../src/agents/mcp/http-server";
import { loadState, openDb, saveState } from "../../../src/core/db";
import { createEngine, type Engine } from "../../../src/core/engine";
import { defaultSettings } from "../../../src/core/settings";
import { TASK_LIMITS } from "../../../src/state/tasks";
import type { AppState } from "../../../src/state/types";
import { after, manual, type Turn } from "../../fixtures/manual-agent";
import { sampleState } from "../../fixtures/sample";
import evals from "../../../skills/habi/evals/evals.json";

const root = join(import.meta.dir, "../../..");
const skill = readFileSync(join(root, "skills/habi/SKILL.md"), "utf8");
const all = [skill, ...Object.values(guides)].join("\n");

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** The tools as an agent gets them: over HTTP, with the input checks. */
async function toolsOf(host: TaskHost) {
  const server: LocalHttpMcpServer = startLocalHttpMcpServer(host);
  closers.push(() => server.close());
  const slot = server.createSlot(() => true);
  slot.bind("s1");
  const { url } = slot.declaration as { url: string };
  const rpc = async (method: string, params: object) => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        Authorization: `Bearer ${server.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    const body = await res.text();
    const data = body.split("\n").find((l) => l.startsWith("data:"));
    return JSON.parse(data ? data.slice(5) : body).result;
  };
  return {
    list: async (): Promise<{ name: string; inputSchema: object }[]> =>
      (await rpc("tools/list", {})).tools,
    call: async (name: string, args: object = {}) => {
      const result = await rpc("tools/call", { name, arguments: args });
      return {
        text: result.content[0].text as string,
        refused: result.isError === true,
      };
    },
  };
}

const task = (n: number, over: Partial<TaskState> = {}): TaskState => ({
  taskId: `t${n}`,
  status: "done",
  title: `task ${n}`,
  run: 1,
  runs: [{ run: 1, status: "done" }],
  agent: "codex",
  mode: "review",
  folder: "/repo",
  ...over,
});

describe("the tools' answers", () => {
  test("get_context: features, limits and guides; an unknown guide names the ones there are", async () => {
    const thread = {
      id: "p1",
      title: "t",
      agent: "claude",
      permissionMode: "supervised",
      planMode: false,
      isChildTask: false,
    };
    const { call } = await toolsOf({
      ...startingHost(() => []),
      context: () => ({
        thread,
        workspace: { folder: "/repo", otherTurnsEditingHere: 0 },
        tasks: { running: 0, queued: 0, total: 0 },
      }),
    });
    const plain = JSON.parse((await call("get_context")).text);
    expect(plain).toMatchObject({
      features: [...FEATURES],
      unavailable: UNAVAILABLE,
      thread,
      limits: { ...TASK_LIMITS, delegationDepth: 1 },
      guides: Object.keys(guides),
    });
    expect(plain).not.toHaveProperty("guide");
    for (const name of Object.keys(guides) as (keyof typeof guides)[])
      expect(
        JSON.parse((await call("get_context", { guide: name })).text).guide,
      ).toEqual({ name, text: guides[name] });
    const wrong = await call("get_context", { guide: "../SKILL" });
    expect(wrong.refused).toBe(true);
    expect(wrong.text).toContain("tasks, review, workspaces, errors, app");
  });

  test("list_tasks pages and filters; task_status gives a long result in pages, without splitting a character", async () => {
    const long = "a".repeat(7_995) + "😀" + "b".repeat(10);
    const tasks = [5, 4, 3, 2, 1].map((n) =>
      task(n, n % 2 ? { result: long } : { status: "running" }),
    );
    const { call } = await toolsOf({
      ...startingHost(() => []),
      list: () => tasks,
      status: () => tasks[0]!,
    });
    const page = async (args: object) =>
      JSON.parse((await call("list_tasks", args)).text);
    const first = await page({ status: "done", limit: 2 });
    expect(first.tasks.map((t: TaskState) => t.taskId)).toEqual(["t5", "t3"]);
    expect(first.tasks[0].resultStart).toHaveLength(200);
    expect(first.tasks[0]).not.toHaveProperty("result");
    const last = await page({
      status: "done",
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(last.tasks.map((t: TaskState) => t.taskId)).toEqual(["t1"]);
    expect(last).not.toHaveProperty("nextCursor");
    expect((await call("list_tasks", { cursor: "gone" })).text).toContain(
      "[invalid_cursor]",
    );

    const status = async (offset?: number) =>
      JSON.parse((await call("task_status", { taskId: "t5", offset })).text);
    const start = await status();
    expect(start).toMatchObject({
      nextOffset: 7_995,
      resultLength: long.length,
    });
    const rest = await status(start.nextOffset);
    expect(start.result + rest.result).toBe(long);
    expect(rest).not.toHaveProperty("nextOffset");
  });

  test("every page of a result stays under Antigravity's 10 KB, also with wide and escaped characters", async () => {
    const long = '日本語 "quoted"\n😀'.repeat(2_000);
    const { call } = await toolsOf({
      ...startingHost(() => []),
      status: () => task(1, { result: long }),
    });
    let read = "";
    for (let offset: number | undefined = 0; offset !== undefined;) {
      const { text } = await call("task_status", { taskId: "t1", offset });
      expect(Buffer.byteLength(text)).toBeLessThan(9_000);
      const answer = JSON.parse(text);
      read += answer.result;
      offset = answer.nextOffset;
    }
    expect(read).toBe(long);
  });

  test("a call that waits longer than Bun's idle timeout still gets its result", async () => {
    const { call } = await toolsOf({
      ...startingHost(() => []),
      delegate: async () => task(1, { status: "running" }),
      wait: async () => {
        await Bun.sleep(14_000);
        return task(1, { result: "late" });
      },
    });
    const answer = await call("delegate_task", {
      requestId: "r",
      title: "t",
      prompt: "p",
      mode: "review",
      wait: true,
    });
    expect(JSON.parse(answer.text)).toMatchObject({ result: "late" });
  }, 20_000);

  test("a wait that is refused after the start still gives the task", async () => {
    const { call } = await toolsOf({
      ...startingHost(() => []),
      delegate: async () => task(1, { status: "running" }),
    });
    const args = { requestId: "r", title: "t", prompt: "p", mode: "review" };
    const answer = await call("delegate_task", { ...args, wait: true });
    expect(answer.refused).toBe(false);
    expect(JSON.parse(answer.text)).toMatchObject({ taskId: "t1" });
    // No id, no work: without it a retry could not be told from new work.
    const { requestId: _, ...without } = args;
    expect((await call("delegate_task", without)).refused).toBe(true);
  });
});

describe("the skill's text", () => {
  test("the frontmatter follows the Agent Skills specification; the files stay small", () => {
    const front = skill.match(/^---\n([\s\S]*?)\n---\n/)![1]!;
    const field = (name: string) =>
      front.match(new RegExp(`^${name}: (.*)$`, "m"))![1]!;
    expect(field("name")).toBe("habi"); // also the folder's name
    expect(field("description").length).toBeLessThanOrEqual(1024);
    expect(field("description")).not.toMatch(/: |[<>]/); // plain YAML
    expect(skill.split("\n").length).toBeLessThan(100);
    for (const text of Object.values(guides)) {
      expect(text.split("\n").length).toBeLessThan(150);
      expect(text.length).toBeLessThan(10_000);
    }
  });

  test("every tool, guide, feature and error code is explained, and nothing else is named", async () => {
    const names = (await (await toolsOf(startingHost(() => []))).list()).map(
      (t) => t.name,
    );
    for (const name of names) expect(skill).toContain(`| \`${name}\``);
    const local = readdirSync(join(root, "skills/habi/references")).sort();
    expect(local).toEqual(
      Object.keys(guides)
        .map((g) => `${g}.md`)
        .sort(),
    );
    for (const g of Object.keys(guides))
      expect(skill).toContain(`(references/${g}.md)`);

    // The codes: from the source, since types leave no list at run time.
    const source = readFileSync(
      join(root, "src/agents/mcp/habi-server.ts"),
      "utf8",
    );
    const union = source.slice(
      source.indexOf("  code:\n"),
      source.indexOf("/**\n * What stops a review"),
    );
    const codes = [
      ...[...union.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!),
      ...[...source.matchAll(/\[([a-z_]+)\]`?"?,/g)].map((m) => m[1]!),
    ].sort();
    const explained = [...guides.errors.matchAll(/^\| `([a-z_]+)`/gm)].map(
      (m) => m[1]!,
    );
    expect(explained.sort()).toEqual([...new Set(codes)]);

    // Names in the text with an underscore are tools or codes; names with a dot after these words are features.
    const known = new Set([...names, ...codes]);
    const named = [...all.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(
      (m) => m[1]!,
    );
    expect(named.filter((n) => !known.has(n))).toEqual([]);
    const features = new Set<string>([
      ...FEATURES,
      ...Object.keys(UNAVAILABLE),
    ]);
    const dotted = [
      ...all.matchAll(/`((?:tasks|review|workspaces|threads)\.[a-z-]+)`/g),
    ].map((m) => m[1]!);
    expect(dotted.length).toBeGreaterThan(0);
    expect(dotted.filter((n) => !features.has(n))).toEqual([]);
  });

  test("the example call is valid, and no text names a model or somebody's folder", async () => {
    const example = JSON.parse(
      guides.tasks.match(/```json\n([\s\S]*?)```/)![1]!,
    );
    const { call } = await toolsOf({
      ...startingHost(() => []),
      delegate: async () => task(1),
    });
    expect((await call("delegate_task", example)).refused).toBe(false);
    expect(all).not.toMatch(/\/Users\/|\/home\/|claude-[a-z]+-\d|gpt-\d/);
  });
});

type Step = {
  call?: string;
  with?: Record<string, unknown>;
  gives?: object;
  contains?: string;
  refused?: string;
  childEnds?: string;
  childAsks?: string;
  parentIsTold?: string;
  parentWorks?: boolean;
  parentEnds?: boolean;
  restart?: boolean;
};

describe("the eval cases, played with stand-in agents", () => {
  for (const { id, prompt, steps } of evals.evals)
    test(`${id}: ${prompt.slice(0, 60)}`, async () => {
      const db = openDb(":memory:");
      const sample = sampleState(defaultSettings);
      const parent = {
        ...sample.threads[0]!,
        id: "p1",
        agentId: "claude",
        sessionId: "s1",
        status: "idle" as const,
        messages: [],
      };
      const turns: Turn[] = [];
      let engine: Engine;
      const boot = async (initialState: AppState) => {
        const claude = manual("claude", {}, turns).agent;
        const codex = manual(
          "codex",
          {
            planMode: false,
            models: [{ id: "gpt-x", name: "X" }],
            effortsModel: "gpt-x",
            efforts: [{ id: "medium", name: "Medium" }],
          },
          turns,
        ).agent;
        const agents = [claude, codex];
        const host = startingHost(() => agents);
        engine = createEngine({ agents, tasks: host, initialState, db });
        const { detach } = engine;
        closers.push(detach);
        after.turn = engine.settled;
        return toolsOf(host);
      };
      const first = {
        ...sample,
        threads: [parent],
        activeThreadId: "p1",
        queues: {},
      };
      saveState(db, null, first, true);
      let tools = await boot(first);
      let taskId = "";
      const turnOf = (thread: string) =>
        turns.findLast((t) => t.threadId === thread)!;
      for (const step of steps as Step[]) {
        if (step.call) {
          const args = Object.fromEntries(
            Object.entries(step.with!).map(([k, v]) => [
              k,
              v === "$task" ? taskId : v,
            ]),
          );
          const { text, refused } = await tools.call(step.call, args);
          expect([refused, text]).toEqual([Boolean(step.refused), text]);
          if (step.refused) expect(text).toEndWith(`[${step.refused}]`);
          if (step.gives) expect(JSON.parse(text)).toMatchObject(step.gives);
          if (step.contains) expect(text).toContain(step.contains);
          if (step.call === "delegate_task" && !refused)
            taskId = JSON.parse(text).taskId;
        } else if (step.childEnds) await turnOf(taskId).end(step.childEnds);
        else if (step.childAsks) {
          const title = step.childAsks;
          turnOf(taskId).emit({
            type: "approval-request",
            request: { id: "q", toolCallId: "c", title, options: [] },
          });
          await Bun.sleep(60); // the event buffer
        } else if (step.parentIsTold)
          expect(turnOf("p1").text).toContain(step.parentIsTold);
        else if (step.parentWorks) await engine!.send("p1", prompt);
        else if (step.parentEnds) await turnOf("p1").end();
        else if (step.restart)
          tools = await boot(
            loadState(db, defaultSettings, sample.projects[0]!.path),
          );
        else throw new Error(`unknown step ${JSON.stringify(step)}`);
      }
    });
});
