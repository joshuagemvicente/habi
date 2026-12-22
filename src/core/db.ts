// Saves projects, groups, threads and messages in ~/.habi/habi.db, and loads them on start (SPEC-v1 sections 4–6).
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { habiHome, type Settings } from "./settings";
import { reducer } from "../state/reducer";
import { taskReport } from "../state/tasks";
import type { AppState, Group, Message, Project, Thread } from "../state/types";

export const dbPath = join(habiHome, "habi.db");
const version = 7; // 2: the queue table (feedback.md E2); 3: threads.model (SPEC-v2 step 3); 4: threads.parent_id and task; 5: threads.handoff (SPEC-phase2 step 25); 6: threads.pinned (step 22); 7: threads.effort (step 18)

export function openDb(path = dbPath): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  // busy_timeout: a write that meets a second habi's lock waits up to 2 s, not fails at once (feedback.md E1).
  db.run(
    "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;",
  );
  const found = (
    db.query("PRAGMA user_version").get() as { user_version: number }
  ).user_version;
  if (found > version)
    throw new Error(
      `${path} is from a newer habi (schema ${found}, this habi knows ${version}).`,
    );
  db.run(`
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, collapsed INTEGER NOT NULL, position INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id),
      group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
      title TEXT NOT NULL, agent_id TEXT NOT NULL, status TEXT NOT NULL,
      permission TEXT NOT NULL, plan INTEGER NOT NULL, session_id TEXT, updated_at INTEGER NOT NULL, model TEXT,
      parent_id TEXT, task TEXT, handoff TEXT, pinned TEXT, effort TEXT); -- NOTE: no foreign key: a child can end and be written before its running parent is
    CREATE TABLE IF NOT EXISTS messages (
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (thread_id, seq));
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS queue (
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY (thread_id, seq));
  `);
  // CREATE TABLE IF NOT EXISTS keeps an older threads table as it is: add the columns of schemas 3 to 7.
  const columns = (
    db.query("PRAGMA table_info(threads)").all() as { name: string }[]
  ).map((c) => c.name);
  for (const column of [
    "model",
    "parent_id",
    "task",
    "handoff",
    "pinned",
    "effort",
  ])
    if (!columns.includes(column))
      db.run(`ALTER TABLE threads ADD COLUMN ${column} TEXT`);
  db.run(`PRAGMA user_version = ${version}`);
  return db;
}

// Image bytes (an image message's, a tool result's or a prompt's) cannot go into JSON as they are, so they are saved as base64.
const toJson = (m: Message) =>
  JSON.stringify(m, (_, v) =>
    v instanceof Uint8Array ? { base64: Buffer.from(v).toString("base64") } : v,
  );
const fromJson = (json: string): Message =>
  JSON.parse(json, (_, v) =>
    v &&
    typeof v === "object" &&
    typeof v.base64 === "string" &&
    Object.keys(v).length === 1
      ? Uint8Array.from(Buffer.from(v.base64, "base64"))
      : v,
  );

/**
 * Loads the saved state. The folder habi starts in becomes a project (and is saved) if it is not one.
 * A thread that was running or waiting loads as ended (cancelled), so no turn seems to run without an agent.
 */
export function loadState(
  db: Database,
  settings: Settings,
  cwd: string,
): AppState {
  const projects = db
    .query("SELECT id, name, path FROM projects ORDER BY rowid")
    .all() as Project[];
  if (!projects.some((p) => p.path === cwd)) {
    const project = { id: crypto.randomUUID(), name: basename(cwd), path: cwd };
    db.query("INSERT INTO projects (id, name, path) VALUES (?, ?, ?)").run(
      project.id,
      project.name,
      project.path,
    );
    projects.push(project);
  }
  const groups = (
    db
      .query("SELECT id, name, collapsed FROM groups ORDER BY position")
      .all() as { id: string; name: string; collapsed: number }[]
  ).map((g): Group => ({ ...g, collapsed: g.collapsed === 1 }));
  const message = db.query(
    "SELECT json FROM messages WHERE thread_id = ? ORDER BY seq",
  );
  const rows = db.query("SELECT * FROM threads ORDER BY rowid").all() as Record<
    string,
    string | number | null
  >[];
  const threads = rows.map((r): Thread => ({
    id: r.id as string,
    title: r.title as string,
    agentId: r.agent_id as Thread["agentId"],
    projectId: r.project_id as string,
    groupId: r.group_id as string | null,
    status: r.status as Thread["status"],
    messages: (message.all(r.id as string) as { json: string }[]).map((m) =>
      fromJson(m.json),
    ),
    approval: null,
    unread: false,
    turnStartedAt: null,
    permission: r.permission as Thread["permission"],
    plan: r.plan === 1,
    sessionId: (r.session_id as string | null) ?? undefined,
    model: (r.model as string | null) ?? undefined,
    parentId: (r.parent_id as string | null) ?? undefined,
    task: r.task ? JSON.parse(r.task as string) : undefined,
    ...(r.pinned === "1" ? { pinned: true } : {}),
    ...(r.effort ? { effort: r.effort as string } : {}),
    ...(r.handoff
      ? (JSON.parse(r.handoff as string) as Pick<
          Thread,
          "agentSessions" | "handoffFrom"
        >)
      : {}),
  }));
  const queues: AppState["queues"] = {};
  for (const q of db
    .query("SELECT thread_id, text FROM queue ORDER BY thread_id, seq")
    .all() as { thread_id: string; text: string }[])
    (queues[q.thread_id] ??= []).push(q.text);
  // A child's task that ran at quit failed; its parent learns it from a queued prompt (SPEC-v2 step 4).
  const ids = new Set(threads.map((t) => t.id));
  for (const t of threads) {
    if (t.parentId && !ids.has(t.parentId)) t.parentId = undefined; // its parent is gone: a thread of its own
    if (!t.parentId || t.task?.status !== "running") continue;
    t.task = { ...t.task, status: "failed", result: "stopped by quit" };
    (queues[t.parentId] ??= []).push(taskReport(t));
  }
  const meta = Object.fromEntries(
    (
      db.query("SELECT key, value FROM meta").all() as {
        key: string;
        value: string;
      }[]
    ).map((m) => [m.key, m.value]),
  );
  const active =
    threads.find((t) => t.id === meta.active_thread_id) ?? threads[0];
  let state: AppState = {
    projects,
    threads,
    activeThreadId: active?.id ?? null,
    route: { name: "main" },
    focus: "prompt",
    settings,
    groups,
    ungroupedCollapsed: meta.ungrouped_collapsed === "1",
    sidebarCursor: active
      ? { kind: "thread", threadId: active.id }
      : { kind: "group", groupId: null },
    sidebarFilter: null,
    sidebarMenu: null,
    queuePick: null,
    queues, // never sent by itself: a loaded thread is idle, so Send now sends a queued prompt
    capabilities: null,
  };
  for (const t of threads.filter(
    (t) => t.status === "running" || t.status === "waiting",
  )) {
    state = reducer(state, {
      type: "agent-events",
      threadId: t.id,
      events: [{ type: "done", reason: "cancelled" }],
      at: Date.now(),
    });
  }
  return {
    ...state,
    threads: state.threads.map((t) => ({ ...t, unread: false })),
  };
}

/**
 * Writes what changed from prev to next, in one transaction. A running thread is written when its turn
 * ends, so a streamed reply is not written for each piece of text; all: true writes every thread (quit).
 */
export function saveState(
  db: Database,
  prev: AppState | null,
  next: AppState,
  all = false,
): void {
  db.transaction(() => {
    if (prev?.projects !== next.projects) {
      const upsert = db.query(
        "INSERT INTO projects (id, name, path) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, path = excluded.path",
      );
      for (const p of next.projects) upsert.run(p.id, p.name, p.path);
    }
    if (prev?.groups !== next.groups) {
      const upsert = db.query(
        "INSERT INTO groups (id, name, collapsed, position) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, collapsed = excluded.collapsed, position = excluded.position",
      );
      next.groups.forEach((g, i) =>
        upsert.run(g.id, g.name, g.collapsed ? 1 : 0, i),
      );
      const kept = new Set(next.groups.map((g) => g.id));
      for (const g of prev?.groups ?? [])
        if (!kept.has(g.id))
          db.query("DELETE FROM groups WHERE id = ?").run(g.id);
    }
    if (prev?.threads !== next.threads) {
      const before = new Map(prev?.threads.map((t) => [t.id, t]));
      for (const t of next.threads) {
        if (before.get(t.id) === t && !all) continue;
        if ((t.status === "running" || t.status === "waiting") && !all)
          continue;
        writeThread(db, t);
      }
      const kept = new Set(next.threads.map((t) => t.id));
      for (const id of before.keys())
        if (!kept.has(id)) db.query("DELETE FROM threads WHERE id = ?").run(id);
    }
    if (prev?.queues !== next.queues) {
      // Rewrites the queue of each thread whose list changed. WHERE EXISTS: a thread not written yet gets no rows (foreign key).
      const insert = db.query(
        "INSERT INTO queue (thread_id, seq, text) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM threads WHERE id = ?1)",
      );
      for (const id of new Set([
        ...Object.keys(prev?.queues ?? {}),
        ...Object.keys(next.queues),
      ])) {
        if (prev?.queues[id] === next.queues[id]) continue;
        db.query("DELETE FROM queue WHERE thread_id = ?").run(id);
        next.queues[id]?.forEach((text, i) => insert.run(id, i, text));
      }
    }
    if (
      prev?.activeThreadId !== next.activeThreadId ||
      prev?.ungroupedCollapsed !== next.ungroupedCollapsed
    ) {
      const set = db.query(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      );
      set.run("active_thread_id", next.activeThreadId);
      set.run("ungrouped_collapsed", next.ungroupedCollapsed ? "1" : "0");
    }
  })();
}

function writeThread(db: Database, t: Thread): void {
  db.query(
    `INSERT INTO threads (id, project_id, group_id, title, agent_id, status, permission, plan, session_id, updated_at, model, parent_id, task, handoff, pinned, effort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, group_id = excluded.group_id, title = excluded.title, agent_id = excluded.agent_id,
       status = excluded.status, permission = excluded.permission, plan = excluded.plan, session_id = excluded.session_id, updated_at = excluded.updated_at, model = excluded.model,
       parent_id = excluded.parent_id, task = excluded.task, handoff = excluded.handoff, pinned = excluded.pinned, effort = excluded.effort`,
  ).run(
    t.id,
    t.projectId,
    t.groupId,
    t.title,
    t.agentId,
    t.status,
    t.permission,
    t.plan ? 1 : 0,
    t.sessionId ?? null,
    Date.now(),
    t.model ?? null,
    t.parentId ?? null,
    t.task ? JSON.stringify(t.task) : null,
    t.agentSessions || t.handoffFrom !== undefined
      ? JSON.stringify({
          agentSessions: t.agentSessions,
          handoffFrom: t.handoffFrom,
        })
      : null,
    t.pinned ? "1" : null,
    t.effort ?? null,
  );
  // shortcut: rewrites all messages of the thread, change to append-only if long threads get slow.
  db.query("DELETE FROM messages WHERE thread_id = ?").run(t.id);
  const insert = db.query(
    "INSERT INTO messages (thread_id, seq, json) VALUES (?, ?, ?)",
  );
  t.messages.forEach((m, i) => insert.run(t.id, i, toJson(m)));
}
