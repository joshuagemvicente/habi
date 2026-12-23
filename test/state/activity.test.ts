import { expect, test } from "bun:test";
import { homedir } from "node:os";
import type { ToolCall } from "../../src/agents/types";
import {
  activity,
  activitySummary,
  thoughtHeading,
  thoughtText,
} from "../../src/state/activity";

const call = (
  kind: ToolCall["kind"],
  title: string,
  extra: Partial<ToolCall> = {},
): ToolCall => ({ id: title, kind, title, status: "done", ...extra });
const said = (...args: Parameters<typeof call>) => {
  const { verb, target } = activity(call(...args), "/p/shop");
  return `${verb} ${target}`.trim();
};

// Titles as Claude Code, Codex and Antigravity send them.
test("a call reads as a plain verb and a short target", () => {
  for (const [kind, title, want] of [
    ["read", "Read file '/p/shop/src/a b.ts'", "Read src/a b.ts"],
    ["read", "Read src/a.ts", "Read src/a.ts"],
    ["read", "src/a.ts", "Read src/a.ts"],
    ["read", "File ../other/x.md", "Read ../other/x.md"],
    ["read", `Read ${homedir()}/notes.md`, "Read ~/notes.md"],
    ["read", "/p/shopping/x.ts", "Read /p/shopping/x.ts"], // only starts like the project
    ["read", "View Image /tmp/m1.png", "Viewed /tmp/m1.png"],
    ["read", "List files in '/p/shop/src'", "Listed src"],
    ["read", "List files", "Listed ."],
    ["search", "src/**/*", "Searched files src/**/*"],
    ["search", "Search for 'a b' in src", "Searched for 'a b' in src"],
    ["search", "error: not found", "Searched for error: not found"],
    ["search", "Web search: bun docs", "Searched the web bun docs"],
    ["search", "Open page: https://www.bun.sh/docs", "Opened bun.sh/docs"],
    ["fetch", "https://opentui.dev/docs", "Fetched opentui.dev/docs"],
    ["execute", "git status", "Ran $ git status"],
    ["execute", "cd /p/shop && bun test", "Ran $ bun test"],
    ["execute", 'cd "/p/my shop"\nls', "Ran $ ls"],
    ["execute", "cd /p/shop", "Ran $ cd /p/shop"],
    ["execute", "python3 - <<'E'\nprint(1)\nE", "Ran $ python3 - <<'E' …"],
    ["execute", "habi: delegate_task", "Delegated a task"],
    ["execute", "habi: task_status", "Used habi · task_status"],
    ["other", "playwright: browser_click", "Used playwright · browser_click"],
    ["other", "Compact conversation", "Compact conversation"],
    ["other", "", "Used a tool"],
    ["execute", "", "Used a tool"],
    ["edit", "Editing files", "Edited files"],
    ["edit", "Write docs/a.md", "Edited docs/a.md"],
  ] as const)
    expect(said(kind, title)).toBe(want);
});

test("an edit names the files of its diff", () => {
  const patch = (path: string) =>
    `--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,1 @@\n-x\n+y`;
  const edit = (...paths: string[]) =>
    said("edit", "Editing files", { diff: paths.map(patch).join("\n") });
  expect(edit("/p/shop/src/a.ts")).toBe("Edited src/a.ts");
  expect(edit("a.ts", "b.ts", "c.ts")).toBe("Edited a.ts and 2 more files");
});

test("the tense follows the status: a call that waits or was refused did not run", () => {
  const verb = (status: ToolCall["status"]) =>
    activity(call("execute", "ls", { status }), "/p").verb;
  expect(
    (["pending", "running", "done", "failed", "rejected"] as const).map(verb),
  ).toEqual(["Run", "Running", "Ran", "Ran", "Run"]);
});

test("full: a command keeps what its row hides, but not a cd to the thread's own folder", () => {
  const full = (title: string) =>
    activity(call("execute", title), "/p/shop").full;
  expect(full("cd /p/shop; ls")).toBeUndefined();
  expect(full("cd /elsewhere; rm -r x")).toBe("cd /elsewhere; rm -r x");
  expect(full("ls\npwd")).toBe("ls\npwd");
});

test("a group is summed up by what it did", () => {
  const sum = (calls: ToolCall[], live?: boolean) =>
    activitySummary(calls, "/p", live);
  const reads = [
    call("read", "a.ts"),
    call("read", "/p/a.ts"), // the same file again
    call("read", "b.ts"),
    call("search", "x"),
  ];
  expect(sum(reads)).toBe("Explored 2 files, 1 search");
  expect(sum(reads, true)).toBe("Exploring 2 files, 1 search");
  expect(
    sum([
      ...reads,
      call("execute", "ls"),
      call("execute", "pwd", { status: "failed" }),
      call("execute", "rm x", { status: "rejected" }), // did not run
      call("other", "playwright: click"),
      call("other", "playwright: type"),
      call("execute", "habi: delegate_task"),
      call("other", "ToolSearch"),
    ]),
  ).toBe(
    "Explored 2 files, 1 search · ran 2 commands: ls, pwd · used playwright · delegated 1 task · 1 other step",
  );
  expect(sum([call("execute", "ls", { status: "running" })])).toBe(
    "Running 1 command: ls",
  );
  expect(sum([call("search", "a"), call("search", "b")])).toBe(
    "Searched 2 times",
  );
  const commands = [
    "cd /p; CI=1 bun test",
    "/usr/bin/git log",
    "(ls)",
    "sed x",
    "rg y",
    "git diff",
  ];
  expect(sum(commands.map((c) => call("execute", c)))).toBe(
    "Ran 6 commands: bun, git, sed +1",
  );
  expect(sum([call("execute", "x", { status: "rejected" })])).toBe("1 step");
});

test("thinking takes its newest **heading** as its title", () => {
  const text = "**Checking limits**\n\nSome **bold** words.\n\n**Fixing it**";
  expect(thoughtHeading(text)).toBe("Fixing it");
  expect(thoughtHeading("only **bold** words")).toBeUndefined();
  expect(thoughtText(text)).toBe(
    "Checking limits\n\nSome **bold** words.\n\nFixing it",
  );
});
