import { expect, test } from "bun:test";
import { unifiedDiff } from "../../src/agents/transports/acp/map";
import type { ToolCall } from "../../src/agents/types";
import { editedPaths } from "../../src/state/edited";
import { sampleState } from "../fixtures/sample";
import { defaultSettings } from "../../src/core/settings";

const thread = (calls: Partial<ToolCall>[], subdir?: string) => ({
  ...sampleState(defaultSettings).threads[0]!,
  subdir,
  messages: calls.map((c, i) => ({
    role: "tool" as const,
    call: {
      ...{ id: `${i}`, title: "t", kind: "edit" as const },
      ...{ status: "done" as const, ...c },
    },
  })),
});
const edit = (path: string) => ({ diff: unifiedDiff(path, "a\n", "b\n") });

test("absolute and relative paths, also from a subfolder, become paths in the checkout", () => {
  const t = thread(
    [edit("/repo/a.ts"), edit("b.ts"), edit("../c.ts"), edit("/repo/a.ts")],
    "packages/api",
  );
  expect([...editedPaths(t, "/repo")]).toEqual([
    "a.ts",
    "packages/api/b.ts",
    "packages/c.ts",
  ]);
});

test("a path outside the checkout is left out; a folder with the same beginning is outside", () => {
  const t = thread([edit("/repo2/a.ts"), edit("../x.ts"), edit("/etc/hosts")]);
  expect(editedPaths(t, "/repo").size).toBe(0);
});

test("a path in the agent's own spelling of its folder counts", () => {
  const t = thread([edit("/link/a.ts")], "packages/api");
  expect([...editedPaths(t, "/repo", "/link")]).toEqual(["packages/api/a.ts"]);
});

test("a rename is both names; a new and a deleted file their one name", () => {
  const diff = [
    "--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-a\n+b",
    "--- /dev/null\n+++ b/made.ts\n@@ -0,0 +1 @@\n+b",
    "--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-b",
  ].join("\n");
  expect([...editedPaths(thread([{ diff }]), "/repo")]).toEqual([
    "old.ts",
    "new.ts",
    "made.ts",
    "gone.ts",
  ]);
});

test("only edits that went through or go on count, and only with a diff that parses", () => {
  const t = thread([
    { ...edit("run.ts"), status: "running" },
    { ...edit("no.ts"), status: "rejected" },
    { ...edit("bad.ts"), status: "failed" },
    { ...edit("ask.ts"), status: "pending" },
    { ...edit("cmd.ts"), kind: "execute" },
    { diff: "garbage" },
    {},
  ]);
  expect([...editedPaths(t, "/repo")]).toEqual(["run.ts"]);
});
