import { useTerminalDimensions } from "@opentui/react";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Button,
  PickList,
  Row,
  TextField,
  useFields,
  useRoom,
  type PickRow,
} from "../components/Form";
import { Pane } from "../components/Pane";
import { RefPicker } from "../components/RefPicker";
import type { ServiceClient } from "../core/service-client";
import { useTheme } from "../hooks/useTheme";
import { clock, shortenMiddle } from "../state/transcript";
import {
  operationEnded,
  type Action,
  type AppState,
  type Thread,
  type Workspace,
  type WorkspaceOperation,
} from "../state/types";
import { textStyle } from "../theme";
import { branchLabel, savedPath, shortRef } from "../workspace/context";
import {
  branchOf,
  defaultBranch,
  freshness,
  shortPath,
  stateOf,
  usersOf,
} from "../workspace/launch";
import { resolveFolder } from "../workspace/projects";
import { isPullUrl, type PullContext } from "../workspace/pulls";
import type { Ref } from "../workspace/refs";
import type {
  CheckoutInfo,
  Discovery,
  WorkspaceCommand,
} from "../workspace/requests";
import { isDirty } from "../workspace/worktree";

// /workspace: the checkout a thread works in, and what git can do with it (docs/workspaces.md). Every change has its
// own review, and the service does it after checking again.

type View =
  | "main"
  | "attach"
  | "attach-review"
  | "moved"
  | "compare"
  | "switch"
  | "switch-review"
  | "remove"
  | "all";
const TITLES: Record<View, string> = {
  main: "Workspace",
  attach: "Choose another worktree",
  "attach-review": "Move this thread",
  moved: "The repository was moved",
  compare: "Comparison base",
  switch: "Switch branch",
  "switch-review": "Switch branch",
  remove: "Remove Habi worktree",
  all: "All workspaces",
};
const BACK: Partial<Record<View, View>> = {
  attach: "main",
  "attach-review": "attach",
  moved: "main",
  compare: "main",
  switch: "main",
  "switch-review": "switch",
  remove: "main",
  all: "main",
};
const works = (t: Thread) =>
  t.status === "running" || t.status === "waiting" || t.waitingCheckout;

export function WorkspaceScreen(props: {
  state: AppState;
  thread?: Thread;
  open?: "compare";
  back: RefObject<(() => boolean) | null>;
  workspace: ServiceClient["workspace"];
  dispatch: (action: Action) => void;
  /** Asks the remote's source control provider for the branch's pull request. */
  pull: (cwd: string) => Promise<PullContext>;
  openUrl: (url: string) => void;
  onShowChanges: () => void;
  inactive: boolean;
}) {
  const theme = useTheme();
  const { width } = useTerminalDimensions();
  const { state } = props;
  const [shownId, setShown] = useState(props.thread?.workspaceId);
  const current = state.workspaces.find((w) => w.id === shownId);
  // Another workspace, picked from the list, is looked at without the thread.
  const thread =
    props.thread?.workspaceId === shownId ? props.thread : undefined;
  const [view, setView] = useState<View>(
    current ? (props.open ?? "main") : "all",
  );
  const [found, setFound] = useState<Discovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [mine, setMine] = useState<string | null>(null); // the operation started here
  const [target, setTarget] = useState<CheckoutInfo | null>(null);
  const [moved, setMoved] = useState(false);
  const [branch, setBranch] = useState<Ref | null>(null);
  const [pr, setPr] = useState<PullContext | null>(null);
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  const reads = useRef(0);
  const active = !props.inactive && !busy;

  const repository = state.repositories.find(
    (r) => r.id === current?.repositoryId,
  );
  const users = state.threads.filter((t) => t.workspaceId === current?.id);
  const go = (to: View) => (setError(null), setView(to));
  props.back.current = () => {
    const to = BACK[view];
    if (!to || (to === "main" && !current)) return false;
    go(to);
    return true;
  };
  useEffect(() => () => void (props.back.current = null), []);

  /** Reads the repository through any checkout of it that is there. */
  const read = async () => {
    const ask = ++reads.current;
    const saved = thread && savedPath(state.projects, thread);
    const paths = current
      ? [
          current.root,
          ...(repository
            ? [
                repository.root,
                ...state.workspaces
                  .filter((w) => w.repositoryId === repository.id)
                  .map((w) => w.root),
              ]
            : saved
              ? [saved]
              : []),
        ]
      : [];
    let last: Discovery | null = null;
    for (const path of new Set(paths)) {
      const answer = await props.workspace({
        type: "workspace-discover",
        path,
      });
      if (!live.current || ask !== reads.current) return;
      last = answer.discovery ?? last;
      if (last?.git === "ok") break;
    }
    setFound(last);
  };
  useEffect(() => {
    setFound(null);
    setPr(null);
    void read();
  }, [shownId]);

  /** Asks the service; what: shown while it works. The answer: it was done or accepted. */
  const ask = async (cmd: WorkspaceCommand, what: string) => {
    setError(null);
    setBusy(what);
    const answer = await props.workspace(cmd);
    if (!live.current) return false;
    setBusy(null);
    if (!answer.ok)
      setError(
        answer.unknown
          ? "The service has not answered. What came of it shows here when it does."
          : (answer.error ?? "It was not done."),
      );
    if ("requestId" in cmd && (answer.ok || answer.unknown))
      setMine(cmd.requestId);
    void read();
    return answer.ok;
  };
  const operation = state.operations.find((o) => o.id === mine);
  const ended = operation && operationEnded(operation);
  useEffect(() => {
    if (!ended) return;
    void read();
    if (operation.stage !== "ready")
      setError(operation.error ?? "It was not done.");
  }, [ended]);

  const here = found?.checkouts.find((c) => c.root === current?.root);
  const seen = here && {
    branch: here.branch,
    head: here.head,
    print: here.changes?.print ?? "",
  };
  const request = () => crypto.randomUUID();
  const compare = thread?.compareRef ?? (found && defaultBranch(found));

  const attachTo = async (c: CheckoutInfo) => {
    if (!thread) return;
    const done = await ask(
      {
        type: "workspace-reattach",
        threadId: thread.id,
        root: c.root,
        ...(moved ? { moved } : {}),
        subdir: c.entry ? "" : (thread.subdir ?? ""),
        seen: { branch: c.branch, head: c.head, print: c.changes?.print ?? "" },
        dirtyOk: true, // the review named these states, and the user chose to go on
        detachedOk: true,
      },
      "Moving the thread…",
    );
    if (!done || !live.current) return;
    setMoved(false);
    setView("main");
  };
  // The thread is in another workspace now: show that one.
  useEffect(() => {
    if (props.thread?.workspaceId) setShown(props.thread.workspaceId);
  }, [props.thread?.workspaceId]);

  const lookUp = async () => {
    if (!current || !thread) return;
    setError(null);
    setBusy("Looking up the pull request…");
    try {
      const pull = await props.pull(current.root);
      if (!live.current) return;
      setPr(pull);
      props.dispatch({
        type: "thread-context",
        threadId: thread.id,
        pull: { number: pull.number, url: pull.url, base: pull.base },
      });
    } catch (e) {
      if (live.current) setError((e as Error).message);
    }
    if (live.current) setBusy(null);
  };

  const git = Boolean(current?.repositoryId);
  const gone = current?.state === "unavailable";
  const running = users.some(works);
  const known = thread?.pull;
  const actions: (PickRow & { run: () => unknown })[] = !current
    ? []
    : [
        ...(operation && !ended
          ? [
              {
                id: "cancel",
                label: `Cancel the ${operation.kind}`,
                note: "git is stopped, and what it left is checked",
                run: () =>
                  ask(
                    { type: "workspace-cancel", requestId: operation.id },
                    "Cancelling…",
                  ),
              },
            ]
          : []),
        ...(current.changed
          ? [
              {
                id: "accept",
                label: `Continue on ${current.changed.to}`,
                note: "another program switched the branch",
                run: () =>
                  ask(
                    {
                      type: "workspace-accept",
                      workspaceId: current.id,
                      to: current.changed!.to,
                    },
                    "Saving…",
                  ),
              },
            ]
          : []),
        ...(current.state !== "ready"
          ? [
              {
                id: "check",
                label: "Check again",
                note: "looks whether the folder is back",
                run: () =>
                  ask(
                    { type: "workspace-check", workspaceId: current.id },
                    "Checking…",
                  ),
              },
            ]
          : []),
        ...(thread
          ? [
              {
                id: "attach",
                label: "Choose another worktree",
                note: "moves this thread; no file moves",
                off: works(thread)
                  ? "The thread works"
                  : found && !found.checkouts.length
                    ? "There is no other one"
                    : undefined,
                run: () => go("attach"),
              },
            ]
          : []),
        ...(thread && gone && git
          ? [
              {
                id: "moved",
                label: "The repository was moved",
                note: "link this thread to its new place",
                run: () => go("moved"),
              },
            ]
          : []),
        ...(git && thread
          ? [
              {
                id: "changes",
                label: "Review changes",
                note: "in the git pane",
                off: gone ? "The folder is not there" : undefined,
                run: props.onShowChanges,
              },
              {
                id: "compare",
                label: "Comparison base",
                note: compare ? refText(compare) : "not chosen yet",
                off: found ? undefined : "Reading…",
                run: () => go("compare"),
              },
            ]
          : []),
        ...(git && found
          ? found.refs.remotes.slice(0, 3).map((remote) => ({
              id: `fetch ${remote}`,
              label: `Fetch ${remote}`,
              note: `cached refs · ${freshness(found, remote)}`,
              off: operation && !ended ? "Git works" : undefined,
              run: () =>
                ask(
                  {
                    type: "workspace-fetch",
                    requestId: request(),
                    path: found.root,
                    remote,
                  },
                  "Asking…",
                ),
            }))
          : []),
        ...(git
          ? [
              {
                id: "switch",
                label: "Switch branch",
                note: "in this checkout, for every thread in it",
                off: gone
                  ? "The folder is not there"
                  : running
                    ? "A turn runs here"
                    : here?.changes && isDirty(here.changes)
                      ? "The checkout has changes"
                      : here?.unfinished
                        ? `A ${here.unfinished} is not finished`
                        : undefined,
                run: () => go("switch"),
              },
            ]
          : []),
        ...(git && thread
          ? [
              ...(known && isPullUrl(known.url)
                ? [
                    {
                      id: "open-pr",
                      label: `Open PR #${known.number}`,
                      note: known.url,
                      run: () => props.openUrl(known.url),
                    },
                  ]
                : []),
              {
                id: "pr",
                label: known
                  ? "Look up the pull request again"
                  : "Look up the pull request",
                note: "asks the source control provider once, with its CLI",
                off: gone
                  ? "The folder is not there"
                  : current.branch === null
                    ? "No branch is checked out"
                    : undefined,
                run: lookUp,
              },
            ]
          : []),
        ...(git
          ? [
              {
                id: "remove",
                label: "Remove Habi worktree",
                note: "the branch stays",
                off:
                  current.owner !== "habi"
                    ? "habi did not make it"
                    : users.length
                      ? `${users.length} thread${users.length > 1 ? "s use" : " uses"} it`
                      : gone
                        ? "The folder is not there"
                        : undefined,
                run: () => go("remove"),
              },
            ]
          : []),
        {
          id: "all",
          label: "All workspaces",
          note: "and git work that did not finish",
          run: () => go("all"),
        },
      ];

  const views: Record<View, () => ReactNode> = {
    main: () => (
      <Context
        workspace={current!}
        here={here}
        reading={!found}
        thread={thread}
        users={users}
        compare={compare ?? undefined}
        pr={pr}
        actions={actions}
        active={active}
        width={width}
        onOff={setError}
      />
    ),
    attach: () => (
      <Worktrees
        found={found}
        currentRoot={current?.root}
        active={active}
        onError={setError}
        onPick={(c) => (setTarget(c), go("attach-review"))}
      />
    ),
    "attach-review": () => (
      <Confirm
        active={active}
        label={
          target?.entry ? "Move to its repository root" : "Move this thread"
        }
        onBack={() => go("attach")}
        onConfirm={() => target && attachTo(target)}
        lines={
          target
            ? [
                target.root,
                `${branchOf(target)} · ${stateOf(target)}${usersOf(target) ? ` · used by ${usersOf(target)}` : ""}`,
                target.entry
                  ? `${target.entry} The thread would work in the repository root.`
                  : thread?.subdir
                    ? `It goes on in ${thread.subdir}.`
                    : "",
                "The conversation stays. The agent starts a new session there and gets the conversation with your next message.",
              ]
            : []
        }
      />
    ),
    moved: () => (
      <Moved
        active={active}
        onError={setError}
        onPick={async (path) => {
          setBusy("Reading the folder…");
          const answer = await props.workspace({
            type: "workspace-discover",
            path,
          });
          if (!live.current) return;
          setBusy(null);
          const c = answer.discovery?.checkouts.find(
            (x) => x.root === answer.discovery!.root,
          );
          if (!c)
            return setError(
              answer.error ??
                answer.discovery?.message ??
                "This is not a checkout.",
            );
          setMoved(true);
          setTarget(c);
          go("attach-review");
        }}
      />
    ),
    compare: () =>
      found ? (
        <RefPicker
          found={found}
          branches={false}
          current={compare ?? undefined}
          active={active}
          workspace={props.workspace}
          onError={setError}
          onBase={(base) => {
            if (thread)
              props.dispatch({
                type: "thread-context",
                threadId: thread.id,
                compareRef: base.ref === "HEAD" ? base.commit : base.ref,
              });
            go("main");
          }}
        />
      ) : (
        <text>Reading git…</text>
      ),
    switch: () =>
      found ? (
        <RefPicker
          found={found}
          branches
          localOnly
          active={active}
          workspace={props.workspace}
          onError={setError}
          onBranch={(ref) => {
            const at = found.checkouts.find((c) => c.branch === ref.ref);
            if (at)
              return setError(
                `${shortRef(ref.ref)} is checked out at ${at.root}.`,
              );
            setBranch(ref);
            go("switch-review");
          }}
        />
      ) : (
        <text>Reading git…</text>
      ),
    "switch-review": () => (
      <Confirm
        active={active}
        label="Switch this checkout"
        onBack={() => go("switch")}
        onConfirm={async () => {
          if (!branch || !seen || !current) return;
          await ask(
            {
              type: "workspace-switch",
              requestId: request(),
              workspaceId: current.id,
              ref: branch.ref,
              seen,
            },
            "Asking…",
          );
          setView("main");
        }}
        lines={[
          current?.root ?? "",
          `${here ? branchOf(here) : "?"} → ${branch ? shortRef(branch.ref) : ""}`,
          `${users.length ? `Changes the files under: ${titles(users)}.` : "No thread uses it."}`,
          "Nothing is forced: git refuses when a file of yours would be replaced. Repository hooks do not run.",
        ]}
      />
    ),
    remove: () => (
      <Confirm
        active={active && Boolean(seen)}
        label="Remove this folder"
        danger
        onBack={() => go("main")}
        onConfirm={async () => {
          if (!seen || !current) return;
          await ask(
            {
              type: "workspace-remove",
              requestId: request(),
              workspaceId: current.id,
              seen,
            },
            "Checking…",
          );
          setView("main");
        }}
        lines={[
          current?.root ?? "",
          `${here ? `${branchOf(here)} · ${stateOf(here)}` : "Reading…"}`,
          `The branch and its commits stay.${users.length ? ` In use by: ${titles(users)}.` : " No thread uses it."}`,
          "habi refuses while it has changed, new or ignored files, is locked, or is in use.",
        ]}
      />
    ),
    all: () => (
      <All
        state={state}
        active={active}
        onOpen={(w) => (setShown(w.id), setMine(null), go("main"))}
        onRetry={(o) =>
          ask({ type: "workspace-retry", requestId: o.id }, "Asking…")
        }
        onCancel={(o) =>
          ask({ type: "workspace-cancel", requestId: o.id }, "Cancelling…")
        }
      />
    ),
  };
  const running_ = operation && !ended ? operation : undefined;
  return (
    <Pane title={TITLES[view]} flexGrow={1} focused={!props.inactive}>
      <box
        key={`${view} ${shownId}`}
        flexDirection="column"
        flexGrow={1}
        overflow="hidden"
      >
        {views[view]()}
      </box>
      {busy || running_ ? (
        <text flexShrink={0} attributes={textStyle.muted}>
          {busy ?? `git works: ${running_!.kind} (${running_!.stage})`}
        </text>
      ) : (
        error && (
          <text flexShrink={0} fg={theme.status.error}>
            Error: {error}
          </text>
        )
      )}
      <text flexShrink={0} attributes={textStyle.muted}>
        {view === "moved" ||
        view === "attach-review" ||
        view === "remove" ||
        view === "switch-review"
          ? "Tab next · Enter activate · Esc back"
          : "↑↓ choose · Enter accept · Esc back"}
      </text>
    </Pane>
  );
}

const refText = (ref: string) =>
  /^[0-9a-f]{40,}$/.test(ref) ? ref.slice(0, 7) : shortRef(ref);
const titles = (threads: Thread[]) =>
  threads
    .slice(0, 4)
    .map((t) => `"${t.title}"`)
    .join(", ") + (threads.length > 4 ? ` and ${threads.length - 4} more` : "");

function Context(props: {
  workspace: Workspace;
  here?: CheckoutInfo;
  reading: boolean;
  thread?: Thread;
  users: Thread[];
  compare?: string;
  pr: PullContext | null;
  actions: (PickRow & { run: () => unknown })[];
  active: boolean;
  width: number;
  onOff: (why: string) => void;
}) {
  const theme = useTheme();
  const { workspace: w, here, actions, thread } = props;
  const [at, setAt] = useState(actions[0]?.id);
  const fit = (text: string) => shortenMiddle(text, props.width - 20);
  const changes = here?.changes;
  const git = Boolean(w.repositoryId);
  const rows: [string, string][] = [
    ["Path", fit(shortPath(w.root))],
    ...(thread?.subdir
      ? ([["Subfolder", thread.subdir]] as [string, string][])
      : []),
    [
      "Kind",
      w.kind === "folder"
        ? "Folder without git"
        : `${w.kind === "primary" ? "Main checkout" : "Worktree"} · ${w.owner === "habi" ? "made by habi" : "not made by habi"}`,
    ],
    ...(git
      ? ([
          [
            "Branch",
            here
              ? `${branchOf(here)}${here.unfinished ? ` · a ${here.unfinished} is not finished` : ""}`
              : `${branchLabel(w)} (when last seen)`,
          ],
          [
            "Changes",
            here ? stateOf(here) : props.reading ? "reading…" : "unknown",
          ],
          [
            "Upstream",
            !here
              ? "unknown"
              : changes?.upstream
                ? `${changes.upstream} · ${
                    changes.ahead === undefined
                      ? "ahead and behind unknown"
                      : `${changes.ahead} ahead, ${changes.behind} behind`
                  } [cached]`
                : changes
                  ? "none"
                  : "unknown",
          ],
          [
            "Compare with",
            props.compare ? refText(props.compare) : "not chosen yet",
          ],
          ...(w.baseRef
            ? [
                [
                  "Made from",
                  `${refText(w.baseRef)} · ${w.baseCommit?.slice(0, 7)}`,
                ],
              ]
            : []),
          ...(props.pr
            ? [
                [
                  "Pull request",
                  fit(
                    `#${props.pr.number} ${props.pr.state} into ${props.pr.base} · ${props.pr.checks || "no checks"} · ${props.pr.title}`,
                  ),
                ],
              ]
            : thread?.pull
              ? [
                  [
                    "Pull request",
                    `#${thread.pull.number} into ${thread.pull.base}`,
                  ],
                ]
              : []),
        ] as [string, string][])
      : []),
    ["Threads", props.users.length ? fit(titles(props.users)) : "none"],
  ];
  const warning =
    w.state !== "ready"
      ? (w.error ?? `This workspace is ${w.state}.`)
      : w.changed
        ? `Workspace branch changed externally: ${w.changed.from} → ${w.changed.to}. The next message waits for you to continue.`
        : null;
  const room = useRoom(rows.length + 1 + (warning ? 3 : 0));
  return (
    <>
      {rows.map(([label, value]) => (
        <Row key={label} label={label}>
          {value}
        </Row>
      ))}
      {warning && (
        <text marginTop={1} flexShrink={0} fg={theme.status.warning}>
          {warning}
        </text>
      )}
      <box height={1} flexShrink={0} />
      <PickList
        rows={actions}
        at={actions.some((a) => a.id === at) ? at : actions[0]?.id}
        room={room}
        focused={props.active}
        onMove={setAt}
        onPick={(row) => {
          const action = actions.find((a) => a.id === row.id)!;
          if (action.off) props.onOff(`${action.label}: ${action.off}.`);
          else void action.run();
        }}
      />
    </>
  );
}

function Worktrees(props: {
  found: Discovery | null;
  currentRoot?: string;
  active: boolean;
  onPick: (c: CheckoutInfo) => void;
  onError: (error: string) => void;
}) {
  const { width } = useTerminalDimensions();
  const list = props.found?.checkouts ?? [];
  const [at, setAt] = useState<string>();
  const room = useRoom(3);
  if (!props.found) return <text>Reading git…</text>;
  const rows = list.map((c) => ({
    id: c.root,
    label: `${branchOf(c)}${c.kind === "primary" ? " (main checkout)" : ""}`,
    note: `${stateOf(c)}${usersOf(c) ? ` · ${usersOf(c)}` : ""} · ${shortenMiddle(shortPath(c.root), Math.floor(width / 2))}`,
    off: c.root === props.currentRoot ? "This is the thread's own" : c.unusable,
  }));
  const row = rows.find((r) => r.id === at) ?? rows.find((r) => !r.off);
  return (
    <>
      <PickList
        rows={rows}
        at={row?.id}
        room={room}
        focused={props.active}
        empty="Git lists no worktree of this repository."
        onMove={setAt}
        onPick={(r) =>
          r.off
            ? props.onError(`${r.id}: ${r.off}`)
            : props.onPick(list.find((c) => c.root === r.id)!)
        }
      />
      {row && (
        <text marginTop={1} flexShrink={0} attributes={textStyle.muted}>
          {row.id}
        </text>
      )}
    </>
  );
}

function Moved(props: {
  active: boolean;
  onPick: (path: string) => void;
  onError: (error: string) => void;
}) {
  const [text, setText] = useState("~/");
  return (
    <>
      <text>
        Type the folder it is in now. habi checks that it holds this thread's
        last commit. Git files of the repository are not changed.
      </text>
      <box height={1} flexShrink={0} />
      <Row label="New folder">
        <TextField
          value={text}
          focused={props.active}
          onFocus={() => {}}
          onChange={setText}
          onEnter={(value) => {
            const folder = resolveFolder(value);
            if ("error" in folder) props.onError(folder.error);
            else props.onPick(folder.path);
          }}
        />
      </Row>
    </>
  );
}

/** What will happen, in full, and one button that does it. Back is chosen first when files go. */
function Confirm(props: {
  lines: string[];
  label: string;
  danger?: boolean;
  active: boolean;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const [field, setField] = useFields(["do", "back"], {
    active: props.active,
    arrows: true,
    first: props.danger ? "back" : "do",
  });
  return (
    <>
      {props.lines.filter(Boolean).map((line) => (
        <text key={line} flexShrink={0} marginBottom={1}>
          {line}
        </text>
      ))}
      <box flexDirection="row" flexShrink={0} gap={2}>
        <Button
          label={props.label}
          steady
          focused={props.active && field === "do"}
          onFocus={() => setField("do")}
          onPress={props.onConfirm}
        />
        <Button
          label="Back"
          steady
          focused={props.active && field === "back"}
          onFocus={() => setField("back")}
          onPress={props.onBack}
        />
      </box>
    </>
  );
}

function All(props: {
  state: AppState;
  active: boolean;
  onOpen: (w: Workspace) => void;
  onRetry: (o: WorkspaceOperation) => void;
  onCancel: (o: WorkspaceOperation) => void;
}) {
  const { width } = useTerminalDimensions();
  const { state } = props;
  // Unfinished, or ended with something that is still there and has no workspace of its own.
  const open = state.operations.filter(
    (o) =>
      !operationEnded(o) ||
      o.stage === "needs-attention" ||
      ((o.stage === "failed" || o.stage === "cancelled") &&
        (o.left?.branch || o.left?.worktree) &&
        !state.workspaces.some((w) => w.id === o.workspaceId)),
  );
  const list = state.workspaces.filter((w) => w.state !== "removed");
  const rows: PickRow[] = [
    ...open.map((o) => ({
      id: `op ${o.id}`,
      group: "Git work to look at",
      label: `${o.kind} ${o.branch ? shortRef(o.branch) : ""}`.trim(),
      note: `${o.stage}, ${clock(Date.now() - o.at)} ago`,
    })),
    ...list.map((w) => {
      const users = state.threads.filter((t) => t.workspaceId === w.id).length;
      return {
        id: w.id,
        group: "Workspaces",
        label: branchLabel(w) || "folder",
        note: `${w.state === "ready" ? "" : `${w.state} · `}${users} thread${users === 1 ? "" : "s"}${w.owner === "habi" ? " · made by habi" : ""} · ${shortenMiddle(shortPath(w.root), Math.floor(width / 2) - (w.owner === "habi" ? 15 : 0))}`,
      };
    }),
  ];
  const [at, setAt] = useState(rows[0]?.id);
  const row = rows.find((r) => r.id === at) ?? rows[0];
  const room = useRoom(6);
  const o = open.find((x) => `op ${x.id}` === row?.id);
  const canRetry =
    o && operationEnded(o) && o.kind === "start" && Boolean(o.path);
  return (
    <>
      <PickList
        rows={rows}
        at={row?.id}
        room={room}
        focused={props.active}
        empty="No workspace yet. Every thread gets one when it starts."
        onMove={setAt}
        onPick={(r) => {
          const w = list.find((x) => x.id === r.id);
          if (w) return props.onOpen(w);
          if (!o) return;
          if (canRetry) props.onRetry(o);
          else if (!operationEnded(o)) props.onCancel(o);
        }}
      />
      {row && (
        <text marginTop={1} flexShrink={0} attributes={textStyle.muted}>
          {o
            ? [
                o.path,
                o.error,
                canRetry
                  ? "Enter: check what is there and go on."
                  : operationEnded(o)
                    ? ""
                    : "Enter: cancel.",
              ]
                .filter(Boolean)
                .join("\n")
            : list.find((w) => w.id === row.id)?.root}
        </text>
      )}
    </>
  );
}
