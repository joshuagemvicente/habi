import { describe, expect, test } from "bun:test";
import {
  ALL_THREADS_LIMIT,
  buildSwitchRows,
  matchScore,
} from "../../src/state/switcher";
import type { Group, Project, Thread, Workspace } from "../../src/state/types";

const project = (id: string, name: string, path: string): Project => ({
  id,
  name,
  path,
});

const workspace = (id: string, root: string, branch: string): Workspace => ({
  id,
  root,
  repositoryId: `repo-${id}`,
  kind: "primary",
  owner: "external",
  state: "ready",
  branch: `refs/heads/${branch}`,
});

const thread = (id: string, extra: Partial<Thread> = {}): Thread => ({
  id,
  title: `Thread ${id}`,
  agentId: "claude",
  projectId: "p1",
  groupId: null,
  status: "idle",
  messages: [],
  approval: null,
  unread: false,
  turnStartedAt: null,
  permission: "supervised",
  plan: false,
  ...extra,
});

const modelOf = (t: Thread): [string, string] => [
  t.agentId === "codex" ? "Codex" : "Claude Code",
  t.model ?? "default",
];

describe("matchScore", () => {
  test("ranks prefix > word-start > substring > secondary > fuzzy subsequence", () => {
    const prefix = matchScore("auth", "auth middleware", "habi");
    const wordStart = matchScore("auth", "fix auth flow", "habi");
    const substring = matchScore("auth", "reauthorize", "habi");
    const secondary = matchScore("auth", "fix login", "habi fix/auth");
    const fuzzy = matchScore("af", "auth flow", "habi");
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(substring);
    expect(substring).toBeGreaterThan(secondary);
    expect(secondary).toBeGreaterThan(0);
    expect(fuzzy).toBeGreaterThan(0);
    expect(matchScore("zzz", "auth flow", "habi")).toBe(0);
  });

  test("requires every whitespace-separated token to match", () => {
    expect(
      matchScore("fix portfolio", "Fix hero", "portfolio main"),
    ).toBeGreaterThan(0);
    expect(matchScore("fix missing", "Fix hero", "portfolio main")).toBe(0);
  });
});

describe("buildSwitchRows", () => {
  const projects = [
    project("p1", "habi", "/Users/dev/projects/habi"),
    project("p2", "portfolio", "/Users/dev/projects/portfolio"),
  ];
  const workspaces = [
    workspace("w1", "/Users/dev/projects/habi", "feat/picker"),
    workspace("w2", "/Users/dev/projects/portfolio", "main"),
  ];
  const groups: Group[] = [{ id: "g1", name: "Work", collapsed: true }];

  test("orders needs-you threads first, then most recently active, excluding subagent rows", () => {
    const threads = [
      thread("t1", {
        title: "Older ready",
        projectId: "p1",
        workspaceId: "w1",
        messages: [{ role: "user", text: "a", at: 1000 }],
      }),
      thread("t2", {
        title: "Recent ready",
        projectId: "p2",
        workspaceId: "w2",
        messages: [{ role: "user", text: "b", at: 3000 }],
      }),
      thread("t3", {
        title: "Waiting parent",
        projectId: "p1",
        workspaceId: "w1",
        messages: [{ role: "user", text: "c", at: 2000 }],
      }),
      thread("c1", {
        parentId: "t3",
        projectId: "p1",
        status: "waiting",
        task: { title: "Review", mode: "review", status: "running" },
      }),
    ];

    const res = buildSwitchRows({
      threads,
      projects,
      workspaces,
      groups,
      activeThreadId: "t1",
      modelOf,
      tab: "threads",
      scopedProjectId: null,
      query: "",
    });
    expect(res.threadTotal).toBe(3);
    const ids = res.rows
      .filter((r) => r.kind === "thread")
      .map((r) => [r.thread.id, r.state, r.childCount, r.childWaiting]);
    expect(ids).toEqual([
      ["t3", "needs-you", 1, true],
      ["t2", "ready", 0, false],
      ["t1", "ready", 0, false],
    ]);
  });

  test("all tab caps empty-query threads so projects stay visible, and removes cap when searching", () => {
    const threads = Array.from({ length: ALL_THREADS_LIMIT + 3 }, (_, i) =>
      thread(`t${i}`, {
        title: `Task ${i}`,
        projectId: "p1",
        messages: [{ role: "user", text: "x", at: i * 100 }],
      }),
    );

    const idle = buildSwitchRows({
      threads,
      projects,
      workspaces,
      groups,
      activeThreadId: null,
      modelOf,
      tab: "all",
      scopedProjectId: null,
      query: "",
    });
    expect(idle.rows.filter((r) => r.kind === "thread")).toHaveLength(
      ALL_THREADS_LIMIT,
    );
    expect(
      idle.rows.some((r) => r.kind === "all-threads" && r.hidden === 3),
    ).toBe(true);
    expect(idle.rows.filter((r) => r.kind === "project")).toHaveLength(2);
    expect(idle.rows.some((r) => r.kind === "open-folder")).toBe(true);

    const searched = buildSwitchRows({
      threads,
      projects,
      workspaces,
      groups,
      activeThreadId: null,
      modelOf,
      tab: "all",
      scopedProjectId: null,
      query: "Task",
    });
    expect(searched.rows.filter((r) => r.kind === "thread")).toHaveLength(
      ALL_THREADS_LIMIT + 3,
    );
  });

  test("searches threads by branch, group, agent, and status words", () => {
    const threads = [
      thread("t1", {
        title: "Alpha",
        projectId: "p1",
        workspaceId: "w1",
        groupId: "g1",
        agentId: "codex",
        model: "gpt-5",
      }),
      thread("t2", {
        title: "Beta",
        projectId: "p2",
        workspaceId: "w2",
        status: "waiting",
      }),
    ];
    const query = (q: string) =>
      buildSwitchRows({
        threads,
        projects,
        workspaces,
        groups,
        activeThreadId: null,
        modelOf,
        tab: "threads",
        scopedProjectId: null,
        query: q,
      })
        .rows.filter((r) => r.kind === "thread")
        .map((r) => r.thread.id);

    expect(query("feat/picker")).toEqual(["t1"]);
    expect(query("work")).toEqual(["t1"]);
    expect(query("codex")).toEqual(["t1"]);
    expect(query("needs you")).toEqual(["t2"]);
  });

  test("drilling into a project shows new-in-project first and only that project's threads", () => {
    const threads = [
      thread("t1", { title: "Habi work", projectId: "p1" }),
      thread("t2", { title: "Site work", projectId: "p2" }),
    ];
    const res = buildSwitchRows({
      threads,
      projects,
      workspaces,
      groups,
      activeThreadId: "t1",
      modelOf,
      tab: "all",
      scopedProjectId: "p2",
      query: "",
    });
    expect(res.scopedProject?.id).toBe("p2");
    expect(res.rows.map((r) => r.kind)).toEqual([
      "new-in-project",
      "heading",
      "thread",
    ]);
    const onlyThread = res.rows.find((r) => r.kind === "thread");
    expect(onlyThread?.kind === "thread" && onlyThread.thread.id).toBe("t2");
  });
});
