// Saves projects, groups, threads and messages in ~/.habi/habi.db, and loads them on start (SPEC-v1 sections 4–6).
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Attachment, Model } from "../agents/types";
import { habiHome, type Settings } from "./settings";
import { reducer } from "../state/reducer";
import { SIDEBAR_PAGE } from "../state/sidebar";
import { summaryOf } from "../state/summary";
import { interruptTask, taskActive, taskReport } from "../state/tasks";
import { attachmentOf, savedPath } from "../workspace/context";
import { fileImages, sweepImages } from "../workspace/images";
import {
  operationEnded,
  queuedImages,
  queuedText,
  type AppState,
  type Group,
  type Message,
  type Project,
  type Repository,
  type Thread,
  type ThreadSummary,
  type Workspace,
  type WorkspaceOperation,
} from "../state/types";

export const dbPath = join(habiHome, "habi.db");
const version = 11; // 2: the queue table (feedback.md E2); 3: threads.model (SPEC-v2 step 3); 4: threads.parent_id and task; 5: threads.handoff (SPEC-phase2 step 25); 6: threads.pinned (step 22); 7: threads.effort (step 18); 8: separate workspace/task development schemas; 9: combined workspace and task request schema; 10: queue.images; 11: threads.summary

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
  if (found > 0 && found < version) backup(db, path, found);
  db.transaction(() => migrate(db))(); // all of it or nothing: a failed one runs again at the next start
  return db;
}

/**
 * For a service that leaves: removes the images nothing names any more, and makes the file as small as what it holds
 * once most of it is free (the images moved to files). It reads every message, so no window may wait for it.
 */
export function tidyDb(path = dbPath, imageDir?: string) {
  const db = new Database(path);
  const count = (pragma: string) =>
    Object.values(db.query(`PRAGMA ${pragma}`).get() as object)[0] as number;
  try {
    if (imageDir) {
      const named = new Set<string>();
      for (const sql of [
        "SELECT json AS text FROM messages",
        "SELECT images AS text FROM queue WHERE images IS NOT NULL",
      ])
        for (const { text } of db.query(sql).iterate() as Iterable<{
          text: string;
        }>)
          for (const [hash] of text.matchAll(/[0-9a-f]{32}/g)) named.add(hash);
      sweepImages(imageDir, named);
    }
    if (count("freelist_count") * 2 > count("page_count")) db.run("VACUUM");
  } finally {
    db.close();
  }
}

/** A whole copy of the database before its schema changes, with what is still in the WAL. */
function backup(db: Database, path: string, schema: number) {
  if (path === ":memory:" || path === "") return;
  const copy = `${path}.schema${schema}-${new Date().toISOString().replace(/[:.]/g, "-")}.bak`;
  db.query("VACUUM INTO ?").run(copy);
  chmodSync(copy, 0o600);
}

function migrate(db: Database) {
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
    CREATE TABLE IF NOT EXISTS task_requests ( -- no foreign key: a deleted child must not free its request to start again
      parent_id TEXT NOT NULL, request_id TEXT NOT NULL, intent TEXT NOT NULL,
      task_id TEXT NOT NULL, run INTEGER NOT NULL, PRIMARY KEY (parent_id, request_id));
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
    "summary",
  ])
    if (!columns.includes(column))
      db.run(`ALTER TABLE threads ADD COLUMN ${column} TEXT`);
  migrateWorkspaces(db);
  db.run(`PRAGMA user_version = ${version}`);
}

/**
 * Schema 8: workspace records. It only adds and it can run again, so it fits under any version number.
 * Threads get their workspace later (attachThreads): that reads the disk, and a folder can be gone.
 */
function migrateWorkspaces(db: Database) {
  db.run(`
    CREATE TABLE IF NOT EXISTS repositories (id TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workspace_operations (
      id TEXT PRIMARY KEY, live INTEGER NOT NULL, repository_id TEXT, path TEXT, branch TEXT, json TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS live_operation_path ON workspace_operations (path) WHERE live = 1;
    CREATE UNIQUE INDEX IF NOT EXISTS live_operation_branch ON workspace_operations (repository_id, branch) WHERE live = 1;
  `);
  const add = (table: string, columns: string[]) => {
    const has = (
      db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]
    ).map((c) => c.name);
    for (const column of columns)
      if (!has.includes(column))
        db.run(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  };
  add("threads", ["workspace_id", "subdir", "context"]);
  add("projects", ["workspace"]);
  add("queue", ["images"]);
}

/**
 * Gives threads from before schema 8 the workspace of the folder they already work in. Nothing moves and git changes
 * nothing; a folder that is gone stays named, as unavailable. All or nothing, and a thread that has one is left alone.
 */
export function attachThreads(db: Database, state: AppState): AppState {
  const attachments = new Map<string, ReturnType<typeof attachmentOf>>(); // git is asked once per folder
  let next = state;
  for (const thread of state.threads) {
    const path = !thread.workspaceId && savedPath(state.projects, thread);
    if (!path) continue;
    const found = attachments.get(path) ?? attachmentOf(next, path);
    attachments.set(path, found);
    next = reducer(next, {
      type: "workspace-put",
      workspaces: [found.workspace],
      ...(found.repository ? { repositories: [found.repository] } : {}),
      attach: [
        {
          threadId: thread.id,
          workspaceId: found.workspace.id,
          subdir: found.subdir,
        },
      ],
    });
  }
  if (next !== state) saveState(db, state, next);
  return next;
}

/** An operation the running state no longer lists. */
export function savedOperation(
  db: Database,
  id: string,
): WorkspaceOperation | undefined {
  const row = db
    .query("SELECT json FROM workspace_operations WHERE id = ?")
    .get(id) as { json: string } | null;
  return row ? JSON.parse(row.json) : undefined;
}

// Image bytes (an image message's, a tool result's or a prompt's) cannot go into JSON as they are, so they are saved as base64.
const toJson = (m: Message | Attachment[]) =>
  JSON.stringify(m, (_, v) =>
    v instanceof Uint8Array ? { base64: Buffer.from(v).toString("base64") } : v,
  );
const fromJson = <T = Message>(json: string): T =>
  JSON.parse(json, (_, v) =>
    v &&
    typeof v === "object" &&
    typeof v.base64 === "string" &&
    Object.keys(v).length === 1
      ? Uint8Array.from(Buffer.from(v.base64, "base64"))
      : v,
  );

type Row = { seq: number; json: string };
const messageRows = (db: Database, threadId: string) =>
  db
    .query("SELECT seq, json FROM messages WHERE thread_id = ? ORDER BY seq")
    .all(threadId) as Row[];

// The messages each open database holds of a thread, as last read or written. writeThread compares them by identity
// (the reducer never changes a message in place), so it writes only the rows from the first one that changed.
const written = new WeakMap<Database, Map<string, Message[]>>();
const writtenIn = (db: Database) => {
  const known = written.get(db) ?? new Map<string, Message[]>();
  written.set(db, known);
  return known;
};
/** After a write that may have been rolled back: the next write of each thread writes all its messages. */
export const forgetWritten = (db: Database) => void written.delete(db);

/** A thread's messages. imageDir: bytes that are still in a row become a file, and the row is written with the thread. */
export function loadMessages(
  db: Database,
  threadId: string,
  imageDir?: string | null,
): Message[] {
  let asSaved = true;
  const messages = messageRows(db, threadId).map((row) => {
    const saved = fromJson<Message>(row.json);
    const message = imageDir ? fileImages(saved, imageDir) : saved;
    asSaved &&= message === saved;
    return message;
  });
  // A row that still holds bytes must be written again, so such a thread is written whole.
  if (asSaved) writtenIn(db).set(threadId, messages);
  else writtenIn(db).delete(threadId);
  return messages;
}

/** The state with a thread's messages in it. Both keep one object where they had one: saveState compares by that. */
export function withMessages(
  state: AppState,
  threadId: string,
  messages: Message[],
  known = new Map<Thread, Thread>(),
): AppState {
  const loaded = (t: Thread) => {
    const full = known.get(t) ?? { ...t, messages, summary: undefined };
    known.set(t, full);
    return full;
  };
  return {
    ...state,
    threads: state.threads.map((t) =>
      t.id === threadId && t.summary ? loaded(t) : t,
    ),
  };
}

/** Reads a thread's messages for its summary and saves that; image bytes in the rows move to files. */
function summarize(db: Database, threadId: string, imageDir?: string) {
  const moved: [string, number, number, string][] = []; // thread, seq, the bytes of the row as read, the new row
  const messages = messageRows(db, threadId).map((row) => {
    const saved = fromJson(row.json);
    const next = imageDir ? fileImages(saved, imageDir) : saved;
    if (next !== saved)
      moved.push([
        threadId,
        row.seq,
        Buffer.byteLength(row.json),
        toJson(next),
      ]);
    return next;
  });
  const summary = summaryOf(messages);
  if (!summary) return undefined;
  db.transaction(() => {
    // Only a row that is still as it was read: another habi that started too may have written the thread since.
    const move = db.query(
      "UPDATE messages SET json = ?4 WHERE thread_id = ?1 AND seq = ?2 AND length(CAST(json AS BLOB)) = ?3",
    );
    for (const row of moved) move.run(...row);
    db.query("UPDATE threads SET summary = ? WHERE id = ?").run(
      JSON.stringify(summary),
      threadId,
    );
  })();
  return summary;
}

/**
 * Loads the saved state, without the messages: a thread with some has a summary, and loadMessages gives them.
 * The folder habi starts in becomes a project (and is saved) if it is not one.
 * A thread that was running or waiting loads as ended (cancelled), so no turn seems to run without an agent.
 * imageDir: image bytes an older habi saved in the rows move to files there (workspace/images.ts), once.
 */
export function loadState(
  db: Database,
  settings: Settings,
  cwd: string,
  imageDir?: string,
): AppState {
  const projects = (
    db
      .query("SELECT id, name, path, workspace FROM projects ORDER BY rowid")
      .all() as {
      id: string;
      name: string;
      path: string;
      workspace: string | null;
    }[]
  ).map(({ workspace, ...p }): Project => ({
    ...p,
    ...(workspace ? JSON.parse(workspace) : {}),
  }));
  const records = <T>(sql: string) =>
    (db.query(sql).all() as { json: string }[]).map(
      (r) => JSON.parse(r.json) as T,
    );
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
  const rows = db.query("SELECT * FROM threads ORDER BY rowid").all() as Record<
    string,
    string | number | null
  >[];
  const filed = <T>(value: T) =>
    imageDir ? fileImages(value, imageDir) : value;
  // A row from before schema 11 has no summary: its messages are read once, and their images move to files.
  const summarized = (r: (typeof rows)[number]): ThreadSummary | undefined =>
    r.summary
      ? JSON.parse(r.summary as string)
      : summarize(db, r.id as string, imageDir);
  const threads = rows.map((r): Thread => ({
    id: r.id as string,
    title: r.title as string,
    agentId: r.agent_id as Thread["agentId"],
    projectId: r.project_id as string,
    groupId: r.group_id as string | null,
    status: r.status as Thread["status"],
    messages: [],
    summary: summarized(r),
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
    ...(r.workspace_id
      ? {
          workspaceId: r.workspace_id as string,
          subdir: (r.subdir as string | null) ?? "",
        }
      : {}),
    ...(r.context
      ? (JSON.parse(r.context as string) as Pick<Thread, "compareRef" | "pull">)
      : {}),
    ...(r.handoff
      ? (JSON.parse(r.handoff as string) as Pick<
          Thread,
          "agentSessions" | "handoffFrom"
        >)
      : {}),
  }));
  const queues: AppState["queues"] = {};
  for (const q of db
    .query("SELECT thread_id, text, images FROM queue ORDER BY thread_id, seq")
    .all() as { thread_id: string; text: string; images: string | null }[])
    (queues[q.thread_id] ??= []).push(
      q.images
        ? { text: q.text, images: filed(fromJson<Attachment[]>(q.images)) } // its row is written again when the queue changes
        : q.text,
    );
  // A child's task that ran or waited when habi stopped is interrupted; its parent learns it from a queued prompt
  // (SPEC-v2 step 4). Both are written now, so a crash before the next save does not report it twice.
  const ids = new Set(threads.map((t) => t.id));
  db.transaction(() => {
    for (const t of threads) {
      if (t.parentId && !ids.has(t.parentId)) t.parentId = undefined; // its parent is gone: a thread of its own
      if (!t.task || !taskActive(t)) continue;
      t.task = interruptTask(t.task);
      writeTask(db, t);
      if (!t.parentId) continue;
      const queue = (queues[t.parentId] ??= []);
      queue.push(taskReport(t));
      db.query("INSERT INTO queue (thread_id, seq, text) VALUES (?, ?, ?)").run(
        t.parentId,
        queue.length - 1,
        taskReport(t),
      );
    }
    db.run(
      "DELETE FROM task_requests WHERE parent_id NOT IN (SELECT id FROM threads)",
    );
  })();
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
    repositories: records<Repository>(
      "SELECT json FROM repositories ORDER BY rowid",
    ),
    workspaces: records<Workspace>(
      "SELECT json FROM workspaces ORDER BY rowid",
    ),
    operations: records<WorkspaceOperation>(
      "SELECT json FROM (SELECT rowid AS n, json FROM workspace_operations WHERE live = 1 UNION SELECT * FROM (SELECT rowid AS n, json FROM workspace_operations WHERE live = 0 ORDER BY rowid DESC LIMIT 50)) ORDER BY n",
    ),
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
    sidebarTab: "all",
    sidebarShown: SIDEBAR_PAGE,
    sidebarFilter: null,
    sidebarMenu: null,
    queuePick: null,
    queues, // never sent by itself: a loaded thread is idle, so Send now sends a queued prompt
    capabilities: null,
  };
  for (const t of threads.filter(
    (t) => t.status === "running" || t.status === "waiting",
  )) {
    state = withMessages(state, t.id, loadMessages(db, t.id, imageDir)); // the end of its turn changes them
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
  const save = db.transaction(() => {
    if (prev?.projects !== next.projects) {
      const upsert = db.query(
        "INSERT INTO projects (id, name, path, workspace) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, path = excluded.path, workspace = excluded.workspace",
      );
      for (const { id, name, path, ...workspace } of next.projects)
        upsert.run(
          id,
          name,
          path,
          Object.keys(workspace).length ? JSON.stringify(workspace) : null,
        );
    }
    for (const table of ["repositories", "workspaces"] as const)
      for (const r of next[table])
        if (!prev?.[table].includes(r as never))
          db.query(
            `INSERT INTO ${table} (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json`,
          ).run(r.id, JSON.stringify(r));
    // Ended ones first: a new operation may take the path or branch one of them held.
    for (const o of next.operations.toSorted(
      (a, b) => Number(operationEnded(b)) - Number(operationEnded(a)),
    ))
      if (!prev?.operations.includes(o))
        db.query(
          "INSERT INTO workspace_operations (id, live, repository_id, path, branch, json) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET live = excluded.live, json = excluded.json",
        ).run(
          o.id,
          operationEnded(o) ? 0 : 1,
          o.repositoryId ?? null,
          o.path ?? null,
          o.branch ?? null,
          JSON.stringify(o),
        );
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
        if ((t.status === "running" || t.status === "waiting") && !all) {
          // A task's runs must survive a crash: the queued ones, and the prompt of the one that just started.
          const was = before.get(t.id);
          if (t.task && (was?.status === "idle" || was?.status === "error"))
            writeThread(db, t);
          else if (was?.task !== t.task) writeTask(db, t);
          continue;
        }
        writeThread(db, t);
      }
      const kept = new Set(next.threads.map((t) => t.id));
      for (const id of before.keys())
        if (!kept.has(id)) {
          db.query("DELETE FROM threads WHERE id = ?").run(id);
          written.get(db)?.delete(id);
        }
    }
    if (prev?.queues !== next.queues) {
      // Rewrites the queue of each thread whose list changed. WHERE EXISTS: a thread not written yet gets no rows (foreign key).
      const insert = db.query(
        "INSERT INTO queue (thread_id, seq, text, images) SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM threads WHERE id = ?1)",
      );
      for (const id of new Set([
        ...Object.keys(prev?.queues ?? {}),
        ...Object.keys(next.queues),
      ])) {
        if (prev?.queues[id] === next.queues[id]) continue;
        db.query("DELETE FROM queue WHERE thread_id = ?").run(id);
        next.queues[id]?.forEach((q, i) => {
          const images = queuedImages(q);
          insert.run(id, i, queuedText(q), images ? toJson(images) : null);
        });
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
  });
  try {
    save();
  } catch (error) {
    forgetWritten(db); // what it wrote is gone again
    throw error;
  }
}

/** The last model list of each agent, by agent id. */
export function loadModels(db: Database): Record<string, Model[]> {
  const rows = db
    .query("SELECT key, value FROM meta WHERE key LIKE 'models:%'")
    .all() as { key: string; value: string }[];
  return Object.fromEntries(
    rows.map((r) => [r.key.slice("models:".length), JSON.parse(r.value)]),
  );
}

export const saveModels = (db: Database, agentId: string, models: Model[]) =>
  void db
    .query(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(`models:${agentId}`, JSON.stringify(models));

const writeTask = (db: Database, t: Thread) =>
  db
    .query("UPDATE threads SET task = ? WHERE id = ?")
    .run(t.task ? JSON.stringify(t.task) : null, t.id);

/** What an agent's changing call became. Kept as long as the parent thread, also when the child is deleted. */
export type TaskReceipt = {
  parentId: string;
  requestId: string;
  intent: string; // a hash of the tool and its input: the same id with other input is a conflict
  taskId: string;
  run: number;
};
export const findReceipt = (
  db: Database,
  parentId: string,
  requestId: string,
) =>
  db
    .query(
      "SELECT parent_id AS parentId, request_id AS requestId, intent, task_id AS taskId, run FROM task_requests WHERE parent_id = ? AND request_id = ?",
    )
    .get(parentId, requestId) as TaskReceipt | null;
export const saveReceipt = (db: Database, r: TaskReceipt) =>
  db
    .query("INSERT INTO task_requests VALUES (?, ?, ?, ?, ?)")
    .run(r.parentId, r.requestId, r.intent, r.taskId, r.run);

function writeThread(db: Database, t: Thread): void {
  const summary = t.summary ?? summaryOf(t.messages);
  db.query(
    `INSERT INTO threads (id, project_id, group_id, title, agent_id, status, permission, plan, session_id, updated_at, model, parent_id, task, handoff, pinned, effort, workspace_id, subdir, context, summary) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, group_id = excluded.group_id, title = excluded.title, agent_id = excluded.agent_id,
       status = excluded.status, permission = excluded.permission, plan = excluded.plan, session_id = excluded.session_id, updated_at = excluded.updated_at, model = excluded.model,
       parent_id = excluded.parent_id, task = excluded.task, handoff = excluded.handoff, pinned = excluded.pinned, effort = excluded.effort,
       workspace_id = excluded.workspace_id, subdir = excluded.subdir, context = excluded.context, summary = excluded.summary`,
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
    t.workspaceId ?? null,
    t.subdir ?? null,
    t.compareRef || t.pull
      ? JSON.stringify({ compareRef: t.compareRef, pull: t.pull })
      : null,
    summary ? JSON.stringify(summary) : null,
  );
  if (t.summary) return; // its messages are only in the database: they must stay
  // Only the rows from the first changed message on, so a turn's end does not write a long thread again whole.
  const known = writtenIn(db);
  const base = known.get(t.id);
  const { rows } = db
    .query("SELECT count(*) AS rows FROM messages WHERE thread_id = ?")
    .get(t.id) as { rows: number };
  let from = 0;
  // Another count than what this habi wrote: something else changed the rows, so all are written.
  if (base?.length === rows)
    while (from < rows && base[from] === t.messages[from]) from++;
  if (from < rows)
    db.query("DELETE FROM messages WHERE thread_id = ? AND seq >= ?").run(
      t.id,
      from,
    );
  const insert = db.query(
    "INSERT INTO messages (thread_id, seq, json) VALUES (?, ?, ?)",
  );
  t.messages
    .slice(from)
    .forEach((m, i) => insert.run(t.id, from + i, toJson(m)));
  known.set(t.id, t.messages);
}
