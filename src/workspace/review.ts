// Accept and reject what agents changed, block by block (docs/specs/11-review-and-reply.md, PR 24). No React.
//
// Each checkout has an index of habi's own: what the user has accepted, plus what was there before the first turn.
// What differs from it is to be reviewed. The repository's index, refs and objects are never written.
import { parsePatch } from "diff";
import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { lockForStart } from "../core/service-paths";
import { cleanError, git, type GitOptions } from "./git";
import { changed, DIFF, untracked, type GitFileDiff } from "./gitdiff";

export type Block = {
  row: number; // of its first line in the diff as it is drawn, the hunk header is row 0
  oldStart: number;
  newStart: number;
  lines: string[]; // with their + and -
};
export type Pending = { files: GitFileDiff[]; note?: string };
export type Decision = "accept" | "reject";
/** What was done; line: how a rejected block is named to the agent. */
export type Done = { path: string; decision: Decision; line?: string };
export type Reviews = ReturnType<typeof createReviews>;

/** touched: files that differed when a turn ended. A file the user changed between two turns is not one of them. */
type State = {
  root: string;
  branch: string;
  running: boolean;
  touched: string[];
  skipped: string[]; // too large to keep a copy of
};
type Undo = {
  path: string;
  decision: Decision;
  line?: string;
  entry: string | null; // "mode,sha" in habi's index before an accept
  file: string | null; // the file before a reject, base64; null: there was none
  mode: number; // of that file
  after: string; // the file's hash after it
};

const MAX_FILE = 5 * 1024 * 1024;
const MAX_UNDO = 20;
const LOCK_MS = 10_000;

/** The runs of added and removed lines of one file's patch. */
export function blocksOf(patch: string): Block[] {
  const blocks: Block[] = [];
  let row = -1;
  for (const hunk of parsePatch(patch)[0]?.hunks ?? []) {
    row++;
    let [old, now] = [hunk.oldStart, hunk.newStart];
    let block: Block | null = null;
    for (const line of hunk.lines) {
      const sign = line[0];
      if (sign === "\\") {
        block?.lines.push(line);
        continue; // OpenTUI draws no row for it
      }
      row++;
      if (sign === " ") {
        block = null;
        (old++, now++);
        continue;
      }
      if (!block)
        blocks.push((block = { row, oldStart: old, newStart: now, lines: [] }));
      block.lines.push(line);
      if (sign === "-") old++;
      else now++;
    }
  }
  return blocks;
}

/** Block n of a whole-file patch as a patch of its own, for a text that has none (accept) or all (reject) of the others. */
function onlyBlock(patch: string, path: string, n: number, others: boolean) {
  const out: string[] = [];
  let at = -1;
  let inBlock = false;
  let kept = false;
  for (const line of parsePatch(patch)[0]!.hunks[0]!.lines) {
    const sign = line[0]!;
    if (sign === "\\") {
      if (kept) out.push(line);
      continue;
    }
    const change = sign !== " ";
    if (change && !inBlock) at++;
    inBlock = change;
    kept = !change || at === n || sign === (others ? "+" : "-");
    if (kept) out.push(change && at !== n ? ` ${line.slice(1)}` : line);
  }
  const count = (signs: string) =>
    out.filter((l) => signs.includes(l[0]!)).length;
  const range = (size: number) => `${size ? 1 : 0},${size}`;
  const name = (side: string) => JSON.stringify(`${side}/${path}`);
  return `--- ${name("a")}\n+++ ${name("b")}\n@@ -${range(count(" -"))} +${range(count(" +"))} @@\n${out.join("\n")}\n`;
}

/** The prompt's text with a rejected change named in it, and without it again. */
export const addLine = (text: string, line: string) =>
  `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`;
export const takeLine = (text: string, line: string) => {
  const lines = text.split("\n");
  const at = lines.lastIndexOf(line);
  return at < 0 ? text : lines.toSpliced(at, 1).join("\n");
};

const hash = (bytes: Uint8Array | null) =>
  bytes ? createHash("sha256").update(bytes).digest("hex") : "";
const missing = (e: NodeJS.ErrnoException) => {
  if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
  throw e;
};

export function createReviews(dir: string) {
  // One at a time in a checkout, also between habi's service and its windows, which share the folder.
  const last = new Map<string, Promise<unknown>>();
  const next = <T>(id: string, work: () => Promise<T>): Promise<T> => {
    const done = (last.get(id) ?? Promise.resolve()).then(async () => {
      const { home } = at(id);
      await mkdir(home, { recursive: true, mode: 0o700 }); // it has copies of files
      const lock = await lockForStart(join(home, "lock"), LOCK_MS);
      if (!lock) throw new Error("Another habi is busy with this review.");
      try {
        return await work();
      } finally {
        lock.release();
      }
    });
    last.set(
      id,
      done.catch(() => {}),
    );
    return done;
  };
  const turns = new Map<string, Set<string>>(); // checkout → threads with a turn in it

  const at = (id: string) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id))
      throw new Error("The checkout's id cannot be a file name.");
    const home = join(dir, id);
    return {
      home,
      index: join(home, "index"),
      objects: join(home, "objects"),
      state: join(home, "state.json"),
      undo: join(home, "undo.json"),
      env: {
        GIT_INDEX_FILE: join(home, "index"),
        GIT_OBJECT_DIRECTORY: join(home, "objects"),
      },
    };
  };
  const ask = async (root: string, args: string[], options?: GitOptions) => {
    const run = await git(root, args, options);
    if (run.code !== 0)
      throw new Error(cleanError(run.err) || `git ${args[0]} failed`);
    return run.out;
  };
  const readJson = async <T>(path: string): Promise<T | null> => {
    const text = await readFile(path, "utf8").catch(missing);
    try {
      return text === null ? null : (JSON.parse(text) as T);
    } catch {
      return null;
    }
  };
  const writeJson = async (path: string, value: unknown) => {
    const draft = `${path}.${process.pid}.tmp`;
    await writeFile(draft, JSON.stringify(value), { mode: 0o600 });
    await rename(draft, path);
  };
  const branchOf = async (root: string) => {
    const name = await git(root, ["symbolic-ref", "-q", "HEAD"]);
    return name.code === 0
      ? name.out.trim()
      : (await git(root, ["rev-parse", "-q", "--verify", "HEAD"])).out.trim();
  };
  const split = (out: string) => out.split("\0").filter(Boolean);
  /** The paths that differ from habi's index, new files too. */
  const differing = async (root: string, env: Record<string, string>) => {
    const [edited, added] = await Promise.all([
      ask(
        root,
        [
          ...["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff"],
          ...["--no-textconv", "--ignore-submodules=all", "--"],
        ],
        { env },
      ),
      ask(root, ["ls-files", "--others", "--exclude-standard", "-z"], { env }),
    ]);
    // A name that ends in "/" is another repository.
    return [
      ...new Set([
        ...split(edited),
        ...split(added).filter((p) => !p.endsWith("/")),
      ]),
    ];
  };
  /** Takes files into habi's index as they are now. */
  const take = async (
    root: string,
    env: Record<string, string>,
    paths: string[],
  ) => {
    if (paths.length)
      await ask(
        root,
        ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
        { env, stdin: paths.join("\0") },
      );
  };

  const snapshot = async (id: string, root: string) => {
    const p = at(id);
    const branch = await branchOf(root);
    const before = await readJson<State>(p.state);
    let keep: string[] = [];
    if (before?.root === root && (before.running || before.branch === branch)) {
      const now = await differing(root, p.env).catch((): string[] => []);
      const touched = new Set(before.touched);
      // A turn that never ended (habi was killed): all that differs can be its work.
      keep = now.filter((f) => before.running || touched.has(f));
    }
    if (!keep.length) {
      // Nothing waits for a review: start again from the repository's index, which knows the files' times already.
      await rm(p.state, { force: true });
      await rm(p.index, { force: true });
      await rm(p.objects, { recursive: true, force: true });
      await mkdir(join(p.objects, "info"), { recursive: true, mode: 0o700 });
      const [index, objects] = (
        await ask(root, [
          ...["rev-parse", "--path-format=absolute"],
          ...["--git-path", "index", "--git-path", "objects"],
        ])
      )
        .trimEnd()
        .split("\n");
      await writeFile(join(p.objects, "info", "alternates"), `${objects}\n`);
      await copyFile(index!, p.index).catch(missing); // a new repository has none
      // An accept is taken back in the old index, which is gone. A reject only needs the file.
      const steps = await readJson<Undo[]>(p.undo);
      if (steps)
        await writeJson(
          p.undo,
          steps.filter((s) => s.decision === "reject"),
        );
    }
    const kept = new Set(keep);
    const skipped: string[] = [];
    const now: string[] = [];
    for (const path of await differing(root, p.env)) {
      if (kept.has(path)) continue;
      const size = (await lstat(join(root, path)).catch(missing))?.size ?? 0;
      (size > MAX_FILE ? skipped : now).push(path);
    }
    await take(root, p.env, now);
    await writeJson(p.state, {
      ...{ root, branch, running: true, touched: keep, skipped },
    } satisfies State);
  };

  const finish = async (id: string) => {
    const p = at(id);
    const state = await readJson<State>(p.state);
    if (!state) return;
    await writeJson(p.state, {
      ...state,
      running: false,
      branch: await branchOf(state.root),
      touched: await differing(state.root, p.env),
    } satisfies State);
  };

  const pending = async (id: string, root: string): Promise<Pending> => {
    const p = at(id);
    const state = await readJson<State>(p.state);
    if (state?.root !== root)
      return { files: [], note: "The review starts with the next turn." };
    if (!state.running && state.branch !== (await branchOf(root)))
      return {
        files: [],
        note: "Another branch is checked out. The review starts again with the next turn.",
      };
    const [edited, added] = await Promise.all([
      changed(root, [], p.env),
      untracked(root, p.env),
    ]);
    const touched = new Set(state.touched);
    const skipped = new Set(state.skipped);
    return {
      files: [...edited, ...added].filter(
        (f) =>
          f.more ||
          (!skipped.has(f.path) && (state.running || touched.has(f.path))),
      ),
    };
  };

  /** One file's patch now, "" when it is new or does not differ. */
  const patchOf = (root: string, path: string, env: Record<string, string>) =>
    ask(root, [...DIFF, "--no-renames", "-U1000000", "--", path], { env });
  const entryOf = async (
    root: string,
    path: string,
    env: Record<string, string>,
  ) => {
    const [mode, sha] = (
      await ask(root, ["ls-files", "--stage", "-z", "--", path], { env })
    ).split(/[ \t]/);
    return mode && sha ? `${mode},${sha}` : null;
  };
  /** The file's bytes; null: there is none. Throws for what habi cannot put back. */
  const read = async (full: string) => {
    const info = await lstat(full).catch(missing);
    if (!info) return null;
    if (!info.isFile())
      throw new Error("It is a link or a folder. Use Git to undo it.");
    if (info.size > MAX_FILE)
      throw new Error("It is too large to reject here. Use Git to undo it.");
    return readFile(full);
  };

  /** Accepts or rejects a block of a file, or without n the whole file, if it still is as shown. */
  const decide = async (
    id: string,
    root: string,
    shown: GitFileDiff,
    decision: Decision,
    n?: number,
  ): Promise<Done> => {
    const p = at(id);
    const { path } = shown;
    const full = join(root, path);
    const stale = () =>
      new Error("The file has changed since it was read. Look at it again.");
    const entry = await entryOf(root, path, p.env);
    const patch = await patchOf(root, path, p.env);
    const now = entry
      ? blocksOf(patch)
      : blocksOf(
          (await untracked(root, p.env)).find((f) => f.path === path)?.diff ??
            "",
        );
    const blocks = blocksOf(shown.diff);
    // Not the rows: a very large diff is drawn with less around each change. A note: the text was not shown at all.
    const said = (list: Block[]) => list.map((b) => ({ ...b, row: 0 }));
    if (!shown.note && !Bun.deepEquals(said(now), said(blocks))) throw stale();
    // A new or deleted file is one block: the file as a whole.
    const whole =
      n === undefined ||
      !entry ||
      /^(new|deleted) file mode/m.test(patch.split("\n@@")[0]!);
    if (!whole && patch.includes("\uFFFD"))
      throw new Error("It is not UTF-8 text. Accept or reject the whole file.");
    const block = blocks[n ?? 0];
    const first = block?.lines[0]?.slice(1).trim();
    const more = whole ? 0 : block!.lines.length - 1;
    const line = whole
      ? `I rejected your changes to ${path}.`
      : `I rejected your change at ${path}:${block!.newStart}${first ? ` (\`${first.length > 60 ? `${first.slice(0, 59)}…` : first}\`${more ? ` and ${more} more line${more === 1 ? "" : "s"}` : ""})` : ""}.`;
    const file = decision === "reject" ? await read(full) : null;
    const before = (await readJson<Undo[]>(p.undo)) ?? [];
    const step: Undo = {
      ...{ path, decision, entry, after: "?" },
      file: file && Buffer.from(file).toString("base64"),
      mode: file ? (await lstat(full)).mode & 0o777 : 0,
      ...(decision === "reject" ? { line } : {}),
    };
    const save = () => writeJson(p.undo, [...before, step].slice(-MAX_UNDO));
    await save(); // before anything changes
    try {
      if (decision === "accept") {
        if (whole) await take(root, p.env, [path]);
        else
          await ask(root, ["apply", "--cached", "--whitespace=nowarn", "-"], {
            env: p.env,
            stdin: onlyBlock(patch, path, n!, false),
          });
        return { path, decision };
      }
      if (!whole)
        await ask(root, ["apply", "-R", "--whitespace=nowarn", "-"], {
          stdin: onlyBlock(patch, path, n!, true),
        });
      else if (entry)
        await ask(root, ["checkout-index", "-f", "--", path], { env: p.env });
      else await rm(full);
    } catch (error) {
      await writeJson(p.undo, before);
      throw error;
    }
    step.after = hash(await read(full));
    await save();
    return { path, decision, line };
  };

  /** Takes the last decision back. Null: there is none. */
  const undo = async (id: string, root: string): Promise<Done | null> => {
    const p = at(id);
    const steps = (await readJson<Undo[]>(p.undo)) ?? [];
    const step = steps.pop();
    if (!step) return null;
    const { path, decision, line } = step;
    const full = join(root, path);
    if (decision === "accept") {
      await ask(
        root,
        step.entry
          ? [
              ...["update-index", "--add", "--cacheinfo"],
              `${step.entry},${path}`,
            ]
          : ["update-index", "--force-remove", "--", path],
        { env: p.env },
      );
    } else {
      // "?": habi stopped in the middle, so the file is as it was, or as the reject left it.
      if (step.after !== "?" && hash(await read(full)) !== step.after)
        throw new Error(`${path} has changed since. It stays as it is.`);
      if (step.file === null) await rm(full, { force: true });
      else {
        await mkdir(join(full, ".."), { recursive: true });
        await writeFile(full, Buffer.from(step.file, "base64"), {
          mode: step.mode, // of a file that is not there now
        });
      }
    }
    await writeJson(p.undo, steps);
    // A turn that ended after the decision did not count the file.
    const state = await readJson<State>(p.state);
    if (state && !state.touched.includes(path))
      await writeJson(p.state, { ...state, touched: [...state.touched, path] });
    return { path, decision, line };
  };

  return {
    /** Before a turn's prompt goes out. What the user changed since the last turn is not to be reviewed. */
    begin: (id: string, root: string, threadId: string) =>
      next(id, async () => {
        const threads = turns.get(id) ?? new Set();
        if (threads.has(threadId)) return;
        turns.set(id, threads.add(threadId));
        if (threads.size === 1) await snapshot(id, root);
      }),
    end: (id: string, threadId: string) =>
      next(id, async () => {
        const threads = turns.get(id);
        if (!threads?.delete(threadId) || threads.size) return;
        await finish(id);
      }),
    pending: (id: string, root: string) => next(id, () => pending(id, root)),
    decide: (...args: Parameters<typeof decide>) =>
      next(args[0], () => decide(...args)),
    undo: (id: string, root: string) => next(id, () => undo(id, root)),
    /** Removes what is kept for checkouts that habi no longer knows. */
    prune: async (known: Set<string>) => {
      for (const id of (await readdir(dir).catch(missing)) ?? [])
        if (!known.has(id))
          await rm(join(dir, id), { recursive: true, force: true });
    },
  };
}
