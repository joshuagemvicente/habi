import type { ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { homedir } from "node:os";
import { basename } from "node:path";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { AgentId } from "../agents/types";
import { Clickable } from "../components/Clickable";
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
import type { ServiceClient } from "../core/service-client";
import { useTheme } from "../hooks/useTheme";
import { shortenMiddle } from "../state/transcript";
import {
  operationEnded,
  type Project,
  type WorkspaceOperation,
} from "../state/types";
import { textStyle } from "../theme";
import { shortRef } from "../workspace/context";
import {
  branchOf,
  checkoutOf,
  compareWith,
  defaultBranch,
  freshness,
  inFolder,
  missing,
  needsDetachedOk,
  needsDirtyOk,
  newLaunch,
  refreshed,
  startRequest,
  stateOf,
  usedAt,
  usersOf,
  type Launch,
  type LaunchView,
} from "../workspace/launch";
import { listFolders, resolveFolder } from "../workspace/projects";
import type { Discovery, WorkspaceAnswer } from "../workspace/requests";

// New Thread in four steps: Where, Workspace, Agent, Review (docs/workspaces.md). Nothing is made, switched or
// started before Start in the last one, and the service does that; this screen only asks.

export type InstallableAgent = {
  id: AgentId;
  label: string;
  binary: string;
  docsUrl?: string;
};
export type AgentChoice = {
  id: AgentId;
  label: string;
  off?: "Off in Settings" | "Not installed";
};

const STEPS: Record<LaunchView, [number, string]> = {
  where: [1, "Where"],
  mode: [2, "Workspace"],
  existing: [2, "Workspace"],
  new: [2, "Workspace"],
  ref: [2, "Workspace"],
  subdir: [2, "Workspace"],
  agent: [3, "Agent"],
  review: [4, "Review"],
  details: [4, "Review"],
  progress: [4, "Review"],
};
const short = (path: string) => path.replace(homedir(), "~");

export function NewThreadScreen(props: {
  /** The choices, kept by the app: a visit to the settings does not lose them. */
  launch: RefObject<Launch | null>;
  /** Set to what Esc does here; false: nothing, so the app closes the screen. */
  back: RefObject<(() => boolean) | null>;
  projects: Project[];
  agents: AgentChoice[];
  defaultAgent: AgentId;
  groupId: string | null;
  operations: WorkspaceOperation[];
  threadIds: string[];
  workspace: ServiceClient["workspace"];
  /** The thread this screen waited for is there. */
  onReady: (threadId: string, note?: string) => void;
  /** Missing agents that can be installed in-app when no installed agent is available. */
  installable?: InstallableAgent[];
  /** True when at least one agent is installed, but all of them are switched off in settings. */
  allOff?: boolean;
  /** True while a modal overlay (e.g. InstallAgentDialog) is open above this screen. */
  inactive?: boolean;
  onInstallAgent?: (agentId: AgentId) => void;
  onOpenSettings?: () => void;
}) {
  const theme = useTheme();
  const { width } = useTerminalDimensions();
  const active = !props.inactive;
  const [l, setLaunch] = useState(() => props.launch.current ?? newLaunch());
  const set = (change: Partial<Launch>) =>
    setLaunch((now) => ({ ...now, ...change }));
  useLayoutEffect(() => void (props.launch.current = l), [l]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // what the service is asked now
  const [unknown, setUnknown] = useState(false); // Start was sent, and no answer came
  const [fetching, setFetching] = useState<string | null>(null); // its request id
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  const asked = useRef(0); // a late answer to an earlier question changes nothing
  const { found, view } = l;

  const usable = props.agents.filter((a) => !a.off);
  const proposed =
    usable.find((a) => a.id === props.defaultAgent) ?? usable[0] ?? null;
  const agent = usable.find((a) => a.id === l.agentId) ?? proposed;

  const go = (to: LaunchView, change: Partial<Launch> = {}) => {
    setError(null);
    set({ ...change, view: to });
  };
  const discover = async (path: string, what = "Reading the folder…") => {
    const mine = ++asked.current;
    setBusy(what);
    const answer = await props.workspace({ type: "workspace-discover", path });
    if (!live.current || mine !== asked.current) return null;
    setBusy(null);
    if (!answer.discovery) setError(answer.error ?? "The folder is not read.");
    return answer.discovery ?? null;
  };
  const choose = async (path: string) => {
    setError(null);
    const d = await discover(path);
    if (!d) return;
    const last = props.projects.find(
      (p) => p.path === path || p.path === d.path,
    )?.launch;
    setLaunch((now) => inFolder(now, d, last?.mode));
  };
  /** Reads the folder again and keeps the choices. */
  const refresh = async (to?: LaunchView) => {
    if (!found) return;
    const d = await discover(found.path);
    if (d) setLaunch((now) => ({ ...refreshed(now, d), view: to ?? now.view }));
  };

  const operation = props.operations.find((o) => o.id === l.requestId);
  const ready =
    operation?.stage === "ready" && props.threadIds.includes(l.threadId);
  useEffect(() => {
    if (ready && view === "progress")
      props.onReady(l.threadId, operation?.error);
  }, [ready, view]);

  const take = async (answer: WorkspaceAnswer & { unknown?: boolean }) => {
    if (!live.current) return;
    setUnknown(Boolean(answer.unknown));
    if (answer.ok || answer.unknown) return;
    const { code } = answer;
    // Back to where it can be put right, with everything chosen still there.
    if (code === "agent") set({ view: "agent" });
    else if (code === "subfolder") set({ view: "subdir" });
    else if (
      code === "collision" ||
      code === "branch-in-use" ||
      code === "invalid"
    )
      set({ view: l.mode === "new" ? "new" : "review" });
    else if (code !== "conflict") await refresh("review");
    setLaunch((now) => ({
      ...now,
      view: now.view === "progress" ? "review" : now.view,
      requestId: crypto.randomUUID(),
    }));
    setError(answer.error ?? "The thread could not be started.");
  };
  const start = () => {
    if (!agent) return;
    go("progress");
    void props.workspace(startRequest(l, agent.id, props.groupId)).then(take);
  };

  const fetched = props.operations.find((o) => o.id === fetching);
  const fetchDone = fetched && operationEnded(fetched);
  useEffect(() => {
    if (!fetchDone) return;
    setFetching(null);
    if (fetched.stage === "ready") void refresh();
    else setError(fetched.error ?? "Fetch failed.");
  }, [fetchDone]);
  const fetchRemote = async (remote: string) => {
    if (fetching)
      return void props.workspace({
        type: "workspace-cancel",
        requestId: fetching,
      });
    const requestId = crypto.randomUUID();
    setError(null);
    setFetching(requestId);
    const answer = await props.workspace({
      type: "workspace-fetch",
      requestId,
      path: found!.path,
      remote,
    });
    if (!live.current || answer.ok || answer.unknown) return;
    setFetching(null);
    setError(answer.error ?? "Fetch failed.");
  };

  const chosenIn: LaunchView =
    l.mode === "current" ? "mode" : l.mode === "existing" ? "existing" : "new";
  const before: Partial<Record<LaunchView, LaunchView>> = {
    mode: "where",
    existing: "mode",
    new: "mode",
    ref: "new",
    subdir: chosenIn,
    agent: chosenIn,
    review: "agent",
    details: "review",
  };
  props.back.current = () => {
    asked.current++; // whatever is still asked was for the step that is left
    setBusy(null);
    const to = before[view];
    if (to) go(to);
    return Boolean(to);
  };
  useEffect(() => () => void (props.back.current = null), []);

  if (!usable.length && (props.allOff || props.installable?.length))
    return (
      <NoAgents
        installable={props.installable ?? []}
        allOff={props.allOff}
        active={active}
        onInstallAgent={props.onInstallAgent}
        onOpenSettings={props.onOpenSettings}
      />
    );

  const [step, name] = STEPS[view];
  const views: Record<LaunchView, () => ReactNode> = {
    where: () => (
      <Where
        text={l.text}
        projects={props.projects}
        active={active && !busy}
        onText={(text) => (setError(null), set({ text }))}
        onError={setError}
        onChoose={choose}
      />
    ),
    mode: () => (
      <Mode
        l={l}
        active={active && !busy}
        onPick={(mode) =>
          mode === "current"
            ? go("agent", { mode, subdir: found!.subdir, ...unagreed })
            : go(mode, { mode, ...unagreed })
        }
      />
    ),
    existing: () => (
      <Existing
        l={l}
        active={active && !busy}
        onError={setError}
        onPick={(root, entry) =>
          go(entry ? "subdir" : "agent", {
            root,
            subdir: found!.subdir,
            ...unagreed,
          })
        }
      />
    ),
    new: () => (
      <NewWorktree
        l={l}
        active={active && !busy}
        fetching={Boolean(fetching)}
        onChange={(change) => (setError(null), set({ ...change, ...unagreed }))}
        onPickRef={() => go("ref")}
        onFetch={fetchRemote}
        onUseWorktree={(root) => go("agent", { mode: "existing", root })}
        onError={setError}
        onNext={() => go("agent")}
      />
    ),
    ref: () => (
      <PickRef
        l={l}
        active={active && !busy}
        workspace={props.workspace}
        onError={setError}
        onBase={(base) => go("new", { base })}
        onBranch={(branch) =>
          go("new", {
            branch,
            localName: branch.remote
              ? shortRef(branch.ref).slice(branch.remote.length + 1)
              : "",
            track: true,
          })
        }
      />
    ),
    subdir: () => (
      <Subdir
        l={l}
        active={active && !busy}
        onPick={(subdir) => go("agent", { subdir })}
      />
    ),
    agent: () => (
      <Agents
        agents={props.agents}
        chosen={agent?.id}
        defaultAgent={props.defaultAgent}
        active={active && !busy}
        onPick={(a) =>
          a.off === "Not installed"
            ? props.onInstallAgent?.(a.id)
            : a.off
              ? props.onOpenSettings?.()
              : go("review", { agentId: a.id })
        }
      />
    ),
    review: () => (
      <Review
        l={l}
        agent={agent?.label ?? "none"}
        active={active && !busy}
        width={width}
        onChange={set}
        onStart={start}
        onDetails={() => go("details")}
        onBack={() => go("agent")}
      />
    ),
    details: () => (
      <Details l={l} agent={agent?.label ?? "none"} active={active} />
    ),
    progress: () => (
      <Progress
        operation={operation}
        unknown={unknown}
        active={active}
        onAsk={async (type) => {
          const answer = await props.workspace({
            type,
            requestId: l.requestId,
          });
          if (!live.current) return;
          if (answer.unknown) return;
          setUnknown(false);
          // The service does not know it, so nothing was made: the same request can go again.
          if (!answer.ok && type === "workspace-operation" && !operation)
            return start();
          setError(answer.ok ? null : (answer.error ?? null));
        }}
        onChange={() => (setError(null), void refresh("review"))}
      />
    ),
  };
  return (
    <Pane
      title={`New thread · Step ${step}/4: ${name}`}
      flexGrow={1}
      focused={active}
    >
      <box key={view} flexDirection="column" flexGrow={1} overflow="hidden">
        {views[view]()}
      </box>
      {busy ? (
        <text flexShrink={0} attributes={textStyle.muted}>
          {busy}
        </text>
      ) : (
        error && (
          <text flexShrink={0} fg={theme.status.error}>
            Error: {error}
          </text>
        )
      )}
      <text flexShrink={0} attributes={textStyle.muted}>
        {HINTS[view]}
      </text>
    </Pane>
  );
}

const unagreed = { dirtyOk: false, detachedOk: false };
const form = "Tab next · Shift+Tab previous · Enter activate · Esc back";
const HINTS: Record<LaunchView, string> = {
  where: "↑↓ folder · → go in · Enter open · Tab next · Esc back",
  mode: "↑↓ choose · Enter accept · Esc back",
  existing: "↑↓ choose · Enter use this worktree · Esc back",
  new: form,
  ref: "Type to filter · ↑↓ choose · Enter accept · Esc back",
  subdir: form,
  agent: "↑↓ choose · Enter accept · Esc back",
  review: form,
  details: "↑↓ scroll · Esc back",
  progress: "Tab next · Enter activate · Esc leave: the work goes on",
};

// 1. Where: any folder reached by path from ~/, or a known project

function Where(props: {
  text: string;
  projects: Project[];
  active: boolean;
  onText: (text: string) => void;
  onError: (error: string) => void;
  onChoose: (path: string) => void;
}) {
  const theme = useTheme();
  const { text, projects } = props;
  const [field, setField] = useFields(
    projects.length ? ["path", "list"] : ["path"],
    { active: props.active },
  );
  const [highlight, setHighlight] = useState(-1); // -1 = none: Enter opens the typed path itself
  const [project, setProject] = useState(projects[0]?.id);
  // PERF: reads the folder on every keystroke; fine for one folder, capped at 200 entries.
  const folders = useMemo(() => listFolders(text), [text]);
  const base = text.slice(0, text.lastIndexOf("/") + 1); // the typed folder, kept as typed (~ stays ~)
  const projectRows = Math.min(projects.length, 5);
  const room = useRoom(8 + (projectRows ? projectRows + 1 : 0));

  const edit = (value: string) => (props.onText(value), setHighlight(-1));
  const enter = (name: string) => edit(`${base}${name}/`);
  const open = (value: string) => {
    const result = resolveFolder(value);
    if ("error" in result) return props.onError(result.error);
    props.onChoose(result.path);
  };
  useKeyboard((key) => {
    if (!props.active || field !== "path") return;
    if (key.name === "down") {
      key.preventDefault();
      setHighlight((h) => Math.min(h + 1, folders.length - 1));
    } else if (key.name === "up") {
      key.preventDefault();
      setHighlight((h) => Math.max(h - 1, -1));
    } else if (key.name === "right" && highlight >= 0) {
      key.preventDefault(); // without a highlight, → moves the text cursor as usual
      enter(folders[highlight]!);
    }
  });
  const first = Math.max(
    0,
    Math.min(highlight - room + 1, folders.length - room),
  );
  return (
    <>
      <text attributes={textStyle.muted}>
        Choose the folder this thread works in.
      </text>
      <text
        marginTop={1}
        fg={field === "path" ? theme.text.accent : theme.text.muted}
      >
        Open folder
      </text>
      <box
        border
        borderStyle={field === "path" ? "heavy" : "rounded"}
        borderColor={
          field === "path" ? theme.border.focused : theme.border.default
        }
        height={3}
        flexShrink={0}
        onMouseDown={() => setField("path")}
      >
        <input
          value={text}
          focused={field === "path" && props.active}
          onInput={edit}
          // The input's own value, not `text`: a paste then Enter can arrive before the next render.
          onSubmit={(value) =>
            open(highlight >= 0 ? `${base}${folders[highlight]}` : `${value}`)
          }
        />
      </box>
      <box
        flexGrow={1}
        flexDirection="column"
        overflow="hidden"
        // Not a scrollbox: the window follows the highlight, so the wheel moves the highlight like ↑↓.
        onMouseScroll={(e) => {
          const step =
            e.scroll?.direction === "up"
              ? -1
              : e.scroll?.direction === "down"
                ? 1
                : 0; // a sideways wheel does nothing
          if (step)
            setHighlight((h) =>
              Math.min(folders.length - 1, Math.max(0, h + step)),
            );
        }}
      >
        {folders.length === 0 && (
          <text attributes={textStyle.muted}> no folders here</text>
        )}
        {folders.slice(first, first + room).map((name, i) => {
          const index = first + i;
          const on = index === highlight;
          const lit = on && field === "path";
          return (
            <Clickable
              key={name}
              flexShrink={0}
              backgroundColor={
                lit ? theme.text.accent : on ? theme.bg.overlay : undefined
              }
              // First click highlights a folder, a click on the highlighted one opens it.
              onClick={() => (
                setField("path"),
                on ? open(`${base}${name}`) : setHighlight(index)
              )}
            >
              <text
                fg={lit ? theme.bg.base : undefined}
                attributes={field === "path" ? undefined : textStyle.muted}
              >{` ${name}/`}</text>
            </Clickable>
          );
        })}
        {folders.length > room && (
          <text attributes={textStyle.muted}>
            {` ${folders.length} folders, ↑↓ to see more`}
          </text>
        )}
      </box>
      {projects.length > 0 && (
        <>
          <text
            flexShrink={0}
            fg={field === "list" ? theme.text.accent : theme.text.muted}
          >
            Projects
          </text>
          <PickList
            rows={projects.map((p) => ({
              id: p.id,
              label: p.name,
              note: short(p.path), // two projects can have one name
            }))}
            at={project}
            room={projectRows}
            focused={field === "list" && props.active}
            onMove={(id) => (setField("list"), setProject(id))}
            onPick={(row) =>
              props.onChoose(projects.find((p) => p.id === row.id)!.path)
            }
          />
        </>
      )}
    </>
  );
}

// 2. Workspace: which files the thread gets

function Mode(props: {
  l: Launch;
  active: boolean;
  onPick: (mode: Launch["mode"]) => void;
}) {
  const { l } = props;
  const found = l.found!;
  const { width } = useTerminalDimensions();
  const [at, setAt] = useState<string>(l.mode);
  const git = found.git === "ok";
  const here = found.checkouts.find((c) => c.root === found.root);
  const others = found.checkouts.filter((c) => c !== here);
  const rows: PickRow[] = [
    {
      id: "current",
      label: git ? "Current checkout" : "Current folder",
      note: git ? "these files, on this branch" : "this folder",
      off:
        here?.unusable ?? (found.git === "bare" ? "No files here" : undefined),
    },
    ...(git
      ? [
          {
            id: "existing",
            label: "Existing worktree",
            note: `${others.length} other${others.length === 1 ? "" : "s"}`,
            off: others.length ? undefined : "This repository has no other one",
          },
          {
            id: "new",
            label: "New worktree",
            note: "separate files on a branch of its own; for parallel edits",
            off: found.noNew,
          },
        ]
      : []),
  ];
  const row = rows.find((r) => r.id === at) ?? rows[0]!;
  return (
    <>
      <Row label="Folder">{shortenMiddle(short(found.path), width - 20)}</Row>
      {here && (
        <>
          <Row label="Checkout">
            {shortenMiddle(
              `${short(here.root)}${here.kind === "linked" ? " (a linked worktree)" : ""}`,
              width - 20,
            )}
          </Row>
          <Row label="Branch">{`${branchOf(here)} · ${stateOf(here)}`}</Row>
          <Row label="In use by">{usersOf(here) || "no thread"}</Row>
        </>
      )}
      <box height={1} flexShrink={0} />
      <PickList
        rows={rows}
        at={row.id}
        room={3}
        focused={props.active}
        onMove={setAt}
        onPick={(r) => !r.off && props.onPick(r.id as Launch["mode"])}
      />
      <text marginTop={1} attributes={textStyle.muted}>
        {found.message ??
          (row.id === "new"
            ? "Git refs and external services are shared with the repository."
            : row.id === "existing"
              ? "Selecting one makes nothing and switches nothing."
              : "Shared checkout. This thread uses these files and this branch.")}
      </text>
      {here?.unfinished && (
        <text attributes={textStyle.muted}>
          {`A ${here.unfinished} is not finished here: no thread can start in it until it is.`}
        </text>
      )}
    </>
  );
}

function Existing(props: {
  l: Launch;
  active: boolean;
  onPick: (root: string, entryMissing: boolean) => void;
  onError: (error: string) => void;
}) {
  const { width } = useTerminalDimensions();
  const found = props.l.found!;
  const room = useRoom(6);
  const [at, setAt] = useState(
    props.l.root ??
      found.checkouts.find((c) => c.root !== found.root && !c.unusable)?.root,
  );
  const picked = found.checkouts.find((c) => c.root === at);
  return (
    <>
      <text attributes={textStyle.muted}>
        Worktrees of this repository. The thread shares the one you choose.
      </text>
      <box height={1} flexShrink={0} />
      <PickList
        rows={found.checkouts.map((c) => ({
          id: c.root,
          label: `${branchOf(c)}${c.kind === "primary" ? " (main checkout)" : ""}`,
          note: `${stateOf(c)}${usersOf(c) ? ` · ${usersOf(c)}` : ""} · ${shortenMiddle(short(c.root), Math.floor(width / 2))}`,
          off: c.unusable,
        }))}
        at={at}
        room={room - 2}
        focused={props.active}
        onMove={setAt}
        onPick={(row) =>
          row.off
            ? props.onError(`${row.id} cannot be used. ${row.off}`)
            : props.onPick(row.id, Boolean(picked?.entry))
        }
      />
      {picked && (
        <text marginTop={1} flexShrink={0} attributes={textStyle.muted}>
          {[picked.root, picked.unusable ?? picked.entry]
            .filter(Boolean)
            .join("\n")}
        </text>
      )}
    </>
  );
}

function NewWorktree(props: {
  l: Launch;
  active: boolean;
  fetching: boolean;
  onChange: (change: Partial<Launch>) => void;
  onPickRef: () => void;
  onFetch: (remote: string) => void;
  onUseWorktree: (root: string) => void;
  onNext: () => void;
  onError: (error: string) => void;
}) {
  const theme = useTheme();
  const { width } = useTerminalDimensions();
  const { l } = props;
  const found = l.found!;
  const used = usedAt(l);
  const remotes = found.refs.remotes.slice(0, 3); // shortcut: three Fetch buttons; a list when someone needs a fourth remote
  const [field, setField] = useFields(
    [
      "kind",
      "ref",
      ...(l.use ? (l.branch?.remote ? ["local", "track"] : []) : ["name"]),
      ...(used ? ["use", "from"] : []),
      ...remotes.map((r) => `fetch ${r}`),
      "next",
    ],
    { active: props.active, arrows: true, first: "ref" },
  );
  const on = (name: string) => props.active && field === name;
  const next = () => {
    const why = missing(l);
    if (why) return props.onError(why);
    props.onNext();
  };
  const button = (name: string, label: string, onPress: () => void) => (
    <Button
      key={name}
      label={label}
      focused={on(name)}
      onFocus={() => setField(name)}
      onPress={onPress}
    />
  );
  const picked = l.use ? l.branch : l.base;
  const remote = l.use
    ? l.branch?.remote
    : found.refs.refs.find((r) => r.ref === l.base?.ref)?.remote;
  return (
    <>
      <Row label="Branch">
        {button("kind", l.use ? "Use existing" : "Create new", () =>
          props.onChange({ use: !l.use }),
        )}
      </Row>
      <Row label={l.use ? "Which one" : "Base"}>
        {button(
          "ref",
          picked
            ? `${shortenMiddle(shortRef(picked.ref), width - 44)}${remote ? " [cached]" : ""} · ${picked.commit.slice(0, 7)}`
            : "Choose…",
          props.onPickRef,
        )}
      </Row>
      {!l.use && l.base && l.base.ref === found.base?.ref && (
        <Row label="">
          <text
            attributes={textStyle.muted}
          >{`proposed: ${found.base.why}`}</text>
        </Row>
      )}
      {!l.use && (
        <Row label="New name">
          <TextField
            value={l.name}
            focused={on("name")}
            onFocus={() => setField("name")}
            onChange={(name) => props.onChange({ name })}
            onEnter={() => setField("next")}
          />
        </Row>
      )}
      {l.use && l.branch?.remote && (
        <>
          <Row label="Local name">
            <TextField
              value={l.localName}
              focused={on("local")}
              onFocus={() => setField("local")}
              onChange={(localName) => props.onChange({ localName })}
              onEnter={() => setField("next")}
            />
          </Row>
          <Row label={`Track`}>
            {button(
              "track",
              l.track
                ? `Yes: ${shortRef(l.branch.ref)} is its upstream`
                : "No upstream",
              () => props.onChange({ track: !l.track }),
            )}
          </Row>
        </>
      )}
      {!l.use && <Row label="Upstream">none</Row>}
      {used && (
        <box flexDirection="column" flexShrink={0} marginTop={1}>
          <text fg={theme.status.warning}>
            {`${shortRef(l.branch!.ref)} is checked out at ${short(used.root)}.`}
          </text>
          {button("use", "Use this worktree", () =>
            used.unusable
              ? props.onError(used.unusable)
              : props.onUseWorktree(used.root),
          )}
          {button("from", "Create a different branch from this tip", () =>
            props.onChange({ use: false, base: l.branch }),
          )}
        </box>
      )}
      {remotes.length > 0 && <box height={1} flexShrink={0} />}
      {remotes.map((r) => (
        <Row key={r} label="Cached refs">
          {button(
            `fetch ${r}`,
            props.fetching ? "Fetching… Enter cancels" : `Fetch ${r}`,
            () => props.onFetch(r),
          )}
          <text attributes={textStyle.muted}>{` ${freshness(found, r)}`}</text>
        </Row>
      ))}
      <box height={1} flexShrink={0} />
      <Row label="Folder">
        {shortenMiddle(short(found.fresh.folder), width - 20)}
      </Row>
      <box height={1} flexShrink={0} />
      <box flexDirection="row">{button("next", "Continue", next)}</box>
    </>
  );
}

function PickRef(props: {
  l: Launch;
  active: boolean;
  workspace: ServiceClient["workspace"];
  onBase: (base: { ref: string; commit: string }) => void;
  onBranch: (branch: Discovery["refs"]["refs"][number]) => void;
  onError: (error: string) => void;
}) {
  const { l } = props;
  const { refs, root, path } = { ...l.found!, refs: l.found!.refs.refs };
  const [query, setQuery] = useState("");
  const [at, setAt] = useState<string | undefined>(
    (l.use ? l.branch : l.base)?.ref,
  );
  const room = useRoom(5);
  const head = l.found!.checkouts.find((c) => c.root === root);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows: PickRow[] = [
    ...(!l.use && head?.head
      ? [
          {
            id: "HEAD",
            label: "Current HEAD",
            note: `${branchOf(head)} · ${head.head.slice(0, 7)}`,
          },
        ]
      : []),
    // for-each-ref gives the newest first; locals before remotes, each remote together.
    ...refs
      .toSorted((a, b) => (a.remote ?? "").localeCompare(b.remote ?? ""))
      .map((r) => {
        const where = l.found!.checkouts.find((c) => c.branch === r.ref);
        return {
          id: r.ref,
          label: shortRef(r.ref),
          note: `${r.commit.slice(0, 7)}${l.use && where ? ` · checked out at ${short(where.root)}` : ""}`,
          group: r.remote
            ? `Remote ${r.remote}, cached · ${freshness(l.found!, r.remote)}`
            : "Local branches",
        };
      }),
  ].filter((r) => words.every((w) => r.label.toLowerCase().includes(w)));
  // A tag or a commit has no row of its own: the service says what the text means.
  if (!l.use && query.trim() && !rows.some((r) => r.label === query.trim()))
    rows.push({
      id: "typed",
      label: `Tag or commit "${query.trim()}"`,
      note: "exact name or id",
    });
  const row = rows.find((r) => r.id === at) ?? rows[0];
  return (
    <>
      <Row label={l.use ? "Branch" : "Base"}>
        <TextField
          value={query}
          placeholder={
            l.use
              ? "Filter branches"
              : "Filter branches, or type a tag or commit"
          }
          focused={props.active}
          onFocus={() => {}}
          onChange={(v) => (setQuery(v), setAt(undefined))}
          onEnter={() => {}}
        />
      </Row>
      <box height={1} flexShrink={0} />
      <PickList
        rows={rows}
        at={row?.id}
        room={room - 1}
        focused={props.active}
        empty="Nothing matches. Fetch a remote, or choose another."
        onMove={setAt}
        onPick={async (r) => {
          const ref = refs.find((x) => x.ref === r.id);
          if (ref) return l.use ? props.onBranch(ref) : props.onBase(ref);
          if (r.id === "HEAD")
            return props.onBase({ ref: "HEAD", commit: head!.head! });
          const answer = await props.workspace({
            type: "workspace-base",
            path,
            base: query,
          });
          if (answer.base) props.onBase(answer.base);
          else props.onError(answer.error ?? "This is not known here.");
        }}
      />
      {row && row.id !== "HEAD" && row.id !== "typed" && (
        <text marginTop={1} flexShrink={0} attributes={textStyle.muted}>
          {row.id}
        </text>
      )}
    </>
  );
}

function Subdir(props: {
  l: Launch;
  active: boolean;
  onPick: (subdir: string) => void;
}) {
  const [text, setText] = useState(props.l.subdir);
  const [field, setField] = useFields(["root", "text", "use"], {
    active: props.active,
    arrows: true,
  });
  const on = (name: string) => props.active && field === name;
  const use = (value: string) =>
    props.onPick(value.trim().replace(/^\.?\/+|\/+$/g, ""));
  return (
    <>
      <text>
        {props.l.subdir
          ? `The folder ${props.l.subdir} cannot be used in that checkout. habi does not make it.`
          : "Choose the folder the thread works in, inside that checkout."}
      </text>
      <box height={1} flexShrink={0} />
      <box flexDirection="row">
        <Button
          label="Use repository root"
          focused={on("root")}
          onFocus={() => setField("root")}
          onPress={() => props.onPick("")}
        />
      </box>
      <box height={1} flexShrink={0} />
      <Row label="Subfolder">
        <TextField
          value={text}
          placeholder="packages/api"
          focused={on("text")}
          onFocus={() => setField("text")}
          onChange={setText}
          onEnter={use}
        />
      </Row>
      <box flexDirection="row">
        <Button
          label="Choose this subfolder"
          focused={on("use")}
          onFocus={() => setField("use")}
          onPress={() => use(text)}
        />
      </box>
    </>
  );
}

// 3. Agent

function Agents(props: {
  agents: AgentChoice[];
  chosen?: AgentId;
  defaultAgent: AgentId;
  active: boolean;
  onPick: (agent: AgentChoice) => void;
}) {
  const [at, setAt] = useState<string | undefined>(props.chosen);
  const usable = props.agents.filter((a) => !a.off);
  const room = useRoom(4);
  return (
    <>
      <text attributes={textStyle.muted}>
        The account this thread runs with. Moving the highlight changes nothing.
      </text>
      <box height={1} flexShrink={0} />
      <PickList
        rows={props.agents.map((a) => ({
          id: a.id,
          label: a.label,
          note:
            a.id === props.defaultAgent
              ? "Default"
              : !a.off && usable.length === 1
                ? "Only enabled agent"
                : undefined,
          off: a.off,
        }))}
        at={at}
        room={room - 2}
        focused={props.active}
        empty="No agent is set up. Open the settings (F2)."
        onMove={setAt}
        onPick={(row) =>
          props.onPick(props.agents.find((a) => a.id === row.id)!)
        }
      />
      <text marginTop={1} attributes={textStyle.muted}>
        Model and effort: the agent's default. Change them in the thread.
      </text>
    </>
  );
}

// 4. Review

/** The choices as rows; full: nothing shortened, and the refs as git has them. */
function reviewRows(
  l: Launch,
  agent: string,
  full = false,
): [string, string][] {
  const found = l.found!;
  const at = checkoutOf(l);
  const isNew = l.mode === "new";
  const root = isNew ? found.fresh.folder : (at?.root ?? found.root);
  const ref = (r: string) =>
    full || r === "HEAD"
      ? r
      : /^[0-9a-f]{40,}$/.test(r)
        ? r.slice(0, 7)
        : shortRef(r);
  const commit = (c: string) => (full ? c : c.slice(0, 7));
  const isRemote = (r: string) => r.startsWith("refs/remotes/");
  const compare = compareWith(l);
  const primary = found.checkouts.find((c) => c.kind === "primary");
  const rows: [string, string | undefined | false][] = [
    ["Project", basename(found.path)],
    ["Repository", found.git === "ok" && (primary?.root ?? found.root)],
    [
      "Workspace",
      found.git !== "ok"
        ? "Current folder"
        : isNew
          ? "New worktree · separate files"
          : `${l.mode === "current" ? "Current checkout" : "Existing worktree"} · shared${at && usersOf(at) ? ` with ${usersOf(at)}` : ""}`,
    ],
    ["Working dir", l.subdir ? `${root}/${l.subdir}` : root],
    ...(isNew
      ? l.use
        ? ([
            [
              "Branch",
              l.branch!.remote
                ? `${l.localName} · from ${ref(l.branch!.ref)} [cached] · ${commit(l.branch!.commit)}`
                : `${ref(l.branch!.ref)} · ${commit(l.branch!.commit)}`,
            ],
            [
              "Upstream",
              l.branch!.remote
                ? l.track
                  ? ref(l.branch!.ref)
                  : "none"
                : "as the branch has it",
            ],
          ] as [string, string][])
        : ([
            [
              "Base ref",
              `${ref(l.base!.ref)}${isRemote(l.base!.ref) ? " [cached]" : ""} · ${commit(l.base!.commit)}`,
            ],
            ["Branch", `Create new · ${l.name.trim()}`],
            ["Upstream", "none"],
          ] as [string, string][])
      : at
        ? ([
            ["Branch", `${branchOf(at)} · ${stateOf(at)}`],
            [
              "Upstream",
              at.changes?.upstream
                ? `${at.changes.upstream} [cached]${at.changes.ahead === undefined ? "" : ` · ${at.changes.ahead} ahead, ${at.changes.behind} behind`}`
                : "none",
            ],
          ] as [string, string][])
        : []),
    [
      "Compare with",
      found.git === "ok" && (compare ? ref(compare) : "not chosen yet"),
    ],
    ["Agent", agent],
  ];
  return rows.filter((r): r is [string, string] => Boolean(r[1]));
}

function reviewNotes(l: Launch): string[] {
  const found = l.found!;
  if (found.git !== "ok") return [found.message ?? ""];
  if (l.mode !== "new")
    return [
      l.mode === "current"
        ? "Shared checkout. This thread uses these files and this branch."
        : "Shared files. Nothing is made and no branch is switched.",
    ];
  const here = found.checkouts.find((c) => c.root === found.root);
  const remote = l.use
    ? l.branch?.remote
    : found.refs.refs.find((r) => r.ref === l.base?.ref)?.remote;
  return [
    ...(remote
      ? [`Remote freshness not verified: ${freshness(found, remote)}.`]
      : []),
    ...(here ? [`This checkout stays on ${branchOf(here)}.`] : []),
    "Uncommitted and ignored files stay in the source checkout.",
    "Dependencies and local config may need manual setup.",
  ];
}

const startLabel = (l: Launch) =>
  l.found!.git !== "ok"
    ? "Start in current folder"
    : l.mode === "current"
      ? "Start in current checkout"
      : l.mode === "existing"
        ? "Start in existing worktree"
        : l.use
          ? "Create worktree on existing branch"
          : "Create worktree and start thread";

function Review(props: {
  l: Launch;
  agent: string;
  active: boolean;
  width: number;
  onChange: (change: Partial<Launch>) => void;
  onStart: () => void;
  onDetails: () => void;
  onBack: () => void;
}) {
  const theme = useTheme();
  const { l } = props;
  const at = checkoutOf(l);
  const dirty = needsDirtyOk(at);
  const detached = needsDetachedOk(at);
  const [field, setField] = useFields(
    [
      ...(dirty ? ["dirty"] : []),
      ...(detached ? ["detached"] : []),
      "start",
      "details",
      "back",
    ],
    { active: props.active, arrows: true },
  );
  const agreed = (!dirty || l.dirtyOk) && (!detached || l.detachedOk);
  const on = (name: string) => props.active && field === name;
  const button = (
    name: string,
    label: string,
    onPress: () => void,
    off = false,
  ) => (
    <Button
      label={label}
      focused={on(name)}
      steady
      off={off}
      onFocus={() => setField(name)}
      onPress={onPress}
    />
  );
  return (
    <>
      {reviewRows(l, props.agent).map(([label, value]) => (
        <Row key={label} label={label}>
          {shortenMiddle(short(value), props.width - 20)}
        </Row>
      ))}
      <box height={1} flexShrink={0} />
      {reviewNotes(l).map((note) => (
        <text key={note} flexShrink={0} attributes={textStyle.muted}>
          {note}
        </text>
      ))}
      {(dirty || detached) && (
        <box flexDirection="column" flexShrink={0} marginTop={1}>
          {dirty && (
            <Row label={l.dirtyOk ? "Agreed" : "Agree first"}>
              {button(
                "dirty",
                `Use shared dirty checkout (${stateOf(at!)})`,
                () => (
                  props.onChange({ dirtyOk: !l.dirtyOk }),
                  l.dirtyOk ||
                    setField(detached && !l.detachedOk ? "detached" : "start")
                ),
              )}
            </Row>
          )}
          {detached && (
            <Row label={l.detachedOk ? "Agreed" : "Agree first"}>
              {button(
                "detached",
                "Work without a branch (detached HEAD)",
                () => (
                  props.onChange({ detachedOk: !l.detachedOk }),
                  l.detachedOk || setField("start")
                ),
              )}
            </Row>
          )}
        </box>
      )}
      <box height={1} flexShrink={0} />
      <box flexDirection="row" flexShrink={0} gap={2}>
        {button("start", startLabel(l), props.onStart, !agreed)}
        {button("details", "Details", props.onDetails)}
        {button("back", "Back", props.onBack)}
      </box>
      {!agreed && on("start") && (
        <text flexShrink={0} fg={theme.status.warning}>
          Agree to the checkout's state first.
        </text>
      )}
    </>
  );
}

/** Everything the review shortens, in full. */
function Details(props: { l: Launch; agent: string; active: boolean }) {
  const box = useRef<ScrollBoxRenderable>(null);
  return (
    <scrollbox ref={box} flexGrow={1} focused={props.active}>
      {reviewRows(props.l, props.agent, true).map(([label, value]) => (
        <box key={label} flexDirection="column" flexShrink={0} marginBottom={1}>
          <text attributes={textStyle.heading}>{label}</text>
          <text>{value}</text>
        </box>
      ))}
      {props.l.mode === "new" && (
        <text flexShrink={0} attributes={textStyle.muted}>
          habi runs no repository hook and no setup command for the new
          worktree. Git itself can still run the filters and file system helpers
          your git config names. A worktree is not a sandbox.
        </text>
      )}
    </scrollbox>
  );
}

function Progress(props: {
  operation?: WorkspaceOperation;
  unknown: boolean;
  active: boolean;
  onAsk: (
    type: "workspace-operation" | "workspace-cancel" | "workspace-retry",
  ) => void;
  onChange: () => void;
}) {
  const theme = useTheme();
  const { operation: o, unknown } = props;
  const ended = o && operationEnded(o) && o.stage !== "ready";
  const fields = ended
    ? ["retry", "change"]
    : o
      ? ["cancel"]
      : unknown
        ? ["check"]
        : [];
  const [field, setField] = useFields(fields, {
    active: props.active,
    arrows: true,
  });
  const button = (name: string, label: string, onPress: () => void) => (
    <Button
      label={label}
      focused={props.active && field === name}
      onFocus={() => setField(name)}
      onPress={onPress}
    />
  );
  return (
    <>
      <text
        flexShrink={0}
        fg={ended ? theme.status.warning : undefined}
        attributes={textStyle.heading}
      >
        {!o
          ? unknown
            ? "Still checking creation; outcome not confirmed."
            : "Starting…"
          : ended
            ? o.stage === "cancelled"
              ? "Cancelled"
              : o.stage === "failed"
                ? "The worktree was not made"
                : "This needs attention"
            : o.cancel
              ? "Cancelling…"
              : o.stage === "reserved"
                ? "Waiting for git…"
                : o.stage === "running"
                  ? "Git makes the worktree…"
                  : "Checking the new worktree…"}
      </text>
      {o?.error && o.stage !== "ready" && <text flexShrink={0}>{o.error}</text>}
      {o?.path && (
        <text marginTop={1} flexShrink={0} attributes={textStyle.muted}>
          {o.path}
        </text>
      )}
      <box flexDirection="row" flexShrink={0} gap={2} marginTop={1}>
        {ended && (
          <>
            {button("retry", "Try again", () => props.onAsk("workspace-retry"))}
            {button("change", "Change choices", props.onChange)}
          </>
        )}
        {o &&
          !ended &&
          !o.cancel &&
          button("cancel", "Cancel", () => props.onAsk("workspace-cancel"))}
        {!o &&
          unknown &&
          button("check", "Check again", () =>
            props.onAsk("workspace-operation"),
          )}
      </box>
      {ended && (o.left?.branch || o.left?.worktree) && (
        <text marginTop={1} attributes={textStyle.muted}>
          What it left stays as it is. /workspace lists it.
        </text>
      )}
    </>
  );
}

/** No agent can run: install one here, or turn one on in the settings. */
function NoAgents(props: {
  installable: InstallableAgent[];
  allOff?: boolean;
  active: boolean;
  onInstallAgent?: (agentId: AgentId) => void;
  onOpenSettings?: () => void;
}) {
  const theme = useTheme();
  const { installable, active } = props;
  const [at, setAt] = useState(installable[0]?.id);
  return (
    <Pane title="New thread" flexGrow={1} focused={active}>
      {props.allOff ? (
        <box flexDirection="column" flexGrow={1} marginTop={1} gap={1}>
          <text fg={theme.status.warning} attributes={textStyle.heading}>
            All installed coding agents are turned off.
          </text>
          <text attributes={textStyle.muted}>
            Enable an installed agent in Settings › Providers (F2) to start a
            thread.
          </text>
          {props.onOpenSettings && (
            <Button
              label="Open Settings › Providers"
              focused={active}
              onFocus={() => {}}
              onPress={props.onOpenSettings}
            />
          )}
        </box>
      ) : (
        <box flexDirection="column" flexGrow={1} marginTop={1}>
          <text fg={theme.status.warning} attributes={textStyle.heading}>
            No coding agent installed
          </text>
          <text attributes={textStyle.muted} marginTop={1}>
            habi did not find Claude Code, Codex, or another supported agent CLI
            on your PATH.
          </text>
          {installable.length > 0 && (
            <box flexDirection="column" marginTop={1}>
              <text fg={theme.text.accent}>Install an agent inside habi</text>
              <box
                border
                borderStyle="rounded"
                borderColor={theme.border.focused}
                flexDirection="column"
                paddingLeft={1}
                paddingRight={1}
                marginTop={1}
              >
                <PickList
                  rows={installable.map((item) => ({
                    id: item.id,
                    label: `Install ${item.label}`,
                    note: `(${item.binary})`,
                  }))}
                  at={at}
                  room={8}
                  focused={active}
                  onMove={setAt}
                  onPick={(row) => props.onInstallAgent?.(row.id)}
                />
              </box>
            </box>
          )}
          <text attributes={textStyle.muted} marginTop={1}>
            Once installed, the agent will appear in the picker automatically.
            Open F2 › Providers to see every agent.
          </text>
        </box>
      )}
      <text attributes={textStyle.muted}>
        {props.allOff
          ? "Enter settings · Esc back"
          : "↑↓ agent · Enter install · F2 providers · Esc back"}
      </text>
    </Pane>
  );
}
