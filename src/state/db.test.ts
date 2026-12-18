// SPEC-v1 step 3: saving and loading in likha.db.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadState, openDb, saveState } from "./db";
import { sampleState } from "./fixtures/sample";
import { reducer } from "./reducer";
import { defaultSettings } from "./settings";
import type { AppState } from "./types";

const cwd = sampleState().projects[0]!.path;
const fresh = () => openDb(":memory:");
const saved = (state: AppState) => {
  const db = fresh();
  saveState(db, null, state);
  return db;
};
const thread = (s: AppState, id: string) => s.threads.find((t) => t.id === id)!;

describe("likha.db", () => {
  test("projects, groups, idle and failed threads come back as they were", () => {
    const before = sampleState();
    const after = loadState(saved(before), defaultSettings, cwd);
    expect(after.projects).toEqual(before.projects);
    expect(after.groups).toEqual(before.groups);
    expect(after.threads.map((t) => t.id)).toEqual(["t1", "t4"]); // t2 waits and t3 runs: written when their turn ends
    expect(thread(after, "t1")).toEqual(thread(before, "t1"));
    expect(thread(after, "t4")).toEqual(thread(before, "t4"));
    expect(after.activeThreadId).toBe("t1");
  });

  test("on quit (all) a running or waiting thread is written, and loads as ended: no approval, no open call", () => {
    const db = fresh();
    saveState(db, null, sampleState(), true);
    const after = loadState(db, defaultSettings, cwd);
    for (const id of ["t2", "t3"]) {
      const t = thread(after, id);
      expect(t).toMatchObject({ status: "idle", approval: null, turnStartedAt: null, unread: false });
      expect(t.messages.at(-1)).toMatchObject({ role: "turn-end", reason: "cancelled" });
      expect(t.messages.some((m) => m.role === "tool" && (m.call.status === "running" || m.call.status === "pending"))).toBe(false);
    }
  });

  test("the agent's session id is saved and comes back", () => {
    const s = sampleState();
    const t1 = { ...s.threads[0]!, sessionId: "s-1" };
    const after = loadState(saved({ ...s, threads: [t1] }), defaultSettings, cwd);
    expect(after.threads[0]!.sessionId).toBe("s-1");
  });

  test("image bytes come back as bytes", () => {
    const s = sampleState();
    const bytes = Uint8Array.from([1, 2, 255]);
    const t1 = { ...s.threads[0]!, messages: [{ role: "image" as const, image: { name: "a.png", source: bytes } }] };
    const after = loadState(saved({ ...s, threads: [t1] }), defaultSettings, cwd);
    expect(after.threads[0]!.messages).toEqual([{ role: "image", image: { name: "a.png", source: bytes } }]);
  });

  test("only what changed is written; a deleted group leaves its threads ungrouped", () => {
    const s0 = sampleState();
    const db = saved(s0);
    const s1 = reducer(s0, { type: "group-delete", groupId: "g1" });
    const s2 = reducer(s1, { type: "thread-move", threadId: "t4", groupId: "g2" });
    saveState(db, s0, s1);
    saveState(db, s1, s2);
    const after = loadState(db, defaultSettings, cwd);
    expect(after.groups.map((g) => g.id)).toEqual(["g2"]);
    expect(thread(after, "t1").groupId).toBeNull();
    expect(thread(after, "t4").groupId).toBe("g2");
  });

  test("a removed thread is deleted with its messages", () => {
    const s0 = sampleState();
    const db = saved(s0);
    saveState(db, s0, { ...s0, threads: s0.threads.filter((t) => t.id !== "t1") });
    expect(db.query("SELECT count(*) AS n FROM messages WHERE thread_id = 't1'").get()).toEqual({ n: 0 });
    expect(loadState(db, defaultSettings, cwd).threads.map((t) => t.id)).toEqual(["t4"]);
  });

  test("the start folder becomes a saved project; an empty database gives no threads", () => {
    const db = fresh();
    const first = loadState(db, defaultSettings, "/tmp/somewhere");
    expect(first.projects).toEqual([{ id: expect.any(String), name: "somewhere", path: "/tmp/somewhere" }]);
    expect(first.threads).toEqual([]);
    expect(first.activeThreadId).toBeNull();
    expect(loadState(db, defaultSettings, "/tmp/somewhere").projects).toEqual(first.projects); // same id, not a second one
  });

  test("a database from a newer likha is refused, not changed", () => {
    const path = join(mkdtempSync(join(tmpdir(), "likha-db-")), "likha.db");
    const db = new Database(path);
    db.run("PRAGMA user_version = 99");
    db.close();
    expect(() => openDb(path)).toThrow("newer likha");
  });
});

test("E1: a file database uses WAL and waits 2 s for a lock", () => {
  const db = openDb(join(mkdtempSync(join(tmpdir(), "likha-")), "likha.db"));
  expect(db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  expect(db.query("PRAGMA busy_timeout").get()).toEqual({ timeout: 2000 });
  db.close();
});
