// SPEC-v1 step 3: saving and loading in habi.db.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  attachThreads,
  loadMessages,
  withMessages,
  tidyDb,
  loadState,
  openDb,
  saveState,
} from "../../src/core/db";
import { sampleState } from "../fixtures/sample";
import { reducer } from "../../src/state/reducer";
import { defaultSettings } from "../../src/core/settings";
import { summaryOf } from "../../src/state/summary";
import type { Action, AppState, Message } from "../../src/state/types";
import { placeOf } from "../../src/workspace/context";
import { makeRepo, sh, tempDir } from "../fixtures/repo";

const cwd = sampleState().projects[0]!.path;
const fresh = () => openDb(":memory:");
const saved = (state: AppState) => {
  const db = fresh();
  saveState(db, null, state);
  return db;
};
const thread = (s: AppState, id: string) => s.threads.find((t) => t.id === id)!;
/** The state with every thread opened. */
const opened = (db: ReturnType<typeof openDb>, state: AppState): AppState =>
  state.threads.reduce(
    (s, t) => withMessages(s, t.id, loadMessages(db, t.id)),
    state,
  );

describe("habi.db", () => {
  test("projects, groups, idle and failed threads come back as they were", () => {
    const before = sampleState();
    const db = saved(before);
    const after = opened(db, loadState(db, defaultSettings, cwd));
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
      expect(t).toMatchObject({
        status: "idle",
        approval: null,
        turnStartedAt: null,
        unread: false,
      });
      expect(t.messages.at(-1)).toMatchObject({
        role: "turn-end",
        reason: "cancelled",
      });
      expect(
        t.messages.some(
          (m) =>
            m.role === "tool" &&
            (m.call.status === "running" || m.call.status === "pending"),
        ),
      ).toBe(false);
    }
  });

  test("the agent's session id is saved and comes back", () => {
    const s = sampleState();
    const t1 = { ...s.threads[0]!, sessionId: "s-1" };
    const after = loadState(
      saved({ ...s, threads: [t1] }),
      defaultSettings,
      cwd,
    );
    expect(after.threads[0]!.sessionId).toBe("s-1");
  });

  test("image bytes come back as bytes", () => {
    const s = sampleState();
    const bytes = Uint8Array.from([1, 2, 255]);
    const t1 = {
      ...s.threads[0]!,
      messages: [
        { role: "image" as const, image: { name: "a.png", source: bytes } },
      ],
    };
    const db = saved({ ...s, threads: [t1] });
    expect(loadMessages(db, t1.id)).toEqual([
      { role: "image", image: { name: "a.png", source: bytes } },
    ]);
  });

  test("a tool result's image bytes come back as bytes too", () => {
    const s = sampleState();
    const call = {
      id: "r1",
      title: "a.png",
      kind: "read" as const,
      status: "done" as const,
      images: [{ name: "image.png", source: Uint8Array.from([9, 0]) }],
    };
    const t1 = {
      ...s.threads[0]!,
      messages: [{ role: "tool" as const, call }],
    };
    expect(loadMessages(saved({ ...s, threads: [t1] }), t1.id)).toEqual([
      { role: "tool", call },
    ]);
  });

  test("image bytes an older habi saved move to files once, and the rows then hold the path", () => {
    const s = sampleState();
    const bytes = new Uint8Array(300_000).fill(7);
    const call = {
      id: "r1",
      title: "a.png",
      kind: "read" as const,
      status: "done" as const,
      images: [{ name: "image.png", source: bytes }],
    };
    const t1 = {
      ...s.threads[0]!,
      messages: [
        { role: "tool" as const, call },
        { role: "image" as const, image: { name: "a.png", source: bytes } },
      ],
    };
    const prompt = { text: "q", images: [{ name: "p.png", source: bytes }] };
    const db = saved({ ...s, threads: [t1], queues: { t1: [prompt] } });
    db.run("UPDATE threads SET summary = NULL"); // as it was before schema 11
    const size = () =>
      (
        db.query("SELECT sum(length(json)) AS n FROM messages").get() as {
          n: number;
        }
      ).n;
    expect(size()).toBeGreaterThan(2 * 300_000);
    const dir = join(tempDir(), "images");
    const after = loadState(db, defaultSettings, cwd, dir);
    const [file] = readdirSync(dir);
    const source = join(dir, file!);
    expect(readFileSync(source)).toEqual(Buffer.from(bytes));
    const messages = loadMessages(db, t1.id);
    expect(messages).toEqual([
      {
        role: "tool",
        call: { ...call, images: [{ name: "image.png", source }] },
      },
      { role: "image", image: { name: "a.png", source } },
    ]);
    expect(after.queues).toEqual({
      t1: [{ text: "q", images: [{ name: "p.png", source }] }],
    });
    expect(size()).toBeLessThan(1000);
    loadState(db, defaultSettings, cwd, dir);
    expect(loadMessages(db, t1.id)).toEqual(messages);
  });

  test("tidyDb: a file that is mostly free gets small; one in use is left as it is", () => {
    const path = join(tempDir(), "habi.db");
    const change = (sql: string) => {
      const db = openDb(path);
      db.run(sql);
      db.close();
      tidyDb(path);
      return statSync(path).size;
    };
    const full = change("CREATE TABLE big AS SELECT zeroblob(1000000) AS x");
    expect(full).toBeGreaterThan(1_000_000);
    expect(change("DELETE FROM big")).toBeLessThan(full / 2);
  });

  test("only what changed is written; a deleted group leaves its threads ungrouped", () => {
    const s0 = sampleState();
    const db = saved(s0);
    const s1 = reducer(s0, { type: "group-delete", groupId: "g1" });
    const s2 = reducer(s1, {
      type: "thread-move",
      threadId: "t4",
      groupId: "g2",
    });
    saveState(db, s0, s1);
    saveState(db, s1, s2);
    const after = loadState(db, defaultSettings, cwd);
    expect(after.groups.map((g) => g.id)).toEqual(["g2"]);
    expect(thread(after, "t1").groupId).toBeNull();
    expect(thread(after, "t4").groupId).toBe("g2");
  });

  test("a start reads no messages, and what changes in an unopened thread leaves its history as it is", () => {
    const s0 = sampleState();
    const db = saved(s0);
    const history = () => loadMessages(db, "t1");
    const before = history();
    expect(before.length).toBeGreaterThan(1);
    let state = loadState(db, defaultSettings, cwd);
    expect(state.threads.flatMap((t) => t.messages)).toEqual([]);
    expect(thread(state, "t1").summary).toEqual(
      summaryOf(thread(s0, "t1").messages),
    );
    for (const action of [
      { type: "thread-rename", threadId: "t1", title: "new" },
      { type: "thread-pin", threadId: "t1" },
      { type: "thread-move", threadId: "t1", groupId: "g2" },
      { type: "group-delete", groupId: "g2" },
    ] as Action[]) {
      const next = reducer(state, action);
      saveState(db, state, next);
      state = next;
      expect(history()).toEqual(before);
    }
    saveState(db, state, state, true); // quit writes every thread
    expect(history()).toEqual(before);
    const again = thread(loadState(db, defaultSettings, cwd), "t1");
    expect(again).toMatchObject({ title: "new", pinned: true, groupId: null });
    expect(again.summary).toEqual(thread(state, "t1").summary);
  });

  describe("only the rows from the first changed message on are written", () => {
    const text = (n: number): Message => ({ role: "notice", text: `m${n}` });
    const one = (messages: Message[]): AppState => {
      const s = sampleState();
      return {
        ...s,
        threads: [
          { ...s.threads[0]!, status: "idle", approval: null, messages },
        ],
      };
    };
    /** A database with the thread saved, and the seq of each row written since. */
    const start = (messages: Message[]) => {
      const db = saved(one(messages));
      db.run(
        "CREATE TEMP TABLE written (seq); CREATE TEMP TRIGGER w AFTER INSERT ON messages BEGIN INSERT INTO written VALUES (new.seq); END",
      );
      const rows = () => {
        const seqs = db.query("SELECT seq FROM written").values().flat();
        db.run("DELETE FROM written");
        return seqs;
      };
      let state = one(messages);
      const save = (next: Message[]) => {
        const to = {
          ...state,
          threads: [{ ...state.threads[0]!, messages: next }],
        };
        saveState(db, state, to);
        state = to;
        expect(loadMessages(openDb(db.filename), "t1")).toEqual(next);
        return rows();
      };
      return { db, save };
    };
    const file = () => join(tempDir(), "habi.db");
    const saved = (state: AppState) => {
      const db = openDb(file());
      saveState(db, null, state);
      return db;
    };

    test("a turn's end adds its rows; a change in the middle writes from there; a shorter thread loses its end", () => {
      const first = [text(0), text(1), text(2)];
      const { save } = start(first);
      expect(save([...first, text(3), text(4)])).toEqual([3, 4]);
      const changed = [first[0]!, first[1]!, text(22), text(3)];
      expect(save(changed)).toEqual([2, 3]);
      expect(save(changed.slice(0, 2))).toEqual([]);
      expect(save([...changed.slice(0, 2), text(5)])).toEqual([2]);
      expect(save([])).toEqual([]);
    });

    test("a thread opened from the database is not written again whole", () => {
      const { db } = start([text(0), text(1)]);
      const again = openDb(db.filename);
      again.run(
        "CREATE TEMP TABLE written (seq); CREATE TEMP TRIGGER w AFTER INSERT ON messages BEGIN INSERT INTO written VALUES (new.seq); END",
      );
      const unloaded = loadState(again, defaultSettings, cwd);
      const loaded = withMessages(unloaded, "t1", loadMessages(again, "t1"));
      const next = reducer(loaded, {
        type: "user-message",
        threadId: "t1",
        text: "more",
        at: 1,
      });
      saveState(again, loaded, next, true);
      expect(again.query("SELECT seq FROM written").values().flat()).toEqual([
        2,
      ]);
      expect(loadMessages(openDb(db.filename), "t1")).toHaveLength(3);
    });

    test("rows that something else changed, and a save that failed, are no base: all is written", () => {
      const first = [text(0), text(1)];
      const { db, save } = start(first);
      db.run("DELETE FROM messages WHERE seq = 1"); // another habi on the same file
      expect(save([...first, text(2)])).toEqual([0, 1, 2]);

      const kept = [...first, text(2)];
      const failing = start(kept);
      failing.db.run(
        "CREATE TEMP TRIGGER fail BEFORE INSERT ON queue BEGIN SELECT RAISE(ABORT, 'no'); END",
      );
      const state = one(kept);
      const next = {
        ...state,
        queues: { t1: ["later"] },
        threads: [
          {
            ...state.threads[0]!,
            messages: [...kept.slice(0, 2), text(9)],
          },
        ],
      };
      // The thread is written, then the queue fails and the transaction takes the thread's rows back.
      expect(() => saveState(failing.db, state, next)).toThrow("no");
      expect(loadMessages(openDb(failing.db.filename), "t1")).toEqual(kept);
      failing.db.run("DROP TRIGGER fail");
      expect(failing.save([...kept.slice(0, 2), text(9), text(10)])).toEqual([
        0, 1, 2, 3,
      ]);
    });
  });

  test("a removed thread is deleted with its messages", () => {
    const s0 = sampleState();
    const db = saved(s0);
    saveState(db, s0, {
      ...s0,
      threads: s0.threads.filter((t) => t.id !== "t1"),
    });
    expect(
      db
        .query("SELECT count(*) AS n FROM messages WHERE thread_id = 't1'")
        .get(),
    ).toEqual({ n: 0 });
    expect(
      loadState(db, defaultSettings, cwd).threads.map((t) => t.id),
    ).toEqual(["t4"]);
  });

  test("the start folder becomes a saved project; an empty database gives no threads", () => {
    const db = fresh();
    const first = loadState(db, defaultSettings, "/tmp/somewhere");
    expect(first.projects).toEqual([
      { id: expect.any(String), name: "somewhere", path: "/tmp/somewhere" },
    ]);
    expect(first.threads).toEqual([]);
    expect(first.activeThreadId).toBeNull();
    expect(loadState(db, defaultSettings, "/tmp/somewhere").projects).toEqual(
      first.projects,
    ); // same id, not a second one
  });

  test("a database from a newer habi is refused, not changed", () => {
    const path = join(mkdtempSync(join(tmpdir(), "habi-db-")), "habi.db");
    const db = new Database(path);
    db.run("PRAGMA user_version = 99");
    db.close();
    expect(() => openDb(path)).toThrow("newer habi");
  });
});

test("E1: a file database uses WAL and waits 2 s for a lock", () => {
  const db = openDb(join(mkdtempSync(join(tmpdir(), "habi-")), "habi.db"));
  expect(db.query("PRAGMA journal_mode").get()).toEqual({
    journal_mode: "wal",
  });
  expect(db.query("PRAGMA busy_timeout").get()).toEqual({ timeout: 2000 });
  db.close();
});

describe("E2: the queue is saved", () => {
  const add = (s: AppState, threadId: string, text: string) =>
    reducer(s, { type: "queue-add", threadId, text });

  test("two queued prompts come back in order; a removed one stays removed; a deleted thread takes its rows", () => {
    const s0 = sampleState();
    const db = saved(s0);
    const s1 = add(add(s0, "t1", "one"), "t1", "two");
    saveState(db, s0, s1);
    expect(loadState(db, defaultSettings, cwd).queues).toEqual({
      t1: ["one", "two"],
    });
    const s2 = reducer(s1, { type: "queue-remove", threadId: "t1", index: 0 });
    saveState(db, s1, s2);
    expect(loadState(db, defaultSettings, cwd).queues).toEqual({ t1: ["two"] });
    const s3 = reducer(s2, { type: "thread-delete", threadId: "t1" });
    saveState(db, s2, s3);
    expect(db.query("SELECT count(*) AS n FROM queue").get()).toEqual({ n: 0 });
  });

  test("a new thread that never had a turn keeps its queue", () => {
    const s0 = sampleState();
    const db = saved(s0);
    const s1 = reducer(s0, {
      type: "thread-create",
      id: "new",
      projectId: s0.projects[0]!.id,
      agentId: "claude",
    });
    saveState(db, s0, s1);
    const s2 = add(s1, "new", "later");
    saveState(db, s1, s2);
    expect(loadState(db, defaultSettings, cwd).queues).toEqual({
      new: ["later"],
    });
  });

  test("a queue of a thread not written yet does not stop the save (foreign key)", () => {
    const s0 = sampleState(); // t3 runs, so it has no row yet
    const db = saved(s0);
    const s1 = reducer(add(add(s0, "t3", "x"), "t1", "kept"), {
      type: "group-delete",
      groupId: "g2",
    });
    saveState(db, s0, s1);
    const after = loadState(db, defaultSettings, cwd);
    expect(after.queues).toEqual({ t1: ["kept"] });
    expect(after.groups.map((g) => g.id)).toEqual(["g1"]); // the rest of the save went through
  });

  test("a version 1 database gets the queue table", () => {
    const path = join(mkdtempSync(join(tmpdir(), "habi-db-")), "habi.db");
    const old = new Database(path);
    old.run("PRAGMA user_version = 1");
    old.close();
    const db = openDb(path);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 11 });
    expect(db.query("SELECT count(*) AS n FROM queue").get()).toEqual({ n: 0 });
    db.close();
  });
});

describe("SPEC-v2 step 3: the thread's model", () => {
  test("is saved and comes back; none stays none", () => {
    const s = sampleState();
    const after = loadState(
      saved({
        ...s,
        threads: [{ ...s.threads[0]!, model: "fake-b" }, s.threads[3]!],
      }),
      defaultSettings,
      cwd,
    );
    expect(after.threads.map((t) => t.model)).toEqual(["fake-b", undefined]);
  });

  test("a version 2 database gets the model column, and its threads load", () => {
    const path = join(mkdtempSync(join(tmpdir(), "habi-db-")), "habi.db");
    const old = new Database(path);
    old.run(`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE);
      CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), group_id TEXT,
        title TEXT NOT NULL, agent_id TEXT NOT NULL, status TEXT NOT NULL,
        permission TEXT NOT NULL, plan INTEGER NOT NULL, session_id TEXT, updated_at INTEGER NOT NULL);
      INSERT INTO projects VALUES ('p1', 'habi', '${cwd}');
      INSERT INTO threads VALUES ('old', 'p1', NULL, 'Old', 'claude', 'idle', 'supervised', 0, NULL, 1);
      PRAGMA user_version = 2;`);
    old.close();
    const db = openDb(path);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 11 });
    const loaded = loadState(db, defaultSettings, cwd);
    expect(thread(loaded, "old")).toMatchObject({
      title: "Old",
      model: undefined,
    });
    saveState(
      db,
      loaded,
      reducer(loaded, { type: "thread-model", threadId: "old", model: "m1" }),
    );
    expect(thread(loadState(db, defaultSettings, cwd), "old").model).toBe("m1");
    db.close();
  });
});

describe("SPEC-v2 step 4: child threads", () => {
  const family = (
    childStatus: "idle" | "running",
    taskStatus: "running" | "done",
  ) => {
    const s = sampleState();
    const parent = s.threads[0]!;
    const child = {
      ...s.threads[3]!,
      id: "c1",
      title: "review",
      agentId: "claude",
      parentId: parent.id,
      model: "m1",
      status: childStatus,
      task: {
        title: "Review the fix",
        mode: "review" as const,
        status: taskStatus,
        ...(taskStatus === "done" ? { result: "looks good" } : {}),
      },
    };
    return { ...s, threads: [parent, child] };
  };

  test("parentId and task are saved and come back", () => {
    const before = family("idle", "done");
    const after = loadState(saved(before), defaultSettings, cwd);
    expect(thread(after, "c1")).toMatchObject({
      parentId: "t1",
      task: {
        title: "Review the fix",
        mode: "review",
        status: "done",
        result: "looks good",
      },
    });
    expect(thread(after, "t1").parentId).toBeUndefined();
  });

  test("a child is written while its parent's first turn runs (no foreign key stops the save)", () => {
    const s = family("idle", "done");
    const db = fresh();
    saveState(db, null, {
      ...s,
      threads: [
        { ...s.threads[0]!, id: "p-new", status: "running" },
        { ...s.threads[1]!, parentId: "p-new" },
      ],
    });
    expect(
      db.query("SELECT parent_id FROM threads WHERE id = 'c1'").get(),
    ).toEqual({ parent_id: "p-new" });
  });

  test("a task that ran at quit loads as interrupted, and its parent gets the report queued, once", () => {
    const db = fresh();
    saveState(db, null, family("running", "running"), true);
    const after = loadState(db, defaultSettings, cwd);
    expect(thread(after, "c1").task).toEqual({
      title: "Review the fix",
      mode: "review",
      status: "interrupted",
      run: 1,
      runs: [{ status: "interrupted", at: 0 }],
      result:
        "habi stopped before this run ended. Files it changed stay changed.",
    });
    expect(after.queues.t1).toEqual([
      'Task "Review the fix" on Claude Code/m1 interrupted: habi stopped before this run ended. Files it changed stay changed.\n\n[taskId c1, run 1]',
    ]);
    expect(after.queues.c1).toBeUndefined();
    // A crash before the next save: the second start reports nothing new.
    expect(loadState(db, defaultSettings, cwd).queues.t1).toHaveLength(1);
  });

  test("a child whose parent is gone loads as a thread of its own", () => {
    const s = family("idle", "done");
    const after = loadState(
      saved({ ...s, threads: [s.threads[1]!] }),
      defaultSettings,
      cwd,
    );
    expect(thread(after, "c1").parentId).toBeUndefined();
  });

  test("a version 3 database gets parent_id and task", () => {
    const path = join(mkdtempSync(join(tmpdir(), "habi-db-")), "habi.db");
    const old = new Database(path);
    old.run(`CREATE TABLE threads (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, group_id TEXT, title TEXT NOT NULL, agent_id TEXT NOT NULL,
      status TEXT NOT NULL, permission TEXT NOT NULL, plan INTEGER NOT NULL, session_id TEXT, updated_at INTEGER NOT NULL, model TEXT);
      PRAGMA user_version = 3;`);
    old.close();
    const db = openDb(path);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 11 });
    const columns = (
      db.query("PRAGMA table_info(threads)").all() as { name: string }[]
    ).map((c) => c.name);
    expect(columns).toContain("parent_id");
    expect(columns).toContain("task");
    db.close();
  });
});

test("SPEC-phase2 step 25: the other agents' sessions and a pending handoff are saved and come back", () => {
  const s = sampleState();
  const t = {
    ...s.threads[0]!,
    agentSessions: { claude: { sessionId: "c-1", seen: 4 } },
    handoffFrom: 4,
  };
  const after = loadState(
    saved({ ...s, threads: [t, ...s.threads.slice(1)] }),
    defaultSettings,
    cwd,
  );
  expect(thread(after, t.id)).toMatchObject({
    agentSessions: { claude: { sessionId: "c-1", seen: 4 } },
    handoffFrom: 4,
  });
  expect(
    after.threads
      .filter((x) => x.id !== t.id)
      .every(
        (x) => x.agentSessions === undefined && x.handoffFrom === undefined,
      ),
  ).toBe(true);
});

test("SPEC-phase2 step 22: a pin is saved and comes back", () => {
  const s = sampleState();
  const t = { ...s.threads[0]!, pinned: true };
  const after = loadState(
    saved({ ...s, threads: [t, ...s.threads.slice(1)] }),
    defaultSettings,
    cwd,
  );
  expect(thread(after, t.id).pinned).toBe(true);
  expect(
    after.threads.filter((x) => x.id !== t.id).every((x) => !x.pinned),
  ).toBe(true);
});

test("SPEC-phase2 step 18: a thread's effort is saved and comes back", () => {
  const s = sampleState();
  const t = { ...s.threads[0]!, effort: "high" };
  const after = loadState(
    saved({ ...s, threads: [t, ...s.threads.slice(1)] }),
    defaultSettings,
    cwd,
  );
  expect(thread(after, t.id).effort).toBe("high");
  expect(
    after.threads
      .filter((x) => x.id !== t.id)
      .every((x) => x.effort === undefined),
  ).toBe(true);
});

test("audit finding 1: after switches before any prompt, the pending handoff and what each agent saw survive a restart", () => {
  const s = sampleState();
  const switchTo = (st: typeof s, agentId: string) =>
    reducer(st, {
      type: "thread-agent",
      threadId: st.threads[0]!.id,
      agentId,
      from: "A",
      to: "B",
    });
  const first = {
    ...s.threads[0]!,
    status: "idle" as const,
    approval: null,
    agentId: "claude",
    sessionId: "c-1",
  };
  let st = { ...s, threads: [first, ...s.threads.slice(1)] };
  st = switchTo(switchTo(switchTo(st, "codex"), "claude"), "codex");
  const after = thread(loadState(saved(st), defaultSettings, cwd), first.id);
  expect(after.handoffFrom).toBe(0);
  expect(after.agentSessions?.claude).toEqual({
    sessionId: "c-1",
    seen: first.messages.length,
  });
});

test("schema 10: a version 9 queue stays, and a queued image is there after a restart", () => {
  const path = join(tempDir(), "habi.db");
  const s = sampleState();
  const id = s.threads[0]!.id;
  let db = openDb(path);
  saveState(db, null, { ...s, queues: { [id]: ["later"] } }, true);
  db.exec("ALTER TABLE queue DROP COLUMN images; PRAGMA user_version = 9;");
  db.close();

  db = openDb(path);
  const before = loadState(db, defaultSettings, tempDir());
  expect(before.queues[id]).toEqual(["later"]);
  const image = { name: "a.png", source: new Uint8Array([1, 2]), at: 5 };
  const queue = ["later", { text: "look [Image #1]", images: [image] }];
  saveState(db, before, { ...before, queues: { [id]: queue } }, true);
  db.close();
  db = openDb(path);
  expect(loadState(db, defaultSettings, tempDir()).queues[id]).toEqual(queue);
  db.close();
});

describe("schema 8: workspaces", () => {
  /** A database file as habi 0.3 left it. */
  function old(state: AppState) {
    const home = tempDir();
    const path = join(home, "habi.db");
    const db = openDb(path);
    saveState(db, null, state, true);
    db.exec(`DROP TABLE workspaces; DROP TABLE repositories; DROP TABLE workspace_operations;
      ALTER TABLE threads DROP COLUMN workspace_id; ALTER TABLE threads DROP COLUMN subdir;
      ALTER TABLE threads DROP COLUMN context; ALTER TABLE projects DROP COLUMN workspace;
      PRAGMA user_version = 7;`);
    db.close();
    return { home, path };
  }

  test("a version 7 database keeps everything, and each thread stays in the folder it had", () => {
    const base = tempDir();
    const repo = makeRepo(join(base, "atlas"));
    const tree = join(base, "tree");
    sh(repo, "worktree", "add", "-q", "-b", "side", tree);
    const s = sampleState();
    const at = (id: string, path: string) => ({ ...s.projects[0]!, id, path });
    const before: AppState = {
      ...s,
      projects: [
        at("p1", repo),
        at("sub", join(repo, "packages/api")),
        at("gone", join(base, "gone")),
      ],
      queues: { t1: ["later"] },
      threads: [
        { ...s.threads[0]!, id: "t1", projectId: "p1" },
        { ...s.threads[0]!, id: "t2", projectId: "sub" },
        { ...s.threads[0]!, id: "t3", projectId: "gone" },
        {
          ...s.threads[0]!,
          id: "t4",
          projectId: "p1",
          parentId: "t1",
          task: { status: "done", mode: "edit", wait: false, worktree: tree },
        } as never,
      ],
    };
    const { home, path } = old(before);
    const db = openDb(path);
    const backup = readdirSync(home).find((f) => f.includes(".schema7-"))!;
    expect(
      new Database(join(home, backup), { readonly: true })
        .query("PRAGMA user_version")
        .get(),
    ).toEqual({ user_version: 7 });

    const loaded = loadState(db, defaultSettings, repo);
    const { messages, sessionId } = thread(before, "t1");
    expect(thread(loaded, "t1")).toMatchObject({ messages: [], sessionId });
    expect(loadMessages(db, "t1")).toEqual(messages);
    expect(loaded.queues.t1).toHaveLength(1);
    attachThreads(db, loaded);
    const now = loadState(db, defaultSettings, repo); // as the next start reads it
    const place = (id: string) => placeOf(now, thread(now, id));
    expect(place("t1")).toMatchObject({ cwd: repo, root: repo });
    expect(place("t2")).toMatchObject({
      cwd: join(repo, "packages/api"),
      root: repo,
    });
    expect(place("t4")).toMatchObject({ cwd: tree, root: tree });
    expect(place("t3").cwd).toBe(join(base, "gone"));
    expect(place("t3").error).toContain("not available");
    expect(existsSync(join(base, "gone"))).toBe(false);
    expect(now.workspaces).toHaveLength(3);
    expect(now.repositories).toHaveLength(1);
    expect(now.workspaces.every((w) => w.owner === "external")).toBe(true);
    expect(attachThreads(db, now)).toBe(now); // once is enough
    db.close();
    for (const dir of [home, base]) rmSync(dir, { recursive: true });
  });

  test("a migration that fails changes nothing", () => {
    const { home, path } = old(sampleState());
    const db = new Database(path);
    // A view with the new table's name: creating the index on it fails after the first changes.
    db.exec("CREATE VIEW workspace_operations AS SELECT 1 AS id");
    const schema = () =>
      db.query("SELECT name, sql FROM sqlite_master ORDER BY name").all();
    const before = schema();
    expect(() => openDb(path)).toThrow();
    expect(schema()).toEqual(before);
    expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 7 });
    db.close();
    rmSync(home, { recursive: true });
  });
});
