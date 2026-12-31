// The service's workspace work against real git in temporary repositories. Agents are stand-ins.
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { emptyState } from "../../src/app";
import { loadState, openDb, saveState } from "../../src/core/db";
import {
  createServiceCore,
  type ServiceCore,
  type ServiceCoreOptions,
} from "../../src/core/service";
import {
  createServiceClient,
  type ServiceClient,
} from "../../src/core/service-client";
import { defaultSettings } from "../../src/core/settings";
import { gitWrite } from "../../src/workspace/git";
import type {
  BranchChoice,
  CheckoutInfo,
  Discovery,
  StartRequest,
  WorkspaceAnswer,
} from "../../src/workspace/requests";
import { createFakeAgent } from "../fixtures/fake-agent";
import { makeRepo, put, sh, tempDir } from "../fixtures/repo";

const services: ServiceCore[] = [];
const temps: string[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.stop()));
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true });
});
const temp = () => {
  const dir = tempDir();
  temps.push(dir);
  return dir;
};

type Write = typeof gitWrite;

/** A service with its own database file, worktree folder and repository. */
function setup(
  options: { write?: Write; timeoutMs?: number; repo?: boolean } = {},
) {
  const home = temp();
  const settings = {
    ...defaultSettings,
    worktreeRoot: join(home, "worktrees"),
  };
  const repo = join(home, "atlas");
  if (options.repo !== false) makeRepo(repo);
  const dbPath = join(home, "state.db");
  const opened: { id: string; cwd: string }[] = [];
  const boot = (extra: Partial<ServiceCoreOptions["workspaces"]> = {}) => {
    const db = openDb(dbPath);
    const fake = createFakeAgent({ id: "fake", label: "Fake", tickMs: 5 });
    const agent = {
      ...fake,
      open: async (r: { threadId: string; cwd: string }) =>
        void opened.push({ id: r.threadId, cwd: r.cwd }),
    };
    const saved = loadState(db, settings, home);
    const service = createServiceCore({
      agents: [agent],
      initialState: { ...saved, settings },
      db,
      workspaces: {
        write: options.write,
        timeoutMs: options.timeoutMs,
        ...extra,
      },
    });
    services.push(service);
    const client = createServiceClient({
      link: service.connectInMemory({ serialize: true }),
      initialState: emptyState(settings),
    });
    return { service, client, db };
  };
  return { home, repo, settings, dbPath, opened, boot, ...boot() };
}

const discover = async (
  client: ServiceClient,
  path: string,
): Promise<Discovery> => {
  const answer = await client.workspace({ type: "workspace-discover", path });
  if (!answer.discovery) throw new Error(answer.error);
  return answer.discovery;
};
const seenOf = (c: CheckoutInfo) => ({
  branch: c.branch,
  head: c.head,
  print: c.changes!.print,
});

let count = 0;
const request = (
  d: Discovery,
  choice: StartRequest["choice"],
  extra: Partial<StartRequest> = {},
): StartRequest => ({
  type: "workspace-start",
  requestId: `r${++count}`,
  threadId: `t${count}`,
  workspaceId: d.fresh.workspaceId,
  path: d.path,
  agentId: "fake",
  groupId: null,
  choice,
  subdir: d.subdir,
  ...(choice.mode !== "new" && d.checkouts[0]
    ? { seen: seenOf(d.checkouts[0]) }
    : {}),
  ...extra,
});
const create = (d: Discovery, name = "feature/x"): BranchChoice => ({
  kind: "create",
  name,
  base: d.base!.ref,
  commit: d.base!.commit,
});
const newOne = (d: Discovery, name?: string, extra?: Partial<StartRequest>) =>
  request(d, { mode: "new", branch: create(d, name) }, extra);

/** Waits for an accepted operation to end. */
async function ended(client: ServiceClient, answer: WorkspaceAnswer) {
  if (!answer.ok) throw new Error(`${answer.code}: ${answer.error}`);
  const { id } = answer.operation!;
  for (let i = 0; i < 1000; i++) {
    const o = client.getState().operations.find((x) => x.id === id);
    if (
      o &&
      ["ready", "failed", "cancelled", "needs-attention"].includes(o.stage)
    )
      return o;
    await Bun.sleep(5);
  }
  throw new Error("the operation did not end");
}
const start = async (client: ServiceClient, r: StartRequest) =>
  ended(client, await client.workspace(r));

describe("discovery", () => {
  test("an ordinary folder starts a thread in it, without git", async () => {
    const { client, home, opened } = setup({ repo: false });
    const folder = join(home, "notes");
    mkdirSync(folder);
    const d = await discover(client, folder);
    expect(d.git).toBe("not-repo");
    expect(d.checkouts).toEqual([]);
    const o = await start(client, request(d, { mode: "current" }));
    expect(o.stage).toBe("ready");
    const thread = client.getState().threads.find((t) => t.id === o.threadId)!;
    expect(client.getState().workspaces).toMatchObject([
      { id: thread.workspaceId!, root: folder, kind: "folder" },
    ]);
    await client.sendCommand({ type: "open-thread", threadId: thread.id });
    expect(opened).toEqual([{ id: thread.id, cwd: folder }]);
    const asNew = await client.workspace(
      request(d, {
        mode: "new",
        branch: {
          kind: "create",
          name: "x",
          base: "HEAD",
          commit: "0".repeat(40),
        },
      }),
    );
    expect(asNew.code).toBe("unsupported");
    expect(asNew.error).toContain("run git init");
  });

  test("a linked checkout, a link to it and a subfolder are one repository", async () => {
    const { client, home, repo } = setup();
    const linked = join(home, "linked");
    sh(repo, "worktree", "add", "-q", "-b", "side", linked);
    symlinkSync(linked, join(home, "alias"));
    const main = await discover(client, repo);
    const d = await discover(client, join(home, "alias", "packages", "api"));
    expect(d.repositoryId).toBe(main.repositoryId!);
    expect(d.root).toBe(linked);
    expect(d.subdir).toBe("packages/api");
    expect(d.checkouts.map((c) => [c.root, c.kind, c.branch])).toEqual([
      [linked, "linked", "refs/heads/side"],
      [repo, "primary", "refs/heads/main"],
    ]);
  });

  test("detached, no commit yet, bare and submodules say what is possible", async () => {
    const { client, home, repo } = setup();
    sh(repo, "checkout", "-q", "--detach");
    const detached = await discover(client, repo);
    expect(detached.checkouts[0]!.branch).toBeNull();
    expect(detached.base).toMatchObject({ ref: "HEAD" });

    const unborn = join(home, "unborn");
    mkdirSync(unborn);
    sh(unborn, "init", "-q", "-b", "main");
    const d = await discover(client, unborn);
    expect(d.base).toBeUndefined();
    expect(d.noNew).toContain("no commit yet");
    expect((await start(client, request(d, { mode: "current" }))).stage).toBe(
      "ready",
    );

    const bare = join(home, "bare.git");
    sh(home, "clone", "-q", "--bare", repo, bare);
    const b = await discover(client, bare);
    expect(b.git).toBe("bare");
    expect((await client.workspace(request(b, { mode: "current" }))).code).toBe(
      "unsupported",
    );
    // It has a repository: git init is no advice here.
    const branch = {
      ...{ kind: "create" as const, name: "x", base: "HEAD" },
      commit: "0".repeat(40),
    };
    expect(
      (await client.workspace(request(b, { mode: "new", branch }))).error,
    ).toBe(b.message);

    sh(
      repo,
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "-q",
      bare,
      "sub",
    );
    expect((await discover(client, repo)).noNew).toContain("has submodules");
    expect((await discover(client, join(repo, "sub"))).noNew).toContain(
      "is a submodule",
    );
  });
});

describe("start in a checkout that is there", () => {
  test("the current checkout stays on its branch, and two threads share one workspace", async () => {
    const { client, repo } = setup();
    const d = await discover(client, repo);
    const one = await start(client, request(d, { mode: "current" }));
    const two = await start(
      client,
      request(await discover(client, join(repo, "packages/api")), {
        mode: "current",
      }),
    );
    expect(one.workspaceId).toBe(two.workspaceId!);
    expect(client.getState().workspaces).toHaveLength(1);
    expect(sh(repo, "branch", "--show-current")).toBe("main");
    expect(sh(repo, "worktree", "list").split("\n")).toHaveLength(1);
    // Neither one is brought in front of the user by the service.
    expect(client.getState().activeThreadId).toBeNull();
  });

  test("changes and a detached HEAD must be agreed to, and again when they change", async () => {
    const { client, repo } = setup();
    put(repo, "a.txt", "changed\n");
    const d = await discover(client, repo);
    const r = request(d, { mode: "current" });
    const refused = await client.workspace(r);
    expect(refused).toMatchObject({ ok: false, code: "acknowledge" });
    expect(refused.error).toContain("1 unstaged");
    put(repo, "new.txt", "x\n");
    expect(
      (await client.workspace({ ...r, requestId: "again", dirtyOk: true }))
        .code,
    ).toBe("stale");
    const now = await discover(client, repo);
    expect(
      (
        await start(
          client,
          request(now, { mode: "current" }, { dirtyOk: true }),
        )
      ).stage,
    ).toBe("ready");
    expect(sh(repo, "status", "--short").split("\n")).toHaveLength(2);

    sh(repo, "checkout", "-q", "--detach");
    const off = await discover(client, repo);
    const loose = request(off, { mode: "current" }, { dirtyOk: true });
    expect((await client.workspace(loose)).code).toBe("acknowledge");
  });

  test("an existing worktree is used as it is; a missing subfolder, a merge and a stranger's folder are refused", async () => {
    const { client, home, repo, opened } = setup();
    const linked = join(home, "linked");
    sh(repo, "worktree", "add", "-q", "-b", "side", linked);
    rmSync(join(linked, "packages"), { recursive: true });
    const d = await discover(client, join(repo, "packages/api"));
    const other = d.checkouts.find((c) => c.root === linked)!;
    expect(other.entry).toContain("does not exist");
    const choice = { mode: "existing", root: linked } as const;
    const seen = seenOf(other);
    expect(
      (await client.workspace(request(d, choice, { seen, dirtyOk: true })))
        .code,
    ).toBe("subfolder");
    const o = await start(
      client,
      request(d, choice, { seen, dirtyOk: true, subdir: "" }),
    );
    await client.sendCommand({ type: "open-thread", threadId: o.threadId! });
    expect(opened.at(-1)!.cwd).toBe(linked);

    const stranger = makeRepo(join(home, "stranger"));
    expect(
      (
        await client.workspace(
          request(d, { mode: "existing", root: stranger }, { seen }),
        )
      ).code,
    ).toBe("stale");

    put(linked, "../atlas/.git/worktrees/linked/MERGE_HEAD", "x\n");
    const merge = await client.workspace(
      request(d, choice, { seen, dirtyOk: true, subdir: "" }),
    );
    expect(merge.error).toContain("A merge is not finished");
  });
});

describe("a new worktree", () => {
  test("a new branch from the base: separate files, no upstream, hooks not run, thread ready", async () => {
    const { client, repo, opened, settings } = setup();
    put(repo, ".git/hooks/post-checkout", "#!/bin/sh\ntouch ran-hook\n");
    Bun.spawnSync(["chmod", "+x", join(repo, ".git/hooks/post-checkout")]);
    put(repo, "wip.txt", "stays\n");
    const d = await discover(client, join(repo, "packages/api"));
    expect(d.fresh.branch).toBe(`habi-${d.fresh.workspaceId.slice(0, 6)}`);
    expect(d.fresh.folder).toBe(
      join(settings.worktreeRoot, d.repositoryId!, d.fresh.workspaceId),
    );
    const o = await start(client, newOne(d));
    expect(o).toMatchObject({ stage: "ready", path: d.fresh.folder });
    const root = d.fresh.folder;
    expect(sh(root, "branch", "--show-current")).toBe("feature/x");
    expect(existsSync(join(root, "wip.txt"))).toBe(false);
    expect(existsSync(join(root, "ran-hook"))).toBe(false);
    expect(sh(repo, "branch", "--show-current")).toBe("main");
    expect(sh(repo, "for-each-ref", "--format=%(upstream)", "refs/heads")).toBe(
      "",
    );
    const state = client.getState();
    expect(state.workspaces).toMatchObject([
      { root, owner: "habi", kind: "linked", state: "ready", baseRef: "HEAD" },
    ]);
    expect(state.projects.at(-1)!.launch).toEqual({
      mode: "new",
      base: "HEAD",
    });
    expect(opened).toEqual([]); // no agent before the user opens the thread
    await client.sendCommand({ type: "open-thread", threadId: o.threadId! });
    expect(opened).toEqual([
      { id: o.threadId!, cwd: join(root, "packages/api") },
    ]);
  });

  test("an existing branch keeps its tip; one in use names its checkout", async () => {
    const { client, repo } = setup();
    sh(repo, "branch", "side");
    const d = await discover(client, repo);
    const of = (ref: string) =>
      request(d, {
        mode: "new",
        branch: {
          kind: "local",
          ref,
          commit: d.refs.refs.find((r) => r.ref === ref)!.commit,
        },
      });
    const used = await client.workspace(of("refs/heads/main"));
    expect(used).toMatchObject({ ok: false, code: "branch-in-use" });
    expect(used.error).toContain(repo);
    const o = await start(client, of("refs/heads/side"));
    expect(o.stage).toBe("ready");
    expect(sh(o.path!, "branch", "--show-current")).toBe("side");
  });

  test("a remote branch gets the reviewed local name, and tracks only when asked", async () => {
    const { client, home, repo } = setup();
    const clone = join(home, "clone");
    sh(repo, "branch", "topic");
    sh(home, "clone", "-q", repo, clone);
    const d = await discover(client, clone);
    expect(d.base).toMatchObject({
      ref: "refs/remotes/origin/main",
      why: "remote's default branch",
    });
    const ref = "refs/remotes/origin/topic";
    const { commit } = d.refs.refs.find((r) => r.ref === ref)!;
    const pick = async (name: string, track: boolean) =>
      start(
        client,
        request(await discover(client, clone), {
          mode: "new",
          branch: { kind: "remote", ref, commit, name, track },
        }),
      );
    await pick("topic", true);
    await pick("alone", false);
    expect(
      sh(
        clone,
        "for-each-ref",
        "--format=%(refname:short) %(upstream:short)",
        "refs/heads",
      ).split("\n"),
    ).toEqual(["alone ", "main origin/main", "topic origin/topic"]);
  });

  test("a base that moved, a taken name and a bad name make nothing", async () => {
    const { client, repo, settings } = setup();
    const d = await discover(client, repo);
    put(repo, "a.txt", "two\n");
    sh(repo, "commit", "-qam", "second");
    expect((await client.workspace(newOne(d))).code).toBe("stale");
    const now = await discover(client, repo);
    expect((await client.workspace(newOne(now, "main"))).code).toBe(
      "collision",
    );
    expect((await client.workspace(newOne(now, "main/x"))).error).toContain(
      "cannot exist beside",
    );
    expect((await client.workspace(newOne(now, "--force"))).code).toBe(
      "invalid",
    );
    expect(existsSync(settings.worktreeRoot)).toBe(false);
    expect(client.getState().operations).toEqual([]);
  });

  test("the same request twice is one worktree; its id cannot carry another; one of two same names wins", async () => {
    const { client, service, repo, settings } = setup();
    const d = await discover(client, repo);
    const r = newOne(d);
    const second = createServiceClient({
      link: service.connectInMemory({ serialize: true }),
      initialState: emptyState(settings),
    });
    const [a, b] = await Promise.all([
      client.workspace(r),
      second.workspace(r),
    ]);
    expect(a.operation!.id).toBe(b.operation!.id);
    await ended(client, a);
    expect((await ended(second, b)).stage).toBe("ready");
    expect(
      (
        await client.workspace({
          ...r,
          choice: { mode: "new", branch: create(d, "other") },
        })
      ).code,
    ).toBe("conflict");

    const names = await Promise.all(
      [client, second].map(async (c) =>
        c.workspace(newOne(await discover(c, repo), "same")),
      ),
    );
    expect(names.filter((n) => n.ok)).toHaveLength(1);
    expect(names.find((n) => !n.ok)!.code).toBe("collision");
    await ended(
      client,
      names.find((n) => n.ok)!,
    );
    expect(sh(repo, "worktree", "list").split("\n")).toHaveLength(3);
    second.detach();
  });

  test("a managed folder inside the repository is refused", async () => {
    const { client, repo, settings } = setup();
    await client.sendCommand({
      type: "settings",
      settings: { ...settings, worktreeRoot: join(repo, "trees") },
    });
    const answer = await client.workspace(newOne(await discover(client, repo)));
    expect(answer.code).toBe("unsupported");
    expect(existsSync(join(repo, "trees"))).toBe(false);
  });
});

describe("failure, cancel and restart", () => {
  const failed = { code: 1, out: "", err: "fatal: disk full" };

  test("git fails: the branch it left is named and a retry goes on with it", async () => {
    let broken = true;
    const write: Write = async (cwd, args, o) => {
      if (!broken || args[0] !== "worktree") return gitWrite(cwd, args, o);
      sh(cwd, "branch", "feature/x", args.at(-1)!);
      return failed;
    };
    const { client, repo } = setup({ write });
    const o = await start(client, newOne(await discover(client, repo)));
    expect(o).toMatchObject({ stage: "failed", left: { branch: true } });
    expect(o.error).toContain("disk full");
    expect(o.error).toContain("the branch feature/x");
    expect(client.getState().threads).toEqual([]);
    broken = false;
    const again = await client.workspace({
      type: "workspace-retry",
      requestId: o.id,
    });
    expect((await ended(client, again)).stage).toBe("ready");
    expect(client.getState().threads.map((t) => t.id)).toEqual([o.threadId!]);
  });

  test("cancel before git runs makes nothing; cancel during it stops git; cancel after says it is done", async () => {
    let entered = () => {};
    const inGit = new Promise<void>((done) => (entered = done));
    const write: Write = (_cwd, _args, o) =>
      new Promise((done) => {
        entered();
        o!.signal!.addEventListener("abort", () =>
          done({ code: 1, out: "", err: "", stopped: "cancelled" }),
        );
      });
    const { client, repo, settings } = setup({ write });
    const d = await discover(client, repo);
    const first = await client.workspace(newOne(d));
    await inGit;
    // The second waits for the first: git has not run for it.
    const second = await client.workspace(
      newOne(await discover(client, repo), "later"),
    );
    for (const a of [second, first])
      await client.workspace({
        type: "workspace-cancel",
        requestId: a.operation!.id,
      });
    for (const a of [first, second])
      expect(await ended(client, a)).toMatchObject({
        stage: "cancelled",
        error: "Cancelled.",
      });
    expect(sh(repo, "branch", "--list")).toBe("* main");
    expect(client.getState().threads).toEqual([]);
    expect(existsSync(join(settings.worktreeRoot, "x"))).toBe(false);
  });

  test("cancel when git had already finished keeps the worktree and starts no thread", async () => {
    let cancel: () => Promise<unknown> = async () => {};
    const write: Write = async (cwd, args, o) => {
      const run = await gitWrite(cwd, args, { ...o, signal: undefined });
      await cancel();
      return run;
    };
    const { client, repo } = setup({ write });
    const r = newOne(await discover(client, repo));
    cancel = () =>
      client.workspace({ type: "workspace-cancel", requestId: r.requestId });
    const o = await start(client, r);
    expect(o.stage).toBe("cancelled");
    expect(o.error).toContain("remain");
    expect(existsSync(o.path!)).toBe(true);
    expect(client.getState().workspaces).toMatchObject([
      { root: o.path!, owner: "habi", state: "ready" },
    ]);
    expect(client.getState().threads).toEqual([]);
  });

  test("git that hangs is stopped after the limit", async () => {
    const write: Write = (cwd, _args, o) =>
      gitWrite(cwd, ["-c", "alias.wait=!sleep 30", "wait"], o);
    const { client, repo } = setup({ write, timeoutMs: 200 });
    const begun = Date.now();
    const o = await start(client, newOne(await discover(client, repo)));
    expect(o.stage).toBe("failed");
    expect(Date.now() - begun).toBeLessThan(5000);
  });

  test("nothing runs when the reservation cannot be saved", async () => {
    let runs = 0;
    const write: Write = async () => (runs++, failed);
    const { client, db, repo } = setup({ write });
    const d = await discover(client, repo);
    db.exec(
      "CREATE TRIGGER no BEFORE INSERT ON workspace_operations BEGIN SELECT RAISE(FAIL, 'disk full'); END",
    );
    const answer = await client.workspace(newOne(d));
    expect(answer).toMatchObject({ ok: false, code: "persistence" });
    expect(runs).toBe(0);
    expect(client.getState().operations).toEqual([]);
  });

  test("the last save fails: no thread, and the next start finds the finished worktree", async () => {
    const { client, db, repo, boot, service } = setup();
    db.exec(
      "CREATE TRIGGER no BEFORE INSERT ON workspaces BEGIN SELECT RAISE(FAIL, 'disk full'); END",
    );
    const r = newOne(await discover(client, repo));
    const o = await start(client, r);
    expect(o.stage).toBe("needs-attention");
    expect(client.getState().threads).toEqual([]);
    db.exec("DROP TRIGGER no");
    await service.stop();
    const next = boot();
    const found = await next.client.workspace(r); // the same request: the lost answer
    expect(found.operation).toMatchObject({ stage: "ready", id: r.requestId });
    expect(next.client.getState().threads.map((t) => t.id)).toEqual([
      r.threadId,
    ]);
    expect(sh(repo, "worktree", "list").split("\n")).toHaveLength(2);
  });

  test("a service that died before, or after, git ran settles it from the disk", async () => {
    const { client, db, repo, service, boot } = setup();
    // What a killed service leaves: the operation as it was saved at that moment.
    const ran = newOne(await discover(client, repo), "ran");
    await start(client, ran);
    const never = newOne(await discover(client, repo), "never");
    const o = client.getState().operations[0]!;
    const dead = [
      { ...o, stage: "running" as const },
      {
        ...o,
        id: never.requestId,
        threadId: never.threadId,
        workspaceId: never.workspaceId,
        intent: JSON.stringify({ ...never, type: undefined }),
        path: join(o.path!, "..", never.workspaceId),
        branch: "refs/heads/never",
        stage: "reserved" as const,
      },
    ];
    await service.stop();
    const fresh = openDb(join(repo, "../state.db"));
    const old = loadState(fresh, service.engine.getState().settings, repo);
    saveState(fresh, old, {
      ...old,
      threads: [],
      workspaces: [],
      operations: dead,
    });
    fresh.close();
    void db;
    const next = boot();
    const answers = await Promise.all(
      [ran, never].map((r) => next.client.workspace(r)),
    );
    expect(answers.map((a) => a.operation!.stage)).toEqual(["ready", "failed"]);
    expect(next.client.getState().threads.map((t) => t.id)).toEqual([
      ran.threadId,
    ]);
    expect(sh(repo, "branch", "--list", "never")).toBe("");
  });

  test("another folder at the reserved path is left alone", async () => {
    let path = "";
    const write: Write = async (cwd, args) => {
      path = args.at(-2)!;
      put(path, "mine.txt", "keep\n");
      return { code: 128, out: "", err: `fatal: '${cwd}' already exists` };
    };
    const { client, repo } = setup({ write });
    const o = await start(client, newOne(await discover(client, repo)));
    expect(o.stage).toBe("needs-attention");
    expect(o.error).toContain(path);
    const again = await client.workspace({
      type: "workspace-retry",
      requestId: o.id,
    });
    expect((await ended(client, again)).stage).toBe("needs-attention");
    expect(existsSync(join(path, "mine.txt"))).toBe(true);
  });
});

describe("fetch and switch", () => {
  test("fetch updates cached refs and its time; a failure keeps them and shows no password", async () => {
    const { client, home, repo } = setup();
    const clone = join(home, "clone");
    sh(home, "clone", "-q", repo, clone);
    sh(repo, "branch", "topic");
    const fetch = async (requestId: string) =>
      ended(
        client,
        await client.workspace({
          type: "workspace-fetch",
          requestId,
          path: clone,
          remote: "origin",
        }),
      );
    expect((await discover(client, clone)).fetched).toEqual({});
    expect((await fetch("f1")).stage).toBe("ready");
    const d = await discover(client, clone);
    expect(d.refs.refs.map((r) => r.ref)).toContain(
      "refs/remotes/origin/topic",
    );
    expect(d.fetched.origin).toBeGreaterThan(0);

    sh(
      clone,
      "remote",
      "set-url",
      "origin",
      "https://user:hunter2@127.0.0.1:1/x.git",
    );
    const bad = await fetch("f2");
    expect(bad.stage).toBe("failed");
    expect(bad.error).not.toContain("hunter2");
    expect((await discover(client, clone)).refs.refs).toEqual(d.refs.refs);
  });

  test("a switch needs a clean checkout and never replaces an ignored file", async () => {
    const { client, repo } = setup();
    sh(repo, "checkout", "-qb", "built");
    put(repo, "build/out.txt", "theirs\n");
    sh(repo, "add", "-f", "build/out.txt");
    sh(repo, "commit", "-qm", "built");
    sh(repo, "checkout", "-q", "main");
    sh(repo, "branch", "plain");
    const d = await discover(client, repo);
    const { workspaceId } = await start(
      client,
      request(d, { mode: "current" }),
    );
    const to = async (requestId: string, ref: string) =>
      client.workspace({
        type: "workspace-switch",
        requestId,
        workspaceId: workspaceId!,
        ref,
        seen: seenOf((await discover(client, repo)).checkouts[0]!),
      });
    put(repo, "build/out.txt", "mine\n");
    const o = await ended(client, await to("s1", "refs/heads/built"));
    expect(o.stage).toBe("failed");
    expect(await Bun.file(join(repo, "build/out.txt")).text()).toBe("mine\n");
    expect(sh(repo, "branch", "--show-current")).toBe("main");

    put(repo, "a.txt", "wip\n");
    expect((await to("s2", "refs/heads/plain")).code).toBe("busy");
    sh(repo, "checkout", "-q", "a.txt");
    expect(
      (await ended(client, await to("s3", "refs/heads/plain"))).stage,
    ).toBe("ready");
    expect(client.getState().workspaces[0]).toMatchObject({
      branch: "refs/heads/plain",
    });
    expect(client.getState().workspaces[0]!.changed).toBeUndefined();
  });
});

describe("cleanup", () => {
  /** A worktree habi made, with no thread in it any more. */
  async function made() {
    const s = setup();
    const o = await start(s.client, newOne(await discover(s.client, s.repo)));
    const remove = async (requestId: string, workspaceId = o.workspaceId!) => {
      const root = s.client
        .getState()
        .workspaces.find((w) => w.id === workspaceId)!.root;
      const d = await discover(s.client, s.repo);
      const c = d.checkouts.find((x) => x.root === root)!;
      return s.client.workspace({
        type: "workspace-remove",
        requestId,
        workspaceId,
        seen: { branch: c.branch, head: c.head, print: "" },
      });
    };
    const forget = () =>
      s.client.sendCommand({ type: "thread-delete", threadId: o.threadId! });
    return { ...s, o, path: o.path!, remove, forget };
  }

  test("a deleted thread leaves its files; an explicit removal keeps the branch", async () => {
    const { client, repo, path, remove, forget } = await made();
    expect((await remove("d0")).error).toContain("1 thread uses it");
    await forget();
    expect(existsSync(path)).toBe(true);
    expect((await ended(client, await remove("d1"))).stage).toBe("ready");
    expect(existsSync(path)).toBe(false);
    expect(sh(repo, "branch", "--list", "feature/x")).toContain("feature/x");
    expect(client.getState().workspaces).toMatchObject([{ state: "removed" }]);
  });

  test("changed, ignored, locked and replaced worktrees stay", async () => {
    const { repo, path, remove, forget } = await made();
    await forget();
    put(path, "new.txt", "x\n");
    expect((await remove("e1")).error).toContain("1 untracked");
    rmSync(join(path, "new.txt"));
    put(path, "build/x", "x\n");
    expect((await remove("e2")).error).toContain("1 ignored");
    rmSync(join(path, "build"), { recursive: true });
    sh(repo, "worktree", "lock", path);
    expect((await remove("e3")).error).toContain("locked");
    sh(repo, "worktree", "unlock", path);
    // The same path and branch, made by someone else.
    sh(repo, "worktree", "remove", path);
    sh(repo, "worktree", "add", "-q", path, "feature/x");
    expect((await remove("e4")).error).toContain("Another worktree");
    expect(existsSync(path)).toBe(true);
  });

  test("a worktree habi did not make is not removed", async () => {
    const { client, repo, remove, home } = await made();
    const linked = join(home, "linked");
    sh(repo, "worktree", "add", "-q", "-b", "side", linked);
    const d = await discover(client, linked);
    const own = await start(client, request(d, { mode: "current" }));
    await client.sendCommand({
      type: "thread-delete",
      threadId: own.threadId!,
    });
    expect((await remove("e5", own.workspaceId!)).code).toBe("unsupported");
    expect(existsSync(linked)).toBe(true);
  });
});

describe("a thread and its checkout over time", () => {
  async function started() {
    const s = setup();
    const d = await discover(s.client, s.repo);
    const o = await start(s.client, newOne(d));
    const thread = () =>
      s.client.getState().threads.find((t) => t.id === o.threadId)!;
    const workspace = () =>
      s.client
        .getState()
        .workspaces.find((w) => w.id === thread().workspaceId)!;
    return { ...s, o, path: o.path!, thread, workspace };
  }

  test("a folder that is gone takes no prompt and nothing takes its place; it can come back or be exchanged", async () => {
    const { client, repo, path, o, thread, workspace, home, opened } =
      await started();
    renameSync(path, join(home, "away"));
    const sent = await client.sendCommand({
      type: "send",
      threadId: o.threadId!,
      text: "hello",
    });
    expect(sent.ok).toBe(false);
    expect(sent.error).toContain("not available");
    await client.sendCommand({ type: "open-thread", threadId: o.threadId! });
    expect(opened).toEqual([]);
    expect(workspace().state).toBe("unavailable");

    renameSync(join(home, "away"), path);
    expect(
      (
        await client.workspace({
          type: "workspace-check",
          workspaceId: o.workspaceId!,
        })
      ).ok,
    ).toBe(true);
    expect(workspace().state).toBe("ready");

    const main = (await discover(client, repo)).checkouts[0]!;
    const moved = await client.workspace({
      type: "workspace-reattach",
      threadId: o.threadId!,
      root: repo,
      subdir: "",
      seen: seenOf(main),
    });
    expect(moved.ok).toBe(true);
    expect(workspace().root).toBe(repo);
    const stranger = makeRepo(join(home, "stranger"));
    const other = (await discover(client, stranger)).checkouts[0]!;
    const wrong = await client.workspace({
      type: "workspace-reattach",
      threadId: o.threadId!,
      root: stranger,
      subdir: "",
      seen: seenOf(other),
    });
    expect(wrong.error).toContain("another repository");
    expect(thread().workspaceId).toBe(workspace().id);
  });

  test("a thread is not moved while git is asked for the turn it starts", async () => {
    const { client, repo, path, o, thread, workspace } = await started();
    const main = (await discover(client, repo)).checkouts[0]!;
    const sent = client.sendCommand({
      type: "send",
      threadId: o.threadId!,
      text: "hello",
    });
    const moved = await client.workspace({
      type: "workspace-reattach",
      threadId: o.threadId!,
      root: repo,
      subdir: "",
      seen: seenOf(main),
    });
    expect(moved).toMatchObject({ ok: false, code: "busy" });
    expect(thread().status).toBe("idle"); // refused already before the turn runs
    expect((await sent).ok).toBe(true);
    expect(workspace().root).toBe(path);
  });

  test("a branch switched outside habi must be seen before the next turn", async () => {
    const { client, path, o, workspace } = await started();
    sh(path, "checkout", "-qb", "elsewhere");
    const send = () =>
      client.sendCommand({
        type: "send",
        threadId: o.threadId!,
        text: "hello",
      });
    expect((await send()).ok).toBe(false);
    expect(workspace().changed).toEqual({
      from: "feature/x",
      to: "elsewhere",
    });
    await client.workspace({
      type: "workspace-accept",
      workspaceId: o.workspaceId!,
      to: "elsewhere",
    });
    expect((await send()).ok).toBe(true);
  });

  test("a moved repository is linked again only with the thread's own commit", async () => {
    const { client, repo, home } = setup();
    const d = await discover(client, repo);
    const o = await start(client, request(d, { mode: "current" }));
    const to = join(home, "moved");
    renameSync(repo, to);
    const stranger = join(home, "stranger");
    mkdirSync(stranger);
    sh(stranger, "init", "-q");
    sh(stranger, "commit", "-q", "--allow-empty", "-m", "other");
    const ask = async (root: string, moved?: boolean) =>
      client.workspace({
        type: "workspace-reattach",
        threadId: o.threadId!,
        root,
        moved,
        subdir: "",
        seen: seenOf((await discover(client, root)).checkouts[0]!),
      });
    expect((await ask(to)).ok).toBe(false);
    expect((await ask(stranger, true)).error).toContain("last commit");
    expect((await ask(to, true)).ok).toBe(true);
  });
});

test("a request whose answer is lost is not called failed; the same request again finds its worktree", async () => {
  const { service, client, settings, repo } = setup();
  const d = await discover(client, repo);
  const link = service.connectInMemory({ serialize: true });
  const deaf = createServiceClient({
    link: {
      ...link,
      onFrame: (listener) =>
        link.onFrame((f) => {
          if (f.type !== "ack") listener(f);
        }),
    },
    initialState: emptyState(settings),
  });
  const r = newOne(d);
  expect(await deaf.workspace(r, 50)).toMatchObject({
    ok: false,
    unknown: true,
  });
  expect(await start(client, r)).toMatchObject({ stage: "ready" });
  expect(client.getState().operations).toHaveLength(1);
  expect(sh(repo, "worktree", "list").split("\n")).toHaveLength(2);
  deaf.detach();
});

test("a request that is not well formed never reaches git", async () => {
  const { client, repo } = setup();
  const d = await discover(client, repo);
  const answer = await client.workspace({
    ...newOne(d),
    workspaceId: "../../evil",
  });
  expect(answer.error).toBe("The workspace request is not valid.");
});
