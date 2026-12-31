// The service's workspace work (docs/workspaces.md): what a folder is, new worktrees, fetch, branch switch and cleanup.
// Every change is saved as an operation before git runs. After a stop, a timeout or a lost answer the disk is read
// again: nothing here guesses that git succeeded, or deletes what it is not sure habi made.
import type { Database } from "bun:sqlite";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fitPermission, type Agent } from "../agents/types";
import {
  operationEnded,
  type AppState,
  type Project,
  type Thread,
  type Workspace,
  type WorkspaceOperation,
} from "../state/types";
import {
  attachmentOf,
  entryIn,
  inside,
  locate,
  nameOf,
  realPath,
  repositoryIdOf,
  repositoryOf,
  shortId,
  shortRef,
  type Checkout,
  type Located,
} from "../workspace/context";
import {
  cleanError,
  git,
  gitVersion,
  gitWrite,
  type GitResult,
} from "../workspace/git";
import {
  branchNameError,
  refsOf,
  resolveBase,
  unsafeFetch,
} from "../workspace/refs";
import type {
  CheckoutInfo,
  Discovery,
  StartRequest,
  WorkspaceAnswer,
  WorkspaceCommand,
  WorkspaceErrorCode,
} from "../workspace/requests";
import {
  artifactsOf,
  changesIn,
  changesText,
  isDirty,
  isPartialClone,
  noWorktreeReason,
  unfinished,
  worktreesOf,
  type Registered,
} from "../workspace/worktree";
import { savedOperation } from "./db";
import type { Engine } from "./engine";
import { freshBranch, isEnabled, worktreeRoot } from "./settings";

export type WorkspacesOptions = {
  engine: Engine;
  agents: Agent[];
  db?: Database | null;
  timeoutMs?: number; // of one git command that changes something
  /** Called when git work starts or ends: the service must not stop for being idle while it runs. */
  onActivity?: () => void;
  /** Runs the git commands that change something (tests stop or fail them here). */
  write?: typeof gitWrite;
};

export type Workspaces = {
  handle: (cmd: WorkspaceCommand) => Promise<WorkspaceAnswer>;
  active: () => boolean;
  /** Settles what an earlier service left unfinished. Until it is done, those checkouts take no turn. */
  ready: Promise<void>;
  stop: () => Promise<void>;
};

type Refusal = WorkspaceAnswer & { ok: false };
type Seen = { branch: string | null; head: string | null; print: string };

const MARK = "habi-workspace"; // in the worktree's own git folder: git removes it with the worktree
const no = (error: string, code: WorkspaceErrorCode = "invalid"): Refusal => ({
  ok: false,
  error,
  code,
});
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isRefusal = (x: object): x is Refusal => "ok" in x && x.ok === false;

/** Why a folder that is no checkout cannot have worktrees. */
const whyNoWorktrees = (at: Extract<Located, { kind: "folder" }>) =>
  at.why === "no-git"
    ? "Git is not installed, so this project cannot have worktrees."
    : at.why === "bare"
      ? "This is a bare repository: it has no files to work on. Choose a checkout of it."
      : at.why === "error"
        ? `Git cannot read this folder: ${at.message}`
        : "This project has no Git repository, so it cannot have worktrees. To add them, run git init in it and make a first commit.";

export function createWorkspaces(options: WorkspacesOptions): Workspaces {
  const { engine, db, timeoutMs = 120_000, write = gitWrite } = options;
  const running = new Map<
    string,
    { stop: AbortController; done: Promise<void> }
  >();
  const asked = new Map<
    string,
    { intent: string; answer: Promise<WorkspaceAnswer> }
  >();
  const queues = new Map<string, Promise<unknown>>();
  let stopping = false;

  const state = () => engine.getState();
  const operation = (id: string): WorkspaceOperation | undefined =>
    state().operations.find((o) => o.id === id) ??
    (db ? savedOperation(db, id) : undefined);
  const workspaceAt = (root: string) =>
    state().workspaces.find((w) => w.root === root && w.state !== "removed");

  /** One after another for the same key. */
  const inTurn = <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const next = (queues.get(key) ?? Promise.resolve()).then(run, run);
    queues.set(
      key,
      next.catch(() => {}),
    );
    return next;
  };

  type Records = Omit<Parameters<typeof put>[0], never>;
  function put(records: {
    workspaces?: Workspace[];
    repositories?: AppState["repositories"];
    operations?: WorkspaceOperation[];
    projects?: Project[];
    thread?: Thread;
  }) {
    engine.commit({ type: "workspace-put", ...records });
  }
  /** Saves, or says why not. */
  const save = (records: Records): Refusal | null => {
    try {
      put(records);
      return null;
    } catch (error) {
      const text = messageOf(error);
      return /UNIQUE.*(path|branch)/.test(text)
        ? no(
            "Another request is making this branch or folder now.",
            "collision",
          )
        : no(
            `habi could not save this, so nothing was changed: ${text}`,
            "persistence",
          );
    }
  };
  /** The end of an operation. When even that cannot be saved, the next start finds it unfinished and looks again. */
  const settle = (
    o: WorkspaceOperation,
    change: Partial<WorkspaceOperation>,
    records: Records = {},
  ) => {
    if (!save({ ...records, operations: [{ ...o, ...change }] })) return true;
    engine.dispatch({
      type: "workspace-put",
      operations: [
        {
          ...o,
          stage: "needs-attention",
          error:
            "Git finished, but habi could not save the result. Restart habi to check it again.",
          left: change.left ?? o.left,
        },
      ],
    });
    return false;
  };

  /** Runs an accepted operation in the background: it goes on when its terminal leaves. */
  const background = (
    id: string,
    run: (signal: AbortSignal) => Promise<void>,
  ) => {
    const stop = new AbortController();
    const done = run(stop.signal)
      .catch((error) => {
        const o = operation(id);
        if (o && !operationEnded(o))
          settle(o, {
            stage: "needs-attention",
            error: cleanError(messageOf(error)),
          });
      })
      .finally(() => {
        running.delete(id);
        options.onActivity?.();
      });
    running.set(id, { stop, done });
    options.onActivity?.();
  };

  /** The same request again gets the same operation, also after a restart; another request with its id is refused. */
  const once = (
    { type: _, ...request }: { type: string; requestId: string },
    run: (intent: string) => Promise<WorkspaceAnswer>,
  ): Promise<WorkspaceAnswer> => {
    const intent = JSON.stringify(request);
    const known = operation(request.requestId);
    const pending = asked.get(request.requestId);
    const earlier = known?.intent ?? pending?.intent;
    if (earlier !== undefined && earlier !== intent)
      return Promise.resolve(
        no("This request id was used for another request.", "conflict"),
      );
    if (known) return Promise.resolve({ ok: true, operation: known });
    if (pending) return pending.answer;
    const answer = run(intent).finally(() => {
      asked.delete(request.requestId);
      options.onActivity?.();
    });
    asked.set(request.requestId, { intent, answer });
    return answer;
  };
  const accepted = (id: string): WorkspaceAnswer => ({
    ok: true,
    operation: operation(id),
  });

  // What is there

  const unusable = (w: Registered) =>
    w.bare
      ? "It is a bare repository."
      : w.missing || w.prunable !== undefined
        ? "Its folder is missing."
        : w.locked !== undefined
          ? `It is locked${w.locked ? `: ${w.locked}` : ""}.`
          : undefined;

  const infoOf = async (
    w: Registered,
    subdir: string,
  ): Promise<CheckoutInfo | null> => {
    if (w.bare) return null;
    const known = workspaceAt(w.path);
    const at = w.missing ? null : locate(w.path);
    const checkout = at?.kind === "git" ? at : null;
    const info: CheckoutInfo = {
      root: w.path,
      kind:
        checkout && checkout.gitDir === checkout.commonDir
          ? "primary"
          : "linked",
      branch: checkout ? checkout.branch : (w.branch ?? null),
      head: checkout ? checkout.head : (w.head ?? null),
      unusable:
        unusable(w) ??
        (checkout ? undefined : "git does not read it as a checkout."),
      workspaceId: known?.id,
      owned: known?.owner === "habi",
      threads: known
        ? state().threads.filter((t) => t.workspaceId === known.id).length
        : 0,
      turns: engine.turnsIn(w.path).length,
    };
    if (!checkout || info.unusable) return info;
    info.unfinished = unfinished(checkout.gitDir);
    if (subdir) {
      const entry = entryIn(w.path, subdir);
      if ("error" in entry) info.entry = entry.error;
    }
    try {
      info.changes = await changesIn(w.path);
    } catch (error) {
      info.note = messageOf(error);
    }
    return info;
  };

  const discover = async (input: string): Promise<WorkspaceAnswer> => {
    const at = locate(input);
    if (at.kind === "missing") return no(`not a folder: ${input}`);
    const fresh = () => {
      const workspaceId = shortId();
      return {
        workspaceId,
        branch: freshBranch(state().settings, workspaceId),
      };
    };
    const nothing = {
      checkouts: [],
      refs: { refs: [], remotes: [], defaults: {} },
      fetched: {},
      observedAt: Date.now(),
    };
    if (at.kind === "folder")
      return {
        ok: true,
        discovery: {
          ...nothing,
          path: at.root,
          root: at.root,
          subdir: "",
          git: at.why,
          message: whyNoWorktrees(at),
          fresh: { ...fresh(), folder: "" },
        },
      };
    const { root, commonDir, subdir } = at;
    const list = (await worktreesOf(root)).sort(
      (a, b) => Number(b.path === root) - Number(a.path === root),
    );
    const checkouts: CheckoutInfo[] = [];
    for (let i = 0; i < list.length; i += 8)
      checkouts.push(
        ...(
          await Promise.all(list.slice(i, i + 8).map((w) => infoOf(w, subdir)))
        ).filter((c) => c !== null),
      );
    const refs = await refsOf(root);
    const repository = repositoryOf(state(), at);
    const project = projectAt(realPath(input) ?? input);
    const names = fresh();
    const known = workspaceAt(root);
    if (known) await engine.observe(known.id);
    return {
      ok: true,
      discovery: {
        ...nothing,
        path: join(root, subdir),
        root,
        subdir,
        git: "ok",
        repositoryId: repository.id,
        checkouts,
        refs,
        fetched: repository.fetched ?? {},
        base: await proposedBase(
          at,
          refs.defaults,
          refs.remotes,
          project?.launch?.base,
        ),
        noNew: await noNewReason(at),
        fresh: {
          ...names,
          folder: join(managedRoot(), repository.id, names.workspaceId),
        },
      },
    };
  };

  const projectAt = (real: string) =>
    state().projects.find((p) => p.path === real || realPath(p.path) === real);

  /** The last base the user chose, else the only remote default branch git knows, else HEAD. Never a guessed "main". */
  const proposedBase = async (
    at: Checkout,
    defaults: Record<string, string>,
    remotes: string[],
    last?: string,
  ): Promise<Discovery["base"]> => {
    const only =
      remotes.length === 1
        ? defaults[remotes[0]!]
        : Object.keys(defaults).length === 1
          ? Object.values(defaults)[0]
          : undefined;
    const tries: [string | undefined, string][] = [
      [last, "last used"],
      [only, "remote's default branch"],
      ["HEAD", "current HEAD"],
    ];
    for (const [ref, why] of tries) {
      if (!ref) continue;
      const found = await resolveBase(at.root, ref);
      if ("commit" in found) return { ...found, why };
    }
  };

  const noNewReason = async (
    at: Checkout,
    commit?: string,
  ): Promise<string | undefined> => {
    if (!commit && !at.head && !(await refsOf(at.root)).refs.length)
      return "This repository has no commit yet. A worktree needs one to start from.";
    const version = await gitVersion();
    if (!version || version[0] < 2 || (version[0] === 2 && version[1] < 39))
      return "Worktrees need Git 2.39 or newer.";
    if ((await isPartialClone(at.root)) && version[0] === 2 && version[1] < 45)
      return "This is a partial clone, and this Git could download files by itself. Use Git 2.45 or newer.";
    return noWorktreeReason(at.root, at.commonDir, commit);
  };

  /** The canonical folder worktrees go in, also before it exists. */
  const managedRoot = () => {
    let there = worktreeRoot(state().settings);
    const rest: string[] = [];
    while (!realPath(there) && dirname(there) !== there) {
      rest.unshift(basename(there));
      there = dirname(there);
    }
    return join(realPath(there) ?? there, ...rest);
  };

  // Using a checkout that is there

  /** Whether the checkout is still what the user agreed to share. */
  const agreed = async (
    at: Checkout,
    request: { seen?: Seen; dirtyOk?: boolean; detachedOk?: boolean },
  ): Promise<Refusal | null> => {
    const { seen } = request;
    const work = unfinished(at.gitDir);
    if (work)
      return no(
        `A ${work} is not finished in ${at.root}. Finish it there first, or use a new worktree.`,
        "busy",
      );
    let changes;
    try {
      changes = await changesIn(at.root);
    } catch (error) {
      return no(
        `habi could not read the state of ${at.root}: ${messageOf(error)}`,
        "git",
      );
    }
    if (changes.conflicts)
      return no(
        `${at.root} has unresolved conflicts. Resolve them there first.`,
        "busy",
      );
    if (!seen || seen.branch !== at.branch || seen.head !== at.head)
      return no(
        "The checkout's branch or commit changed since you looked. Check the review again.",
        "stale",
      );
    if (seen.print !== changes.print)
      return no(
        `The files changed since you looked: ${changesText(changes)}. Check the review again.`,
        "stale",
      );
    if (isDirty(changes) && !request.dirtyOk)
      return no(
        `This checkout has changes: ${changesText(changes)}. Agree to share them first.`,
        "acknowledge",
      );
    if (at.branch === null && !request.detachedOk)
      return no(
        "This checkout is on no branch (detached HEAD). Agree to that first.",
        "acknowledge",
      );
    return null;
  };

  /** The checkout a thread can go to: registered in the repository, usable, not under a change of habi's own. */
  const checkoutFor = async (
    at: Checkout,
    asked: string,
  ): Promise<Refusal | ({ kind: "git" } & Checkout)> => {
    const root = realPath(asked);
    const listed =
      root && (await worktreesOf(at.root)).find((w) => w.path === root);
    if (!root || !listed)
      return no(`${asked} is not a worktree of this repository.`, "stale");
    const why = unusable(listed);
    if (why) return no(`${root} cannot be used. ${why}`, "stale");
    const there = locate(root);
    if (there.kind !== "git" || there.commonDir !== at.commonDir)
      return no(
        `${root} is not a checkout of this repository any more.`,
        "stale",
      );
    return there;
  };

  const blocked = (workspace: Workspace) =>
    workspace.state === "needs-attention" ||
    state().operations.some(
      (o) =>
        !operationEnded(o) &&
        o.workspaceId === workspace.id &&
        o.kind !== "fetch",
    )
      ? no(
          `habi has unfinished work on ${workspace.root}. Open /workspace.`,
          "busy",
        )
      : null;

  // New Thread

  const agentError = (id: string) =>
    options.agents.some((a) => a.id === id) && isEnabled(state().settings, id)
      ? null
      : no("This agent is off or not available. Choose another one.", "agent");

  const threadOf = (request: StartRequest, projectId: string): Thread => {
    const { settings, groups } = state();
    return {
      id: request.threadId,
      title: "New thread",
      agentId: request.agentId,
      projectId,
      workspaceId: request.workspaceId,
      subdir: request.subdir,
      ...(request.compareRef ? { compareRef: request.compareRef } : {}),
      groupId: groups.some((g) => g.id === request.groupId)
        ? request.groupId
        : null,
      status: "idle",
      messages: [],
      approval: null,
      unread: false,
      turnStartedAt: null,
      permission: fitPermission(
        settings.defaultPermission,
        options.agents.find((a) => a.id === request.agentId)?.permissions,
      ),
      plan: settings.defaultPlan,
    };
  };

  /** The project of the chosen folder, with what New Thread should propose next time. */
  const projectOf = (
    request: StartRequest,
    real: string,
    at?: Checkout,
  ): Project => {
    const known = projectAt(real) ?? {
      id: crypto.randomUUID(),
      name: nameOf(real),
      path: real,
    };
    const { choice } = request;
    const base =
      choice.mode === "new" && choice.branch.kind === "create"
        ? choice.branch.base
        : known.launch?.base;
    return {
      ...known,
      ...(at
        ? { repositoryId: repositoryOf(state(), at).id, subdir: at.subdir }
        : {}),
      launch: { mode: choice.mode, ...(base ? { base } : {}) },
    };
  };

  const start = async (
    request: StartRequest,
    intent: string,
  ): Promise<WorkspaceAnswer> => {
    const agent = agentError(request.agentId);
    if (agent) return agent;
    if (state().threads.some((t) => t.id === request.threadId))
      return no("This thread id is in use.");
    const real = realPath(request.path);
    const at = locate(request.path);
    if (!real || at.kind === "missing")
      return no(`not a folder: ${request.path}`);
    const { choice } = request;
    const base = {
      id: request.requestId,
      kind: "start" as const,
      intent,
      at: Date.now(),
      threadId: request.threadId,
    };
    if (choice.mode === "new")
      return at.kind === "git"
        ? reserve(request, choice.branch, at, base)
        : no(whyNoWorktrees(at), "unsupported");

    if (at.kind === "folder") {
      if (choice.mode === "existing" || at.why === "bare")
        return no("Choose a checkout of the repository.", "unsupported");
    } else {
      const there =
        choice.mode === "current" ? at : await checkoutFor(at, choice.root);
      if (isRefusal(there)) return there;
      const entry = entryIn(there.root, request.subdir);
      if ("error" in entry) return no(entry.error, "subfolder");
      const refused = await agreed(there, request);
      if (refused) return refused;
    }
    // From here to the save nothing waits: what was checked is what is saved.
    const { workspace, repository } = attachmentOf(
      state(),
      choice.mode === "existing" ? choice.root : at.root,
    );
    const busy = blocked(workspace);
    if (busy) return busy;
    const project = projectOf(
      request,
      real,
      at.kind === "git" ? at : undefined,
    );
    const refused = save({
      workspaces: [
        request.seen
          ? {
              ...workspace,
              branch: request.seen.branch,
              head: request.seen.head,
              changed: undefined,
            } // the user just reviewed this branch
          : workspace,
      ],
      ...(repository ? { repositories: [repository] } : {}),
      projects: [project],
      operations: [
        {
          ...base,
          stage: "ready",
          workspaceId: workspace.id,
          repositoryId: repository?.id,
        },
      ],
      thread: { ...threadOf(request, project.id), workspaceId: workspace.id },
    });
    return refused ?? accepted(request.requestId);
  };

  /** Checks a new worktree and reserves its branch and folder; git runs after the answer. */
  const reserve = async (
    request: StartRequest,
    branch: Extract<StartRequest["choice"], { mode: "new" }>["branch"],
    at: Checkout,
    base: Pick<
      WorkspaceOperation,
      "id" | "kind" | "intent" | "at" | "threadId"
    >,
  ): Promise<WorkspaceAnswer> => {
    const unsupported = await noNewReason(at, branch.commit);
    if (unsupported) return no(unsupported, "unsupported");
    const refs = await refsOf(at.root);
    let name: string;
    if (branch.kind === "local") {
      const found = refs.refs.find(
        (r) => r.ref === branch.ref && branch.ref.startsWith("refs/heads/"),
      );
      if (!found)
        return no(`${shortRef(branch.ref)} does not exist any more.`, "stale");
      const user = (await worktreesOf(at.root)).find(
        (w) => w.branch === branch.ref,
      );
      if (user)
        return no(
          `${shortRef(branch.ref)} is checked out at ${user.path}.`,
          "branch-in-use",
        );
      name = shortRef(branch.ref);
    } else {
      name = branch.name;
      const bad = await branchNameError(at.root, name, refs);
      if (bad)
        return no(
          bad,
          bad.includes("already exists") ? "collision" : "invalid",
        );
    }
    const from = await resolveBase(
      at.root,
      branch.kind === "create" ? branch.base : branch.ref,
    );
    if ("error" in from) return no(from.error, "stale");
    if (from.commit !== branch.commit)
      return no(
        `${shortRef(from.ref)} moved from ${branch.commit.slice(0, 7)} to ${from.commit.slice(0, 7)}. Check the review again.`,
        "stale",
      );
    if (request.subdir) {
      const entry = await git(at.root, [
        "cat-file",
        "-t",
        `${branch.commit}:${request.subdir}`,
      ]);
      if (entry.out.trim() !== "tree")
        return no(
          `${request.subdir} is not a folder in ${branch.commit.slice(0, 7)}.`,
          "subfolder",
        );
    }
    const root = managedRoot();
    const around = [
      at.commonDir,
      ...(await worktreesOf(at.root)).map((w) => w.path),
    ].find((p) => inside(p, root));
    if (around)
      return no(
        `habi's worktree folder ${root} is inside ${around}. Set "worktreeRoot" in habi's settings to a folder outside it.`,
        "unsupported",
      );
    const repository = repositoryOf(state(), at);
    const path = join(root, repository.id, request.workspaceId);
    if (
      exists(path) ||
      state().workspaces.some((w) => w.id === request.workspaceId)
    )
      return no(
        `${path} is already there. Check the review again.`,
        "collision",
      );
    const refused = save({
      repositories: [repository],
      operations: [
        {
          ...base,
          stage: "reserved",
          repositoryId: repository.id,
          workspaceId: request.workspaceId,
          path,
          branch: `refs/heads/${name}`,
          commit: branch.commit,
        },
      ],
    });
    if (refused) return refused;
    background(request.requestId, (signal) =>
      create(request.requestId, signal),
    );
    return accepted(request.requestId);
  };

  const wanted = (o: WorkspaceOperation) => {
    const repository = state().repositories.find(
      (r) => r.id === o.repositoryId,
    );
    if (!repository || !o.path || !o.branch || !o.commit)
      throw new Error("The operation is not complete.");
    return {
      path: o.path,
      branch: o.branch,
      commit: o.commit,
      commonDir: repository.commonDir,
    };
  };

  /** Makes the reserved worktree, or what is still missing of it after an earlier try. */
  const create = (id: string, signal: AbortSignal) =>
    inTurn(operation(id)!.repositoryId!, async () => {
      const o = operation(id)!;
      if (o.cancel) return finish(o);
      const refused = save({ operations: [{ ...o, stage: "running" }] });
      if (refused)
        return void settle(o, { stage: "failed", error: refused.error });
      const want = wanted(o);
      const { choice } = JSON.parse(o.intent) as StartRequest;
      const before = await artifactsOf(want.commonDir, want);
      let run: GitResult | undefined;
      if (!before.complete) {
        if (before.worktree)
          return void settle(o, {
            stage: "needs-attention",
            left: { ...o.left, worktree: true },
            error: `Something else is at ${want.path}. habi leaves it as it is.`,
          });
        const own = choice.mode === "new" && choice.branch.kind === "local";
        if (before.branch && !own && !o.left?.branch)
          return void settle(o, {
            stage: "failed",
            error: `${shortRef(want.branch)} was made by someone else in the meantime. Choose another name.`,
          });
        if (
          (before.branch ?? want.commit) !== want.commit ||
          (own && !before.branch)
        )
          return void settle(o, {
            stage: "failed",
            error: `${shortRef(want.branch)} moved since you looked. Start again.`,
          });
        const parent = dirname(want.path);
        mkdirSync(parent, { recursive: true, mode: 0o700 });
        if (realPath(parent) !== parent)
          return void settle(o, {
            stage: "failed",
            error: `${parent} is a link to another folder. habi makes no worktree through it.`,
          });
        run = await write(
          want.commonDir,
          before.branch
            ? ["worktree", "add", "--", want.path, shortRef(want.branch)]
            : [
                "worktree",
                "add",
                "--no-track",
                "-b",
                shortRef(want.branch),
                "--",
                want.path,
                want.commit,
              ],
          { timeoutMs, signal },
        );
      }
      save({ operations: [{ ...operation(id)!, stage: "verifying" }] });
      await finish(operation(id)!, run);
    });

  /** Decides from the disk what came of a creation. No run: habi was stopped, or git had nothing to do. */
  const finish = async (
    o: WorkspaceOperation,
    run?: GitResult,
  ): Promise<void> => {
    const want = wanted(o);
    const request = JSON.parse(o.intent) as StartRequest;
    if (request.choice.mode !== "new") return;
    const { branch: chosen } = request.choice;
    const now = await artifactsOf(want.commonDir, want);
    const left = {
      ...(chosen.kind !== "local" &&
      now.branch === want.commit &&
      (run || o.stage !== "reserved" || o.left?.branch)
        ? { branch: true as const }
        : {}),
      ...(now.worktree ? { worktree: true as const } : {}),
    };
    const where = [
      left.worktree && `the folder ${want.path}`,
      left.branch && `the branch ${shortRef(want.branch)}`,
    ]
      .filter(Boolean)
      .join(" and ");
    // git was stopped or killed: its files count only when none is missing.
    const whole =
      now.complete && (run?.code === 0 || !isDirty(await changesIn(want.path)));
    const { cancel } = operation(o.id)!;
    if (!whole) {
      const why = cancel
        ? "Cancelled."
        : run
          ? `Git could not make the worktree: ${cleanError(run.err) || `exit code ${run.code}`}`
          : "habi stopped before the worktree was made.";
      return void settle(operation(o.id)!, {
        stage: left.worktree
          ? "needs-attention"
          : cancel
            ? "cancelled"
            : "failed",
        left,
        error: where ? `${why} It left ${where}.` : why,
      });
    }
    const { gitDir } = now.checkout!;
    writeFileSync(join(gitDir, MARK), `${o.id}\n`);
    const workspace: Workspace = {
      id: o.workspaceId!,
      repositoryId: o.repositoryId,
      root: want.path,
      kind: "linked",
      owner: "habi",
      operationId: o.id,
      ...(chosen.kind === "create"
        ? { baseRef: chosen.base, baseCommit: want.commit }
        : {}),
      state: "ready",
      branch: want.branch,
      head: want.commit,
      observedAt: Date.now(),
    };
    if (cancel)
      return void settle(
        operation(o.id)!,
        {
          stage: "cancelled",
          left,
          error: `Cancelled; it was already made. ${want.path} and its branch remain.`,
        },
        { workspaces: [workspace] },
      );
    let error: string | undefined;
    if (chosen.kind === "remote" && chosen.track) {
      const track = await write(want.path, [
        "branch",
        `--set-upstream-to=${chosen.ref}`,
        shortRef(want.branch),
      ]);
      if (track.code !== 0)
        error = `The branch does not track ${shortRef(chosen.ref)}: ${cleanError(track.err)}`;
    }
    const entry = entryIn(want.path, request.subdir);
    if ("error" in entry)
      return void settle(
        operation(o.id)!,
        {
          stage: "failed",
          left,
          error: `${entry.error} The worktree remains.`,
        },
        { workspaces: [workspace] },
      );
    const at = locate(request.path);
    const real = realPath(request.path) ?? request.path;
    const project = projectOf(
      request,
      real,
      at.kind === "git" ? at : undefined,
    );
    settle(
      operation(o.id)!,
      { stage: "ready", error },
      {
        workspaces: [workspace],
        projects: [project],
        thread: threadOf(request, project.id),
      },
    );
  };

  // Other git work

  const fetchRemote = async (
    {
      requestId,
      path,
      remote,
    }: Extract<WorkspaceCommand, { type: "workspace-fetch" }>,
    intent: string,
  ): Promise<WorkspaceAnswer> => {
    const at = locate(path);
    if (at.kind !== "git")
      return no("Only a repository can fetch.", "unsupported");
    if (!(await refsOf(at.root)).remotes.includes(remote))
      return no(`There is no remote ${remote}.`);
    const unsafe = await unsafeFetch(at.root, remote);
    if (unsafe) return no(unsafe, "unsupported");
    const repository = repositoryOf(state(), at);
    const refused = save({
      repositories: [repository],
      operations: [
        {
          id: requestId,
          kind: "fetch",
          intent,
          stage: "running",
          repositoryId: repository.id,
          at: Date.now(),
        },
      ],
    });
    if (refused) return refused;
    background(requestId, (signal) =>
      inTurn(repository.id, async () => {
        const run = await write(
          at.root,
          [
            "fetch",
            "--no-prune",
            "--no-recurse-submodules",
            "--no-auto-gc",
            "--",
            remote,
          ],
          { timeoutMs, signal, network: true },
        );
        const o = operation(requestId)!;
        if (run.code !== 0)
          return void settle(o, {
            stage: o.cancel ? "cancelled" : "failed",
            error: o.cancel
              ? "Fetch cancelled."
              : `Fetch failed: ${cleanError(run.err)}`,
          });
        const now =
          state().repositories.find((r) => r.id === repository.id) ??
          repository;
        settle(
          o,
          { stage: "ready" },
          {
            repositories: [
              { ...now, fetched: { ...now.fetched, [remote]: Date.now() } },
            ],
          },
        );
      }),
    );
    return accepted(requestId);
  };

  /** The workspace as it was reviewed, and a hold on its checkout so no turn starts in it. */
  const takeCheckout = (
    workspaceId: string,
    seen: Seen,
  ): Refusal | { workspace: Workspace; at: Checkout; release: () => void } => {
    const workspace = state().workspaces.find((w) => w.id === workspaceId);
    if (!workspace || workspace.state === "removed")
      return no("This workspace is gone.", "stale");
    const busy = blocked(workspace);
    if (busy) return busy;
    const at = locate(workspace.root);
    const repository = state().repositories.find(
      (r) => r.id === workspace.repositoryId,
    );
    if (
      at.kind !== "git" ||
      at.root !== workspace.root ||
      at.commonDir !== repository?.commonDir
    )
      return no(
        `${workspace.root} is not the checkout habi knows. Nothing was changed.`,
        "stale",
      );
    if (seen.branch !== at.branch || seen.head !== at.head)
      return no(
        "Its branch or commit changed since you looked. Check it again.",
        "stale",
      );
    const work = unfinished(at.gitDir);
    if (work) return no(`A ${work} is not finished there.`, "busy");
    const release = engine.hold(workspace.root);
    return release
      ? { workspace, at, release }
      : no("A turn runs in this checkout. Wait for it, or stop it.", "busy");
  };

  const switchBranch = async (
    {
      requestId,
      workspaceId,
      ref,
      seen,
    }: Extract<WorkspaceCommand, { type: "workspace-switch" }>,
    intent: string,
  ): Promise<WorkspaceAnswer> => {
    const taken = takeCheckout(workspaceId, seen);
    if (isRefusal(taken)) return taken;
    const { workspace, at, release } = taken;
    const name = shortRef(ref);
    const refuse = (error: string, code?: WorkspaceErrorCode) => (
      release(),
      no(error, code)
    );
    try {
      const changes = await changesIn(at.root);
      if (isDirty(changes))
        return refuse(
          `The checkout has changes: ${changesText(changes)}. Commit them first.`,
          "busy",
        );
      const { refs } = await refsOf(at.root);
      if (!ref.startsWith("refs/heads/") || !refs.some((r) => r.ref === ref))
        return refuse(`There is no local branch ${name}.`, "stale");
      const user = (await worktreesOf(at.root)).find((w) => w.branch === ref);
      if (user)
        return refuse(
          `${name} is checked out at ${user.path}.`,
          "branch-in-use",
        );
      const refused = save({
        operations: [
          {
            id: requestId,
            kind: "switch",
            intent,
            stage: "running",
            repositoryId: workspace.repositoryId,
            workspaceId,
            commit: refs.find((r) => r.ref === ref)!.commit,
            at: Date.now(),
          },
        ],
      });
      if (refused) return (release(), refused);
    } catch (error) {
      return refuse(messageOf(error), "git");
    }
    background(requestId, (signal) =>
      inTurn(workspace.repositoryId!, async () => {
        // Not over ignored files either: git would replace them without a word.
        const run = await write(
          at.root,
          ["switch", "--no-guess", "--no-overwrite-ignore", name],
          { timeoutMs, signal },
        );
        await switched(operation(requestId)!, ref, run);
      }).finally(release),
    );
    return accepted(requestId);
  };

  const switched = async (
    o: WorkspaceOperation,
    ref: string,
    run?: GitResult,
  ) => {
    const workspace = state().workspaces.find((w) => w.id === o.workspaceId)!;
    const at = locate(workspace.root);
    if (at.kind !== "git")
      return void settle(o, {
        stage: "needs-attention",
        error: `${workspace.root} cannot be read.`,
      });
    const dirty = run?.code === 0 ? false : isDirty(await changesIn(at.root));
    const ok = at.branch === ref && !dirty;
    settle(
      o,
      ok
        ? { stage: "ready" }
        : {
            stage: dirty
              ? "needs-attention"
              : o.cancel
                ? "cancelled"
                : "failed",
            error: dirty
              ? `The switch did not finish, and ${at.root} has changed files. Check it with git.`
              : `The branch was not switched: ${cleanError(run?.err ?? "") || "habi stopped first."}`,
          },
      {
        workspaces: [
          {
            ...workspace,
            branch: at.branch,
            head: at.head,
            changed: undefined,
            observedAt: Date.now(),
          },
        ],
      },
    );
  };

  /** Why this worktree is not habi's to remove; undefined: habi made it, and this is still it. */
  const notOurs = async (
    workspace: Workspace,
    at: Checkout,
  ): Promise<string | undefined> => {
    const made = workspace.operationId
      ? operation(workspace.operationId)
      : undefined;
    if (
      workspace.owner !== "habi" ||
      workspace.kind !== "linked" ||
      made?.path !== workspace.root
    )
      return "habi did not make this checkout, so it does not remove it.";
    if (
      lstatSync(workspace.root).isSymbolicLink() ||
      realPath(workspace.root) !== workspace.root
    )
      return "Its folder is now a link to another one.";
    const mark = join(at.gitDir, MARK);
    if (
      !existsSync(mark) ||
      readFileSync(mark, "utf8").trim() !== workspace.operationId
    )
      return "Another worktree is at this path now.";
    const listed = (await worktreesOf(at.commonDir)).find(
      (w) => w.path === workspace.root,
    );
    return listed ? unusable(listed) : "git does not list it as a worktree.";
  };

  const remove = async (
    {
      requestId,
      workspaceId,
      seen,
    }: Extract<WorkspaceCommand, { type: "workspace-remove" }>,
    intent: string,
  ): Promise<WorkspaceAnswer> => {
    const taken = takeCheckout(workspaceId, seen);
    if (isRefusal(taken)) return taken;
    const { workspace, at, release } = taken;
    const refuse = (error: string, code?: WorkspaceErrorCode) => (
      release(),
      no(error, code)
    );
    try {
      const attached = state().threads.filter(
        (t) => t.workspaceId === workspaceId,
      );
      if (attached.length)
        return refuse(
          `${attached.length} thread${attached.length > 1 ? "s use" : " uses"} it: ${attached
            .map((t) => `"${t.title}"`)
            .slice(0, 3)
            .join(", ")}. Move or delete them first.`,
          "busy",
        );
      const why = await notOurs(workspace, at);
      if (why) return refuse(why, "unsupported");
      const changes = await changesIn(at.root, true);
      if (isDirty(changes))
        return refuse(
          `It is not empty of work: ${[changesText(changes), changes.ignored && `${changes.ignored} ignored`].filter((t) => t && t !== "clean").join(", ")}. Move or delete these files yourself first.`,
          "busy",
        );
      const refused = save({
        operations: [
          {
            id: requestId,
            kind: "remove",
            intent,
            stage: "running",
            repositoryId: workspace.repositoryId,
            workspaceId,
            at: Date.now(),
          },
        ],
      });
      if (refused) return (release(), refused);
    } catch (error) {
      return refuse(messageOf(error), "git");
    }
    background(requestId, (signal) =>
      inTurn(workspace.repositoryId!, async () => {
        const run = await write(
          at.commonDir,
          ["worktree", "remove", "--", workspace.root],
          { timeoutMs, signal },
        );
        await removed(operation(requestId)!, run);
      }).finally(release),
    );
    return accepted(requestId);
  };

  const removed = async (o: WorkspaceOperation, run?: GitResult) => {
    const workspace = state().workspaces.find((w) => w.id === o.workspaceId)!;
    const repository = state().repositories.find(
      (r) => r.id === workspace.repositoryId,
    )!;
    const listed = (await worktreesOf(repository.commonDir)).some(
      (w) => w.path === workspace.root,
    );
    const there = exists(workspace.root);
    if (!listed && !there)
      return void settle(
        o,
        { stage: "ready" },
        {
          workspaces: [
            {
              ...workspace,
              state: "removed",
              error: `Removed. The branch ${workspace.branch ? shortRef(workspace.branch) : ""} is still there.`,
              changed: undefined,
            },
          ],
        },
      );
    const why = cleanError(run?.err ?? "") || "habi stopped first.";
    const at = locate(workspace.root);
    const whole =
      listed &&
      at.kind === "git" &&
      at.root === workspace.root &&
      !isDirty(await changesIn(at.root));
    settle(
      o,
      {
        stage: whole ? (o.cancel ? "cancelled" : "failed") : "needs-attention",
        error: `The worktree was not removed: ${why}`,
      },
      whole
        ? {}
        : {
            workspaces: [
              {
                ...workspace,
                state: "needs-attention",
                error: `Only a part of ${workspace.root} was removed. Finish it with git.`,
              },
            ],
          },
    );
  };

  // Threads and their checkouts

  const check = async (workspaceId: string): Promise<WorkspaceAnswer> => {
    const w = state().workspaces.find((x) => x.id === workspaceId);
    if (!w) return no("This workspace is gone.", "stale");
    if (w.state === "needs-attention") {
      const repository = state().repositories.find(
        (r) => r.id === w.repositoryId,
      );
      const at = locate(w.root);
      const listed =
        repository &&
        (await worktreesOf(repository.commonDir)).some(
          (x) => x.path === w.root,
        );
      if (!listed && !exists(w.root))
        return (
          save({
            workspaces: [{ ...w, state: "removed", error: "Removed." }],
          }) ?? { ok: true }
        );
      if (
        listed &&
        at.kind === "git" &&
        at.root === w.root &&
        !isDirty(await changesIn(w.root))
      )
        return (
          save({
            workspaces: [{ ...w, state: "ready", error: undefined }],
          }) ?? { ok: true }
        );
      return no(w.error ?? `${w.root} still needs attention.`, "busy");
    }
    await engine.observe(workspaceId);
    const now = state().workspaces.find((x) => x.id === workspaceId);
    return !now || now.state === "ready"
      ? { ok: true }
      : no(now.error ?? "It is not available.", "stale");
  };

  const reattach = async (
    request: Extract<WorkspaceCommand, { type: "workspace-reattach" }>,
  ): Promise<WorkspaceAnswer> => {
    const find = () => state().threads.find((t) => t.id === request.threadId);
    const idle = () => {
      const t = find();
      if (!t) return no("The thread no longer exists.", "stale");
      const works = (id: string) =>
        engine.busy(id) ||
        state().threads.some(
          (x) =>
            x.id === id &&
            (x.status === "running" ||
              x.status === "waiting" ||
              x.waitingCheckout),
        );
      return works(t.id) ||
        state().threads.some(
          (x) =>
            x.parentId === t.id &&
            (works(x.id) || x.task?.status === "running"),
        )
        ? no(
            "The thread or one of its subagents still works. Stop it first.",
            "busy",
          )
        : null;
    };
    const busyThread = idle();
    if (busyThread) return busyThread;
    const target = locate(request.root);
    if (target.kind !== "git")
      return no(`${request.root} is not a git checkout.`);
    const old = state().workspaces.find((w) => w.id === find()!.workspaceId);
    const repository = state().repositories.find(
      (r) => r.id === old?.repositoryId,
    );
    // A folder that was gone before habi knew its repository: its project's repository counts.
    const project = state().projects.find((p) => p.id === find()!.projectId);
    const home =
      repository?.commonDir ?? (project && locateGit(project.path)?.commonDir);
    if (home !== target.commonDir) {
      const commit = old?.head ?? old?.baseCommit;
      const isMoved =
        request.moved &&
        repository &&
        !existsSync(repository.commonDir) &&
        commit &&
        (await git(target.root, ["cat-file", "-e", `${commit}^{commit}`]))
          .code === 0;
      if (!isMoved)
        return no(
          request.moved && repository
            ? existsSync(repository.commonDir)
              ? `The repository is still at ${repository.commonDir}.`
              : `${target.root} does not have this thread's last commit, so it is not the moved repository.`
            : `${target.root} is another repository.`,
        );
    }
    const there = await checkoutFor(target, target.root);
    if (isRefusal(there)) return there;
    const entry = entryIn(there.root, request.subdir);
    if ("error" in entry) return no(entry.error, "subfolder");
    const refused = (await agreed(there, request)) ?? idle();
    if (refused) return refused;
    const found = attachmentOf(state(), there.root);
    const busy = blocked(found.workspace);
    if (busy) return busy;
    try {
      engine.commit({
        type: "workspace-put",
        workspaces: [
          {
            ...found.workspace,
            branch: there.branch,
            head: there.head,
            changed: undefined,
          },
        ],
        repositories: [found.repository!],
        attach: [
          {
            threadId: request.threadId,
            workspaceId: found.workspace.id,
            subdir: request.subdir,
            move: true,
          },
        ],
      });
    } catch (error) {
      return no(`habi could not save this: ${messageOf(error)}`, "persistence");
    }
    options.agents
      .find((a) => a.id === find()!.agentId)
      ?.forget(request.threadId); // its session is in the old folder
    return { ok: true };
  };

  const cancel = (id: string): WorkspaceAnswer => {
    const o = operation(id);
    if (!o) return no("habi does not know this operation.", "stale");
    if (operationEnded(o))
      return {
        ok: true,
        operation: o,
        ...(o.stage === "ready" ? { error: "Creation already finished." } : {}),
      };
    const refused = save({ operations: [{ ...o, cancel: true }] }); // saved first: a crash now still knows it
    if (refused) return refused;
    running.get(id)?.stop.abort();
    return accepted(id);
  };

  const retry = (id: string): WorkspaceAnswer => {
    const o = operation(id);
    if (!o) return no("habi does not know this operation.", "stale");
    if (!operationEnded(o)) return { ok: true, operation: o };
    if (o.kind !== "start" || o.stage === "ready" || !o.path)
      return no("This cannot be tried again.");
    const request = JSON.parse(o.intent) as StartRequest;
    const agent = agentError(request.agentId);
    if (agent) return agent;
    const refused = save({
      operations: [
        { ...o, stage: "reserved", cancel: undefined, error: undefined },
      ],
    });
    if (refused) return refused;
    background(id, (signal) => create(id, signal));
    return accepted(id);
  };

  // What an earlier service left

  const reconcile = async () => {
    const unsettled = state().operations.filter(
      (o) =>
        !operationEnded(o) ||
        // Git had finished, but the result could not be saved.
        (o.kind === "start" &&
          o.stage === "needs-attention" &&
          !state().workspaces.some((w) => w.id === o.workspaceId)),
    );
    for (const o of unsettled) {
      try {
        if (o.kind === "start") await finish(o);
        else if (o.kind === "fetch")
          settle(o, {
            stage: "failed",
            error: "habi stopped during the fetch. Fetch again.",
          });
        else if (o.kind === "switch")
          await switched(o, (JSON.parse(o.intent) as { ref: string }).ref);
        else await removed(o);
      } catch (error) {
        settle(o, {
          stage: "needs-attention",
          error: cleanError(messageOf(error)),
        });
      }
    }
  };
  const ready = reconcile();

  const answer = async (cmd: WorkspaceCommand): Promise<WorkspaceAnswer> => {
    switch (cmd.type) {
      case "workspace-discover":
        return discover(cmd.path);
      case "workspace-base": {
        const at = locate(cmd.path);
        if (at.kind !== "git") return no("This is not a repository.");
        const base = await resolveBase(at.root, cmd.base);
        return "error" in base ? no(base.error) : { ok: true, base };
      }
      case "workspace-start":
        return once(cmd, (intent) => start(cmd, intent));
      case "workspace-fetch":
        return once(cmd, (intent) => fetchRemote(cmd, intent));
      case "workspace-switch":
        return once(cmd, (intent) => switchBranch(cmd, intent));
      case "workspace-remove":
        return once(cmd, (intent) => remove(cmd, intent));
      case "workspace-operation": {
        const found = operation(cmd.requestId);
        return found
          ? { ok: true, operation: found }
          : no("habi does not know this operation.", "stale");
      }
      case "workspace-cancel":
        return cancel(cmd.requestId);
      case "workspace-retry":
        return retry(cmd.requestId);
      case "workspace-check":
        return check(cmd.workspaceId);
      case "workspace-accept": {
        const w = state().workspaces.find((x) => x.id === cmd.workspaceId);
        if (w?.changed?.to !== cmd.to)
          return no("The branch changed again. Look at it first.", "stale");
        return (
          save({ workspaces: [{ ...w, changed: undefined }] }) ?? { ok: true }
        );
      }
      case "workspace-reattach":
        return reattach(cmd);
    }
  };

  return {
    ready,
    active: () => running.size > 0 || asked.size > 0,
    async handle(cmd) {
      await ready;
      if (stopping) return no("The habi service is stopping.", "busy");
      try {
        return await answer(cmd);
      } catch (error) {
        return no(cleanError(messageOf(error)) || "Git failed.", "git");
      }
    },
    async stop() {
      stopping = true;
      await ready;
      for (const id of running.keys()) cancel(id);
      await Promise.race([
        Promise.allSettled([...running.values()].map((r) => r.done)),
        Bun.sleep(3000),
      ]);
    },
  };
}

const locateGit = (path: string) => {
  const at = locate(path);
  return at.kind === "git" ? at : undefined;
};
/** Also a link to nothing, and what cannot be read. */
const exists = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
};
