import { SessionPickScreen } from "./screens/SessionPickScreen";
import { ThemePickScreen } from "./screens/ThemePickScreen";
import type { ThemeId } from "./theme";
import { usageText } from "./state/usage";
import { PaletteScreen } from "./screens/PaletteScreen";
import type { PaletteAction } from "./keys";
import { OpenUrlContext, openInBrowser } from "./hooks/useOpenUrl";
import {
  useKeyboard,
  useRenderer,
  useTerminalDimensions,
} from "@opentui/react";
import type { Database } from "bun:sqlite";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { TaskHost } from "./agents/likha-mcp";
import { createMockAgent } from "./agents/mock";
import type { Agent, AgentId, SlashCommand } from "./agents/types";
import { MainScreen, sidebarFits } from "./screens/MainScreen";
import { NewThreadScreen } from "./screens/NewThreadScreen";
import { NameScreen } from "./screens/NameScreen";
import { DeleteThreadScreen } from "./screens/DeleteThreadScreen";
import { PickScreen } from "./screens/PickScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { HelpScreen } from "./screens/HelpScreen";
import { ImageScreen } from "./screens/ImageScreen";
import { ProviderDialog } from "./components/ProviderDialog";
import { AddProviderDialog } from "./components/AddProviderDialog";
import { expandHome, type AgentInstance } from "./agents/instance";
import { agentCatalog } from "./agents/catalog";
import { mkdirSync } from "node:fs";
import { DiffScreen } from "./screens/DiffScreen";
import { Welcome } from "./components/Welcome";
import { diffTarget, shortenMiddle, toolCalls } from "./state/transcript";
import { defaultSettings, instances, isEnabled, withEnabled, type Settings } from "./state/settings";
import { sidebarRows } from "./state/sidebar";
import { ThemeProvider } from "./hooks/useTheme";
import { AppProvider, useActions, useAppState } from "./state/store";
import type { Action, AppState } from "./state/types";
import { openPullRequests, type PullRequest } from "./workspace/pulls";
import { projectFiles } from "./workspace/files";
import { workingDiff } from "./workspace/gitdiff";
import type { GitDiffLoader } from "./components/GitDiffPane";
import { skillNames } from "./workspace/skills";

/** A first start: no threads; the folder likha was started in is the first project (spec decision 2). */
export const emptyState = (settings: Settings): AppState => ({
  projects: [{ id: crypto.randomUUID(), name: basename(process.cwd()), path: process.cwd() }],
  threads: [],
  activeThreadId: null,
  route: { name: "main" },
  focus: "prompt",
  settings,
  groups: [],
  ungroupedCollapsed: false,
  sidebarCursor: { kind: "group", groupId: null },
  sidebarFilter: null,
  sidebarMenu: null,
  queuePick: null,
  queues: {},
});

/**
 * index.tsx passes the loaded settings and the settings file. Tests pass a fast mock (tickMs: 1) or
 * their own state, and no settingsPath or db, so they never write the user's files.
 */
export function App(props: { agents?: Agent[]; tasks?: TaskHost; initialState?: AppState; settings?: Settings; settingsPath?: string; db?: Database; pulls?: (cwd: string) => Promise<PullRequest[]>; files?: (cwd: string) => Promise<string[]>; skillNames?: (cwd: string) => Set<string>; gitDiff?: GitDiffLoader; openUrl?: (url: string) => void; makeAgent?: (instance: AgentInstance) => Agent }) {
  const agents = useRef(props.agents ?? [createMockAgent()]).current;
  return (
    <AppProvider
      agents={agents}
      initialState={props.initialState ?? emptyState(props.settings ?? defaultSettings)}
      settingsPath={props.settingsPath ?? null}
      db={props.db ?? null}
      tasks={props.tasks}
    >
      <Themed>
        {(onPreviewTheme) => (
          <OpenUrlContext.Provider value={props.openUrl ?? openInBrowser}>
            <Screens agents={agents} pulls={props.pulls ?? openPullRequests} files={props.files ?? projectFiles} skillNames={props.skillNames ?? skillNames} gitDiff={props.gitDiff ?? workingDiff} openUrl={props.openUrl} makeAgent={props.makeAgent} onPreviewTheme={onPreviewTheme} />
          </OpenUrlContext.Provider>
        )}
      </Themed>
    </AppProvider>
  );
}

/** Reads the saved theme from AppState and lets ThemePickScreen preview another live without saving. */
function Themed(props: { children: (onPreview: (id: ThemeId | null) => void) => ReactNode }) {
  const { settings } = useAppState();
  const [preview, setPreview] = useState<ThemeId | null>(null);
  return <ThemeProvider themeId={preview ?? settings.theme}>{props.children(setPreview)}</ThemeProvider>;
}

// The commands likha runs itself (MainScreen), listed when the agent does not list them (the adapter hides /clear).
const likhaCommands: SlashCommand[] = [
  { name: "clear", description: "Start a fresh thread on this folder and agent (likha)" },
  { name: "model", description: "Pick the thread's model (likha)" },
  { name: "effort", description: "Pick the thread's reasoning effort (likha)" },
  { name: "resume", description: "Open an earlier session of this folder (likha)" },
  { name: "theme", description: "Pick a colour theme with live preview (likha)" },
];
// Not before the agent's own list comes, so the popup can still say when that comes; a typed /clear works anyway.
const withLikhaCommands = (commands: SlashCommand[]) =>
  commands.length ? [...commands, ...likhaCommands.filter((l) => !commands.some((c) => c.name === l.name))] : [];

type ScreensProps = {
  agents: Agent[];
  pulls: (cwd: string) => Promise<PullRequest[]>;
  files: (cwd: string) => Promise<string[]>;
  skillNames: (cwd: string) => Set<string>;
  gitDiff: GitDiffLoader;
  openUrl?: (url: string) => void;
  makeAgent?: (instance: AgentInstance) => Agent; // an added provider instance (SPEC-providers step 8)
  onPreviewTheme: (id: ThemeId | null) => void;
};


// The provider dialog (SPEC-providers section 3) sits over whatever screen is open; while it is open, it has the keys.
function Screens(props: ScreensProps) {
  const state = useAppState();
  const { changeSettings } = useActions();
  const { width } = useTerminalDimensions();
  const [provider, setProvider] = useState<AgentId | null>(null);
  const [adding, setAdding] = useState(false);
  const agent = props.agents.find((a) => a.id === provider && a.auth);
  // F2 › Providers shows each agent's sign-in, checked when the screen opens and after each dialog closes.
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const onSettings = state.route.name === "settings" && !provider && !adding;
  useEffect(() => {
    if (!onSettings) return;
    let live = true;
    for (const a of props.agents) {
      if (!a.auth) continue;
      void Promise.all([a.auth.status().catch(() => null), a.apiKey?.saved().catch(() => false)]).then(
        ([s, key]) => live && setStatuses((old) => ({ ...old, [a.id]: !s ? "Enter: sign in" : !s.installed ? "not installed" : s.signedIn ? "● signed in" : key ? "● API key" : "Enter: sign in" })),
      );
    }
    return () => void (live = false);
  }, [onSettings, props.agents, state.settings.providers]);
  const providerValues = Object.fromEntries(Object.entries(statuses).map(([id, v]) => [id, isEnabled(state.settings, id) ? v : "○ off"]));

  const add = (instance: AgentInstance, signIn: boolean) => {
    if (instance.configDir) mkdirSync(expandHome(instance.configDir), { recursive: true }); // the dialog makes a folder that is not there
    changeSettings({ ...state.settings, providers: [...state.settings.providers, { ...instance, enabled: true }] });
    // shortcut: pushed into the same array, so the store's agent onChange subscription misses it until likha restarts.
    const mock = props.agents.findIndex((a) => a.id === "mock"); // instances go before the mock, as at start
    if (props.makeAgent) props.agents.splice(mock < 0 ? props.agents.length : mock, 0, props.makeAgent(instance));
    setAdding(false);
    if (signIn) setProvider(instance.id);
  };
  const remove = (id: string): string | undefined => {
    if (!instances(state.settings).some((p) => p.id === id)) return "A built-in agent cannot be deleted; turn it off with o in its dialog.";
    const used = state.threads.filter((t) => t.agentId === id).length;
    if (used) return `${id} has ${used} thread${used > 1 ? "s" : ""}; delete them first, or turn it off.`;
    changeSettings({ ...state.settings, providers: state.settings.providers.filter((p) => p.id !== id) });
    const at = props.agents.findIndex((a) => a.id === id);
    if (at >= 0) {
      const [gone] = props.agents.splice(at, 1);
      void gone!.apiKey?.remove(); // its keychain key goes with it
      void gone!.dispose();
    }
    return `Deleted ${id}.`;
  };

  return (
    <>
      <Routed {...props} providerValues={providerValues} openProvider={setProvider} onAddProvider={() => setAdding(true)} onDeleteProvider={remove} dialogOpen={Boolean(agent) || adding} />
      {adding && <AddProviderDialog taken={[...agentCatalog.map((a) => a.id), ...state.settings.providers.map((p) => p.id)]} onAdd={add} onClose={() => setAdding(false)} width={width} />}
      {agent?.auth && (
        <ProviderDialog
          key={agent.id}
          label={agent.label}
          auth={agent.auth}
          apiKey={agent.apiKey}
          enabled={isEnabled(state.settings, agent.id)}
          onToggle={() => changeSettings(withEnabled(state.settings, agent.id, !isEnabled(state.settings, agent.id)))}
          busy={state.threads.some((t) => t.agentId === agent.id && (t.status === "running" || t.status === "waiting"))}
          onRestart={async () => agent.restart?.()}
          openUrl={props.openUrl ?? openInBrowser}
          onClose={() => setProvider(null)}
          width={width}
        />
      )}
    </>
  );
}

// Routed owns the global keys and picks the screen. Screens and components only display.
function Routed(props: ScreensProps & { providerValues: Record<string, string>; openProvider: (id: AgentId) => void; onAddProvider: () => void; onDeleteProvider: (id: string) => string | undefined; dialogOpen: boolean }) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const state = useAppState();
  const { dispatch, send, queue, steer, sendNow, respond, cancel, deleteThread, togglePlan, changeSettings, quit, openSession } = useActions();
  const drafts = useRef<Record<string, string>>({}); // thread id → unsent prompt; not state, so typing never re-renders
  const cursorDiff = useRef<string | undefined>(undefined); // the edit under the transcript's block cursor
  const onCursorDiff = useCallback((id: string | undefined) => void (cursorDiff.current = id), []);
  const slashOpen = useRef(false); // the / popup takes Tab and Esc
  // SPEC-phase2 step 20, as T3 Code's double press: while agents work, the first Ctrl+C warns for 3 s.
  const [quitWarning, setQuitWarning] = useState("");
  const [gitPane, setGitPane] = useState(false); // the Ctrl+G pane (SPEC-phase2 step 27); not saved
  const sidebarCrowded = gitPane && !sidebarFits(width);
  const quitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(quitTimer.current), []);
  // SPEC-phase2 step 21, as T3 Code: a delete without a confirmation, or a move, can be undone for 5 s (u).
  const [undo, setUndo] = useState<{ label: string; before: AppState; ids: string[] } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(undoTimer.current), []);
  const undoable = (label: string, ids: string[], run: () => void) => {
    const before = state;
    run();
    clearTimeout(undoTimer.current);
    setUndo({ label, before, ids });
    undoTimer.current = setTimeout(() => setUndo(null), 5000);
  };
  const sidebarAction = (action: Action) => {
    if (action.type === "route" && action.route.name === "thread-delete") {
      const { threadId } = action.route;
      const t = state.threads.find((x) => x.id === threadId);
      // A thread with messages (or children) still asks first; an empty one goes at once.
      if (t && !t.messages.length && !state.threads.some((x) => x.parentId === threadId))
        return undoable(`Deleted "${t.title}"`, [threadId], () => deleteThread(threadId));
    }
    if (action.type === "group-delete") {
      const g = state.groups.find((x) => x.id === action.groupId);
      const inside = state.threads.filter((t) => t.groupId === action.groupId).map((t) => t.id);
      if (g) return undoable(`Deleted group "${g.name}"`, [g.id, ...inside], () => dispatch(action));
    }
    if (action.type === "thread-move") {
      const t = state.threads.find((x) => x.id === action.threadId);
      if (t) return undoable(`Moved "${t.title}"`, [t.id], () => dispatch(action));
    }
    dispatch(action);
  };
  const onSlashOpen = useCallback((open: boolean) => void (slashOpen.current = open), []);
  const { route, threads, projects } = state;
  const active = Math.max(0, threads.findIndex((t) => t.id === state.activeThreadId));
  const thread = threads[active];

  const newThread = () => dispatch({ type: "route", route: { name: "new-thread" } });
  const createThread = (projectId: string, agentId: AgentId) =>
    dispatch({ type: "thread-create", id: crypto.randomUUID(), projectId, agentId });
  // A folder already known reuses its project; a new one becomes a project named after its last path part.
  const openFolder = (path: string, agentId: AgentId) => {
    const known = projects.find((p) => p.path === path);
    if (known) return createThread(known.id, agentId);
    const project = { id: crypto.randomUUID(), name: basename(path), path };
    dispatch({ type: "project-add", project });
    createThread(project.id, agentId);
  };
  const cyclePermission = () => thread && dispatch({ type: "permission-cycle", threadId: thread.id });
  const pickModel = () => thread && dispatch({ type: "route", route: { name: "model-pick", threadId: thread.id } });
  const pickEffort = () => thread && dispatch({ type: "route", route: { name: "effort-pick", threadId: thread.id } });
  const resume = () => thread && dispatch({ type: "route", route: { name: "session-pick", threadId: thread.id } });
  const pickTheme = () => dispatch({ type: "route", route: { name: "theme-pick" } });
  const openDiff = () => {
    if (!thread) return;
    const target = diffTarget(thread, threads.filter((t) => t.parentId === thread.id), cursorDiff.current);
    if (target) dispatch({ type: "route", route: { name: "diff", ...target } });
  };
  const toggleGitPane = () => {
    setGitPane(!gitPane);
    dispatch({ type: "focus", pane: gitPane ? "prompt" : "diff" });
  };
  const toggleSidebar = () => {
    // SPEC-phase2 step 26: Ctrl+B hides/shows the sidebar on wide terminals (saved in settings);
    // under 90 columns it toggles the sidebar view in place of the transcript.
    if (width < 90) return dispatch({ type: "focus", pane: state.focus === "sidebar" ? "prompt" : "sidebar" });
    const next = !state.settings.sidebarOpen;
    changeSettings({ ...state.settings, sidebarOpen: next });
    if (!next && state.focus === "sidebar") dispatch({ type: "focus", pane: "transcript" });
  };
  const toRoute = (name: "main" | "help" | "settings") => dispatch({ type: "route", route: { name } });
  // The command palette's actions (SPEC-phase2 step 23): the same handlers as their keys.
  const runAction = (action: PaletteAction) => {
    toRoute("main");
    const run: Record<PaletteAction, () => unknown> = {
      "new-thread": newThread,
      threads: toggleSidebar,
      help: () => toRoute("help"),
      settings: () => toRoute("settings"),
      theme: pickTheme,
      "sign-in": () => thread && props.openProvider(thread.agentId),
      diff: openDiff,
      logs: () => renderer.console.toggle(),
      quit,
      permission: cyclePermission,
      plan: () => thread && togglePlan(thread.id),
      model: pickModel,
      effort: pickEffort,
      resume,
      "git-diff": toggleGitPane,
    };
    run[action]();
  };

  // NOTE: OpenTUI has no automatic Tab order: the app decides what is focused.
  // HACK: keys inline until keys.ts (spec step 4) holds both keymaps.
  useKeyboard((key) => {
    const handled = () => key.preventDefault();
    if (undo && key.name === "u" && state.focus !== "prompt" && route.name === "main") {
      handled();
      dispatch({ type: "undo", before: undo.before, ids: undo.ids });
      return setUndo(null);
    }
    if (key.ctrl && key.name === "c") {
      const busy = state.threads.filter((t) => t.status === "running" || t.status === "waiting").length;
      if (!busy || quitWarning) return void quit();
      setQuitWarning(`Press Ctrl+C again to quit · ${busy} agent${busy === 1 ? "" : "s"} running`);
      quitTimer.current = setTimeout(() => setQuitWarning(""), 3000);
      return;
    }
    if (props.dialogOpen) return; // the provider dialog has the keys
    // F4: sign in to this thread's agent (SPEC-providers step 5).
    if (key.name === "f4" && thread && route.name === "main") return (handled(), props.openProvider(thread.agentId));
    if (key.name === "f12") return (handled(), renderer.console.toggle());
    if (key.name === "f1") return (handled(), dispatch({ type: "route", route: { name: route.name === "help" ? "main" : "help" } }));
    if (key.name === "f2") return (handled(), dispatch({ type: "route", route: { name: route.name === "settings" ? "main" : "settings" } }));
    if (key.name === "f3" && route.name === "diff") return (handled(), dispatch({ type: "route", route: { name: "main" } }));
    if (key.name === "f3" && route.name === "main" && thread) return (handled(), openDiff());
    if (key.name === "f5") return (handled(), dispatch({ type: "route", route: { name: route.name === "palette" ? "main" : "palette" } }));
    // Every route other than main goes back to main on Esc (spec section 5.4, rule 1).
    if (route.name !== "main")
      return key.name === "escape"
        ? (handled(), dispatch({ type: "route", route: { name: "main" } }))
        : undefined;
    if (slashOpen.current && (key.name === "tab" || key.name === "escape")) return; // Composer's / popup has them
    // Esc rules 4 and 5 of spec section 5.4; rule 3 (reject an approval) is in ApprovalBar.
    if (key.name === "escape" && state.sidebarMenu) return (handled(), dispatch({ type: "sidebar-menu", at: null }));
    if (key.name === "escape" && state.queuePick !== null) return (handled(), dispatch({ type: "queue-pick", index: null }));
    if (key.name === "escape" && thread) {
      if (state.focus === "sidebar" && state.sidebarFilter !== null) return (handled(), dispatch({ type: "filter", text: null }));
      if (state.focus !== "prompt") return (handled(), dispatch({ type: "focus", pane: "prompt" }));
      // A shown approval takes Esc (ApprovalBar rejects it); else Esc stops this turn and its children's (SPEC-v2 section 7).
      const children = state.threads.filter((t) => t.parentId === thread.id);
      if (thread.approval || children.some((t) => t.approval)) return;
      // A child counts while its task runs, also when it still waits for its folder (SPEC-v2 step 10).
      const stop = [...(thread.status === "running" || thread.task?.status === "running" ? [thread] : []), ...children.filter((t) => t.task?.status === "running")];
      if (stop.length) return (handled(), stop.forEach((t) => cancel(t.id)));
      // Nothing to stop in a subagent's thread: Esc goes back to its parent (PLAN-inline-subagents phase 2).
      if (thread.parentId) return (handled(), dispatch({ type: "thread-select", threadId: thread.parentId }));
    }
    if (key.name === "tab") return (handled(), dispatch({ type: "focus-cycle", dir: key.shift ? -1 : 1, skipSidebar: width >= 90 ? !state.settings.sidebarOpen || sidebarCrowded : false, diffPane: gitPane }));
    if (key.ctrl && key.name === "b") return (handled(), toggleSidebar());
    if (key.ctrl && key.name === "g" && thread) return (handled(), toggleGitPane());
    if (key.ctrl && key.name === "n") return (handled(), newThread());
    if (key.ctrl && key.name === "p") return (handled(), cyclePermission());
    if (key.ctrl && key.name === "o" && thread) return (handled(), togglePlan(thread.id));
    if (key.ctrl && key.name === "l" && thread) return (handled(), pickModel());
  });

  if (width < 80 || height < 24) {
    return (
      <text>
        likha needs 80x24 (now {width}x{height})
      </text>
    );
  }

  if (route.name === "new-thread") {
    return (
      <NewThreadScreen
        projects={projects}
        agents={props.agents.filter((a) => isEnabled(state.settings, a.id))} // SPEC-providers step 6: off agents are hidden
        defaultAgent={state.settings.defaultAgent}
        onPick={createThread}
        onOpenFolder={openFolder}
      />
    );
  }

  if (route.name === "settings") return <SettingsScreen settings={state.settings} onChange={changeSettings} onOpenProvider={(id: string) => props.openProvider(id as AgentId)} inactive={props.dialogOpen} providerValues={props.providerValues} onAddProvider={props.onAddProvider} onDeleteProvider={props.onDeleteProvider} />;
  if (route.name === "help") return <HelpScreen width={width} />;
  if (route.name === "image") return <ImageScreen image={route.image} width={width} height={height} />;
  if (route.name === "diff") {
    const { threadId, toolCallId } = route;
    const call = toolCalls(threads.find((t) => t.id === threadId)?.messages ?? []).find((c) => c.id === toolCallId);
    return <DiffScreen call={call} />;
  }

  const toMain = () => dispatch({ type: "route", route: { name: "main" } });
  // Floating dialogs over MainScreen keep spatial context visible behind them; MainScreen gets focus=null while open.
  let overlayDialog: ReactNode = null;
  if (route.name === "palette") {
    overlayDialog = <PaletteScreen dialogWidth={width} onRun={runAction} />;
  } else if (route.name === "theme-pick") {
    overlayDialog = (
      <ThemePickScreen
        current={state.settings.theme}
        dialogWidth={width}
        onPreview={props.onPreviewTheme}
        onPick={(theme) => (changeSettings({ ...state.settings, theme }), toMain())}
      />
    );
  } else if (route.name === "group-name") {
    const { groupId } = route;
    const group = state.groups.find((g) => g.id === groupId);
    overlayDialog = (
      <NameScreen
        dialogWidth={width}
        title={group ? "Rename group" : "New group"}
        label="Group name"
        placeholder="e.g. auth"
        initialName={group?.name ?? ""}
        onSave={(name) => {
          if (!name.trim()) return; // an empty name is ignored and the screen stays
          dispatch(groupId ? { type: "group-rename", groupId, name } : { type: "group-create", id: crypto.randomUUID(), name });
          toMain();
        }}
      />
    );
  } else if (route.name === "model-pick") {
    const target = threads.find((t) => t.id === route.threadId);
    if (target) {
      const threadId = target.id;
      // SPEC-phase2 step 25: as T3 Code's picker, every enabled agent's models; another agent's switches the thread (only while idle).
      const own = props.agents.find((a) => a.id === target.agentId);
      const idle = target.status !== "running" && target.status !== "waiting";
      const others = idle ? props.agents.filter((a) => a.id !== target.agentId && isEnabled(state.settings, a.id)) : [];
      const choices = [
        ...(own?.models ?? []).map((m) => ({ id: `${target.agentId}\n${m.id}`, name: m.name })),
        ...others.flatMap((a) =>
          a.models.length ? a.models.map((m) => ({ id: `${a.id}\n${m.id}`, name: `${a.label} · ${m.name}` })) : [{ id: `${a.id}\n`, name: `${a.label} · default model` }],
        ),
      ];
      const pick = (id: string | null) => {
        const [agentId, model] = (id ?? "").split("\n") as [string, string];
        const to = props.agents.find((a) => a.id === agentId);
        if (agentId === target.agentId) model && dispatch({ type: "thread-model", threadId, model });
        else if (to) dispatch({ type: "thread-agent", threadId, agentId, model: model || undefined, from: own?.label ?? target.agentId, to: to.label });
        toMain();
      };
      overlayDialog = (
        <PickScreen
          dialogWidth={width}
          empty="The agent has not listed its models yet (they come with the first turn)."
          title={`Model for "${target.title}"${idle ? "" : " (switch agents once the turn ends)"}`}
          verb="pick"
          choices={choices}
          current={`${target.agentId}\n${target.model ?? ""}`}
          onPick={pick}
        />
      );
    }
  } else if (route.name === "move-thread" || route.name === "thread-name" || route.name === "thread-delete" || route.name === "effort-pick" || route.name === "session-pick") {
    const { threadId } = route;
    const target = threads.find((t) => t.id === threadId);
    if (!target) return <text>The thread no longer exists. Press Esc.</text>;
    if (route.name === "thread-name") {
      overlayDialog = (
        <NameScreen
          dialogWidth={width}
          title="Rename thread"
          label="Thread name"
          placeholder="e.g. fix login bug"
          initialName={target.title}
          onSave={(title) => {
            if (!title.trim()) return; // a blank name is ignored and the screen stays
            dispatch({ type: "thread-rename", threadId, title });
            toMain();
          }}
        />
      );
    } else if (route.name === "thread-delete") {
      overlayDialog = (
        <DeleteThreadScreen
          dialogWidth={width}
          title={target.title}
          childCount={state.threads.filter((t) => t.parentId === threadId).length}
          onDelete={() => (deleteThread(threadId), toMain())}
          onKeep={toMain}
        />
      );
    } else if (route.name === "session-pick") {
      const agent = props.agents.find((a) => a.id === target.agentId);
      const cwd = projects.find((p) => p.id === target.projectId)?.path ?? process.cwd();
      const open = new Set(threads.map((t) => t.sessionId));
      // Sessions open in a thread already are left out: a second thread on one session would fight over it.
      const load = async () => ((await agent?.listSessions?.(cwd)) ?? []).filter((s) => !open.has(s.sessionId));
      overlayDialog = <SessionPickScreen dialogWidth={width} load={load} onPick={(session) => openSession(target.projectId, target.agentId, session)} />;
    } else if (route.name === "effort-pick") {
      const efforts = props.agents.find((a) => a.id === target.agentId)?.efforts ?? [];
      overlayDialog = (
        <PickScreen
          dialogWidth={width}
          empty="The agent lists no effort levels for this model (yet: they come with the first turn)."
          title={`Effort for "${target.title}"`}
          verb="pick"
          choices={efforts}
          current={target.effort ?? null}
          onPick={(effort) => (effort && dispatch({ type: "thread-effort", threadId, effort }), toMain())}
        />
      );
    } else {
      overlayDialog = (
        <PickScreen
          dialogWidth={width}
          title={`Move "${target.title}" to`}
          verb="move"
          choices={[...state.groups.map((g) => ({ id: g.id as string | null, name: g.name })), { id: null, name: "Ungrouped" }]}
          current={target.groupId}
          onPick={(groupId) => (sidebarAction({ type: "thread-move", threadId, groupId }), toMain())}
        />
      );
    }
  }

  if (!thread) {
    const home = projects.find((p) => p.path === process.cwd())?.path ?? process.cwd();
    return (
      <>
        <Welcome
          title="likha"
          subtitle="Run coding agents in your terminal"
          rows={[["folder", shortenMiddle(home.replace(homedir(), "~"), width - 16)]]}
          tips={[
            ["Ctrl+N", "start a thread"],
            ["F2", "settings"],
            ["Ctrl+C", "quit"],
          ]}
        />
        {overlayDialog}
      </>
    );
  }

  return (
    <>
    <MainScreen
      width={width}
      projects={projects}
      threads={threads}
      activeIndex={active}
      sidebarOpen={state.settings.sidebarOpen}
      thinking={state.settings.thinking}
      reduceMotion={state.settings.reduceMotion}
      gitPane={gitPane ? props.gitDiff : undefined}
      onToggleSidebar={toggleSidebar}
      focus={props.dialogOpen || overlayDialog ? null : state.focus} // a dialog over it has the keys
      agentOff={!isEnabled(state.settings, thread.agentId)}
      alert={quitWarning || (undo ? `${undo.label} · u undo` : "")}
      drafts={drafts.current}
      queue={state.queues[thread.id] ?? []}
      sidebarRows={sidebarRows(state)}
      sidebarCursor={state.sidebarCursor}
      sidebarFilter={state.sidebarFilter}
      sidebarMenu={state.sidebarMenu}
      queuePick={state.queuePick}
      onSidebarAction={sidebarAction}
      onFocus={(pane) => dispatch({ type: "focus", pane })}
      onCursorDiff={onCursorDiff}
      commands={withLikhaCommands(props.agents.find((a) => a.id === thread.agentId)?.commands ?? [])}
      onSlashOpen={onSlashOpen}
      pulls={props.pulls}
      files={props.files}
      skillNames={props.skillNames}
      onNewThread={newThread}
      onDraftChange={(id, text) => (drafts.current[id] = text)}
      onSend={(text, images) => send(thread.id, text, images)}
      onQueue={(text) => queue(thread.id, text)}
      canSteer={props.agents.find((a) => a.id === thread.agentId)?.canSteer ?? false}
      followUp={state.settings.followUp}
      onSteer={(text) => steer(thread.id, text)}
      onSteerQueued={(index) => {
        const text = state.queues[thread.id]?.[index];
        if (text === undefined) return;
        dispatch({ type: "queue-remove", threadId: thread.id, index });
        steer(thread.id, text); // not taken: it goes back to the end of the queue
      }}
      onSendNow={(index) => sendNow(thread.id, index)}
      onDeleteQueued={(index) => dispatch({ type: "queue-remove", threadId: thread.id, index })}
      onRespond={respond}
      onCyclePermission={cyclePermission}
      onTogglePlan={() => togglePlan(thread.id)}
      model={(() => {
        const models = props.agents.find((a) => a.id === thread.agentId)?.models ?? [];
        const name = thread.model ? (models.find((m) => m.id === thread.model)?.name ?? thread.model) : "default model";
        const efforts = props.agents.find((a) => a.id === thread.agentId)?.efforts ?? [];
        return thread.effort ? `${name} · ${efforts.find((e) => e.id === thread.effort)?.name ?? thread.effort}` : name;
      })()}
      onPickModel={pickModel}
      onPickEffort={pickEffort}
      onResume={resume}
      onPickTheme={pickTheme}
      usage={usageText(thread.usage, props.agents.find((a) => a.id === thread.agentId)?.limits)}
      onClear={() => createThread(thread.projectId, thread.agentId)}
    />
    {overlayDialog}
    </>
  );
}
