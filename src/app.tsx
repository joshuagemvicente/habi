import { SessionPickDialog } from "./dialogs/SessionPickDialog";
import { ThemeDialog } from "./dialogs/ThemeDialog";
import type { ThemeId } from "./theme";
import { PaletteDialog } from "./dialogs/PaletteDialog";
import { SwitchDialog } from "./dialogs/SwitchDialog";
import { buildKeymap, keymapWarnings, type PaletteAction } from "./keys";
import { KeymapContext, useKeymap } from "./hooks/useKeymap";
import { CopyContext } from "./hooks/useCopy";
import { OpenUrlContext, openInBrowser } from "./hooks/useOpenUrl";
import {
  useKeyboard,
  usePaste,
  useRenderer,
  useTerminalDimensions,
} from "@opentui/react";
import type { Selection } from "@opentui/core";
import type { Database } from "bun:sqlite";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { TaskHost } from "./agents/mcp/habi-server";
import {
  fitPermission,
  NOT_SIGNED_IN,
  type Agent,
  type AgentId,
  type Model,
  type SlashCommand,
} from "./agents/types";
import { MainScreen, sidebarFits } from "./screens/MainScreen";
import { WorkspaceScreen } from "./screens/WorkspaceScreen";
import { NewThreadScreen } from "./screens/NewThreadScreen";
import { NameDialog } from "./dialogs/NameDialog";
import { DeleteThreadDialog } from "./dialogs/DeleteThreadDialog";
import { PickDialog } from "./dialogs/PickDialog";
import { TasksScreen } from "./screens/TasksScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { HelpScreen } from "./screens/HelpScreen";
import { ImageScreen } from "./screens/ImageScreen";
import { ProviderDialog } from "./dialogs/ProviderDialog";
import { runInTerminal } from "./hooks/runInTerminal";
import { AddProviderDialog } from "./dialogs/AddProviderDialog";
import { TrackerDialog } from "./dialogs/TrackerDialog";
import { InstallAgentDialog } from "./dialogs/InstallAgentDialog";
import { expandHome, type AgentInstance } from "./agents/instance";
import {
  agentCatalog,
  agentLabel,
  findProvider,
  installSpecFor,
} from "./agents/catalog";
import type { BinaryCheck, InstallRunner, InstallSpec } from "./agents/install";
import { sourceProviders } from "./workspace/source";
import { mkdirSync } from "node:fs";
import { CatchUpScreen } from "./screens/CatchUpScreen";
import { DiffScreen } from "./screens/DiffScreen";
import { DevBanner, useBannerRows } from "./components/DevBanner";
import { QuoteButton, replyText } from "./components/QuoteButton";
import { Toast } from "./components/Toast";
import type { TranscriptView } from "./components/Transcript";
import { Welcome } from "./components/Welcome";
import type { Draft, PromptControl } from "./components/Composer";
import { addLine, takeLine, type Done, type Reviews } from "./workspace/review";
import { diffTarget, shortenMiddle, toolCalls } from "./state/transcript";
import {
  defaultSettings,
  instances,
  isEnabled,
  sourcesOn,
  withEnabled,
  type Settings,
} from "./core/settings";
import { cursorGroup, SIDEBAR_PAGE, sidebarRows } from "./state/sidebar";
import { isEmpty, lastPrompt } from "./state/summary";
import { taskActive } from "./state/tasks";
import { ThemeProvider } from "./hooks/useTheme";
import {
  AppProvider,
  useActions,
  useAgentMeta,
  useAppState,
  useDelivery,
} from "./state/store";
import { AGENT_BUSY } from "./core/protocol";
import type { ClientLink } from "./core/service";
import {
  operationEnded,
  type Action,
  type AppState,
  type Route,
  type Thread,
  queuedText,
} from "./state/types";
import {
  branchPull,
  openPullRequests,
  sourceStatus,
  type PullContext,
  type PullRequest,
} from "./workspace/pulls";
import {
  connectTracker,
  memoryTrackers,
  openIssues,
  removeTracker,
  savedTracker,
  trackers,
  type IssueList,
  type TrackerHost,
  type TrackerId,
  type TrackerValues,
} from "./workspace/issues";
import { placeOf, shortRef } from "./workspace/context";
import { projectFiles } from "./workspace/files";
import type { Launch } from "./workspace/launch";
import { catchUpGit, type CatchUpLoader } from "./workspace/conflicts";
import { workingDiff } from "./workspace/gitdiff";
import {
  copyFallbackMessage,
  hasClipboard,
  hasInlineImages,
  hasKittyKeyboard,
} from "./core/terminal";
import type { GitDiffLoader } from "./components/GitDiffPane";
import { skillNames } from "./workspace/skills";

/** A first start: no threads; the folder habi was started in is the first project (spec decision 2). */
export const emptyState = (
  settings: Settings,
  cwd: string = process.cwd(),
): AppState => ({
  projects: [{ id: crypto.randomUUID(), name: basename(cwd), path: cwd }],
  repositories: [],
  workspaces: [],
  operations: [],
  threads: [],
  activeThreadId: null,
  route: { name: "main" },
  focus: "prompt",
  settings,
  groups: [],
  ungroupedCollapsed: false,
  sidebarCursor: { kind: "group", groupId: null },
  sidebarTab: "all",
  sidebarShown: SIDEBAR_PAGE,
  sidebarFilter: null,
  sidebarMenu: null,
  queuePick: null,
  queues: {},
  capabilities: null,
});

/**
 * main.tsx passes the loaded settings and the settings file. Tests pass fake agents or
 * their own state, and no settingsPath or db, so they never write the user's files.
 */
export function App(props: {
  agents?: Agent[];
  tasks?: TaskHost;
  initialState?: AppState;
  settings?: Settings;
  settingsPath?: string;
  db?: Database;
  link?: ClientLink;
  openPath?: string; // the folder habi was started in
  reconnect?: () => Promise<ClientLink>;
  pulls?: (cwd: string) => Promise<PullRequest[]>;
  trackers?: TrackerHost; // the issue trackers' keychain and network; not set: kept in memory (tests)
  pull?: (cwd: string) => Promise<PullContext>;
  sourceStatus?: typeof sourceStatus; // whether a source control CLI is there and signed in (tests)
  files?: (cwd: string) => Promise<string[]>;
  skillNames?: (cwd: string) => Set<string>;
  gitDiff?: GitDiffLoader;
  reviews?: Reviews; // not set: Ctrl+G only shows changes (tests)
  catchUpGit?: CatchUpLoader;
  openUrl?: (url: string) => void;
  systemCopy?: ((text: string) => Promise<boolean>) | null; // copies without the terminal, beside OSC 52
  makeAgent?: (instance: AgentInstance) => Agent;
  installRunner?: InstallRunner;
  checkBinary?: (spec: InstallSpec) => BinaryCheck | Promise<BinaryCheck>;
  version?: string; // the running habi's
  checkUpdate?: () => Promise<string | null>; // a newer habi, if there is one
  devBuild?: boolean; // started with `bun dev`
}) {
  const agents = useRef(props.agents ?? []).current;
  const trackerHost = useRef(props.trackers ?? memoryTrackers()).current;
  return (
    <AppProvider
      agents={agents}
      initialState={
        props.initialState ?? emptyState(props.settings ?? defaultSettings)
      }
      settingsPath={props.settingsPath ?? null}
      db={props.db ?? null}
      link={props.link}
      openPath={props.openPath}
      reconnect={props.reconnect}
      tasks={props.tasks}
      makeAgent={props.makeAgent}
    >
      <Themed>
        {(onPreviewTheme) => {
          const screens = (
            <Screens
              agents={agents}
              openPath={props.openPath}
              pulls={props.pulls}
              pull={props.pull}
              sourceStatus={props.sourceStatus}
              trackers={trackerHost}
              files={props.files ?? projectFiles}
              skillNames={props.skillNames ?? skillNames}
              gitDiff={props.gitDiff ?? workingDiff}
              reviews={props.reviews}
              catchUpGit={props.catchUpGit ?? catchUpGit}
              openUrl={props.openUrl}
              systemCopy={props.systemCopy}
              makeAgent={props.makeAgent}
              installRunner={props.installRunner}
              checkBinary={props.checkBinary}
              version={props.version}
              checkUpdate={props.checkUpdate}
              onPreviewTheme={onPreviewTheme}
            />
          );
          return (
            <OpenUrlContext.Provider value={props.openUrl ?? openInBrowser}>
              {props.devBuild ? <DevBanner>{screens}</DevBanner> : screens}
            </OpenUrlContext.Provider>
          );
        }}
      </Themed>
    </AppProvider>
  );
}

/** Reads the saved theme from AppState and lets ThemePickScreen preview another live without saving. */
function Themed(props: {
  children: (onPreview: (id: ThemeId | null) => void) => ReactNode;
}) {
  const { settings } = useAppState();
  const [preview, setPreview] = useState<ThemeId | null>(null);
  return (
    <ThemeProvider
      themeId={preview ?? settings.theme}
      glyphMode={settings.glyphs}
    >
      {props.children(setPreview)}
    </ThemeProvider>
  );
}

// The commands habi runs itself (MainScreen), listed when the agent does not list them (the adapter hides /clear).
const SIGN_IN = "\0sign-in"; // the picker's row of an agent that needs a sign-in; never a model id
const habiCommands: SlashCommand[] = [
  {
    name: "clear",
    description: "Start a fresh thread on this folder and agent (habi)",
  },
  { name: "model", description: "Pick the thread's agent or model (habi)" },
  { name: "effort", description: "Pick the thread's reasoning effort (habi)" },
  {
    name: "resume",
    description: "Open an earlier session of this folder (habi)",
  },
  {
    name: "theme",
    description: "Pick a colour theme with live preview (habi)",
  },
  { name: "connect", description: "Sign in or manage agent providers (habi)" },
  { name: "login", description: "Sign in to this thread's agent (habi)" },
  { name: "settings", description: "Open habi settings (habi)" },
  { name: "config", description: "Open habi settings (habi)" },
  { name: "help", description: "Show keyboard shortcuts and help (habi)" },
  { name: "diff", description: "Open the latest edit diff (habi)" },
  {
    name: "tasks",
    description: "List every subagent, running and ended (habi)",
  },
  {
    name: "workspace",
    description:
      "This thread's checkout: branch, git actions, worktrees (habi)",
  },
  {
    name: "catchup",
    description: "Where this thread stands: goal, last turn, conflicts (habi)",
  },
  {
    name: "switch",
    description: "Switch to any thread or project (habi)",
  },
  {
    name: "projects",
    description: "Browse projects and their threads (habi)",
  },
  { name: "logs", description: "Toggle the debug log console (habi)" },
];
// Always include habi's own / commands even before the agent sends its own list, so /help, /config, /model, etc. are always discoverable.
const withHabiCommands = (commands: SlashCommand[]) => [
  ...commands,
  ...habiCommands.filter((l) => !commands.some((c) => c.name === l.name)),
];

/**
 * What a terminal may use of an agent: its label, modes, sign-in and keychain key. Its process belongs to the
 * service, so nothing that could start one here is in the type.
 */
type AgentInfo = Pick<
  Agent,
  | "id"
  | "label"
  | "permissions"
  | "commands"
  | "models"
  | "efforts"
  | "limits"
  | "canSteer"
  | "auth"
  | "apiKey"
>;

type ScreensProps = {
  openPath?: string;
  agents: AgentInfo[];
  pulls?: (cwd: string) => Promise<PullRequest[]>; // not set: the CLIs of the providers that are on
  pull?: (cwd: string) => Promise<PullContext>;
  sourceStatus?: typeof sourceStatus;
  trackers: TrackerHost;
  files: (cwd: string) => Promise<string[]>;
  skillNames: (cwd: string) => Set<string>;
  gitDiff: GitDiffLoader;
  reviews?: Reviews;
  catchUpGit: CatchUpLoader;
  openUrl?: (url: string) => void;
  systemCopy?: ((text: string) => Promise<boolean>) | null;
  makeAgent?: (instance: AgentInstance) => AgentInfo; // an added provider instance (SPEC-providers step 8)
  installRunner?: InstallRunner;
  checkBinary?: (spec: InstallSpec) => BinaryCheck | Promise<BinaryCheck>;
  version?: string;
  checkUpdate?: () => Promise<string | null>;
  onPreviewTheme: (id: ThemeId | null) => void;
};

// The provider and install dialogs sit over whatever screen is open; while one is open, it has the keys.
function Screens(props: ScreensProps) {
  const state = useAppState();
  const { changeSettings, restartAgent, addProvider, removeProvider } =
    useActions();
  const renderer = useRenderer();
  const { width } = useTerminalDimensions();
  const [provider, setProvider] = useState<AgentId | null>(null);
  const [adding, setAdding] = useState(false);
  const [installTarget, setInstallTarget] = useState<{
    id: AgentId;
    spec: InstallSpec;
    planned: boolean;
    reopenProvider?: boolean;
  } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // Any terminal can add or delete an account: this one's list follows the shared settings.
  const accounts = useRef(instances(state.settings).map((p) => p.id));
  useEffect(() => {
    const now = instances(state.settings);
    for (const id of accounts.current) {
      const at = props.agents.findIndex((a) => a.id === id);
      if (at >= 0 && !now.some((p) => p.id === id)) props.agents.splice(at, 1);
    }
    for (const p of now)
      if (props.makeAgent && !props.agents.some((a) => a.id === p.id))
        props.agents.push(props.makeAgent(p));
    accounts.current = now.map((p) => p.id);
    setRefreshKey((k) => k + 1);
  }, [state.settings.providers]);
  const agent = props.agents.find((a) => a.id === provider && a.auth);
  // Check installation and sign-in status on startup, when Settings › Providers opens, and after an install.
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [installed, setInstalled] = useState<Record<string, boolean>>({});
  const onSettings =
    state.route.name === "settings" && !provider && !adding && !installTarget;
  useEffect(() => {
    let live = true;
    for (const a of props.agents) {
      if (!a.auth) continue;
      void Promise.all([
        a.auth.status().catch(() => null),
        a.apiKey?.saved().catch(() => false),
      ]).then(([s, key]) => {
        if (!live) return;
        if (s)
          setInstalled((old) =>
            old[a.id] === s.installed ? old : { ...old, [a.id]: s.installed },
          );
        setStatuses((old) => ({
          ...old,
          [a.id]: !s
            ? "Enter: sign in"
            : !s.installed
              ? "not installed"
              : s.signedIn
                ? "● signed in"
                : key
                  ? "● API key"
                  : "Enter: sign in",
        }));
      });
    }
    return () => void (live = false);
  }, [onSettings, refreshKey, props.agents, state.settings.providers]);
  const providerValues = Object.fromEntries(
    Object.entries(statuses).map(([id, v]) => [
      id,
      isEnabled(state.settings, id) ? v : "○ off",
    ]),
  );
  const isInstalled = (id: AgentId) => installed[id] !== false;

  // Settings › Integrations: each provider's row says whether it is on, and what its CLI still needs.
  const on = sourcesOn(state.settings);
  const onKey = on.join();
  const [sources, setSources] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!onSettings) return;
    let live = true;
    for (const p of sourceProviders) {
      const isOn = on.includes(p.id);
      void (props.sourceStatus ?? sourceStatus)(p, isOn).then((s) => {
        const value = !s.installed
          ? `${isOn ? "● on" : "○ off"} · ${p.cli.binary} not found`
          : !isOn
            ? "○ off"
            : s.account === null
              ? "● on · not signed in"
              : `● signed in${s.account ? ` as ${s.account}` : ""}`;
        if (live) setSources((old) => ({ ...old, [`source-${p.id}`]: value }));
      });
    }
    return () => void (live = false);
  }, [onSettings, refreshKey, onKey]);
  const pulls = useMemo(
    () => props.pulls ?? ((cwd: string) => openPullRequests(cwd, on)),
    [props.pulls, onKey],
  );
  const pull = useMemo(
    () => props.pull ?? ((cwd: string) => branchPull(cwd, on)),
    [props.pull, onKey],
  );

  // Issue trackers: what is set up is in the keychain, so it is read when Settings opens and after a change.
  const [tracker, setTracker] = useState<TrackerId | null>(null);
  const [tracked, setTracked] = useState<
    Partial<Record<TrackerId, TrackerValues | null>>
  >({});
  const { trackers: trackerHost } = props;
  const readTrackers = () =>
    void Promise.all(
      trackers.map(
        async (t) => [t.id, await savedTracker(trackerHost, t.id)] as const,
      ),
    ).then((all) => setTracked(Object.fromEntries(all)));
  useEffect(() => {
    if (state.route.name === "settings") readTrackers();
  }, [state.route.name, refreshKey]);
  const trackerValues = Object.fromEntries(
    trackers.flatMap((t) => {
      const saved = tracked[t.id];
      return saved
        ? [
            [
              `tracker-${t.id}`,
              `● ${saved.site?.replace(/^https:\/\//, "") ?? "connected"}`,
            ],
          ]
        : [];
    }),
  );
  const disconnect = (id: string) => {
    const t = trackers.find((t) => t.id === id)!;
    return removeTracker(trackerHost, t.id).then(
      (was) => (
        readTrackers(),
        was ? `Disconnected ${t.label}.` : `${t.label} is not set up.`
      ),
      (e: Error) => `The keychain did not remove it: ${e.message}`,
    );
  };
  const issues = useCallback(
    (cwd: string) => openIssues(trackerHost, cwd),
    [trackerHost],
  );

  const specForAgent = (id: AgentId): InstallSpec | undefined => {
    const inst = instances(state.settings).find((p) => p.id === id);
    return installSpecFor(id, inst?.agent);
  };

  const openInstall = (id: AgentId, reopenProvider = false) => {
    const spec = specForAgent(id);
    if (!spec) return;
    setProvider(null);
    setInstallTarget({
      id,
      spec,
      planned: !findProvider(id) && !props.agents.some((a) => a.id === id),
      reopenProvider,
    });
  };

  const openProvider = (id: AgentId) => {
    if (props.agents.some((a) => a.id === id && a.auth)) return setProvider(id);
    openInstall(id, false);
  };

  const add = async (instance: AgentInstance, signIn: boolean) => {
    try {
      if (instance.configDir)
        mkdirSync(expandHome(instance.configDir), { recursive: true }); // the dialog makes a folder that is not there
    } catch (error) {
      return `The config folder could not be made: ${(error as Error).message}`;
    }
    const refused = await addProvider(instance);
    if (refused) return refused;
    setAdding(false);
    if (signIn) setProvider(instance.id);
  };
  const remove = async (id: string) => {
    const key = props.agents.find((a) => a.id === id)?.apiKey;
    const refused = await removeProvider(id);
    if (refused) return refused;
    return (
      key?.remove().then(
        () => `Deleted ${id}.`, // its keychain key goes with it
        (e: Error) => `Deleted ${id}, but not its keychain key: ${e.message}`,
      ) ?? `Deleted ${id}.`
    );
  };

  const activeSpec = agent ? specForAgent(agent.id) : undefined;
  const dialogOpen =
    Boolean(agent) || adding || Boolean(installTarget) || Boolean(tracker);
  const keymap = useMemo(
    () => buildKeymap(state.settings.keybindings),
    [state.settings.keybindings],
  );

  return (
    <KeymapContext.Provider value={keymap}>
      <Routed
        {...props}
        pulls={pulls}
        pull={pull}
        providerValues={{ ...providerValues, ...sources, ...trackerValues }}
        onRescan={() => setRefreshKey((k) => k + 1)}
        isInstalled={isInstalled}
        openProvider={openProvider}
        openInstall={(id) => openInstall(id, false)}
        onAddProvider={() => setAdding(true)}
        onDeleteProvider={remove}
        openTracker={setTracker}
        onDeleteTracker={disconnect}
        issues={issues}
        dialogOpen={dialogOpen}
      />
      {tracker && (
        <TrackerDialog
          key={tracker}
          tracker={trackers.find((t) => t.id === tracker)!}
          saved={tracked[tracker]}
          onSave={(values) =>
            connectTracker(trackerHost, tracker, values).finally(readTrackers)
          }
          onClose={() => setTracker(null)}
          width={width}
        />
      )}
      {adding && (
        <AddProviderDialog
          taken={[
            ...agentCatalog.map((a) => a.id),
            ...state.settings.providers.map((p) => p.id),
          ]}
          onAdd={add}
          onClose={() => setAdding(false)}
          width={width}
        />
      )}
      {agent?.auth && (
        <ProviderDialog
          key={agent.id}
          label={agent.label}
          auth={agent.auth}
          apiKey={agent.apiKey}
          enabled={isEnabled(state.settings, agent.id)}
          onToggle={() =>
            changeSettings(
              withEnabled(
                state.settings,
                agent.id,
                !isEnabled(state.settings, agent.id),
              ),
            )
          }
          onRestart={(force) => restartAgent(agent.id, force)}
          terminal={runInTerminal(renderer)}
          onInstall={activeSpec ? () => openInstall(agent.id, true) : undefined}
          docsUrl={activeSpec?.docsUrl}
          openUrl={props.openUrl ?? openInBrowser}
          onClose={() => setProvider(null)}
          width={width}
        />
      )}
      {installTarget && (
        <InstallAgentDialog
          key={installTarget.id}
          spec={installTarget.spec}
          planned={installTarget.planned}
          run={props.installRunner}
          checkBinary={props.checkBinary}
          openUrl={props.openUrl ?? openInBrowser}
          onInstalled={async () => {
            setRefreshKey((k) => k + 1);
            if (installTarget.planned) return;
            const refused = await restartAgent(installTarget.id);
            return refused === AGENT_BUSY
              ? `${installTarget.spec.label} uses the new install after its next start.`
              : refused;
          }}
          onContinue={() => {
            const reopen = installTarget.reopenProvider
              ? installTarget.id
              : null;
            setInstallTarget(null);
            if (reopen) setProvider(reopen);
          }}
          onClose={() => setInstallTarget(null)}
          width={width}
        />
      )}
    </KeymapContext.Provider>
  );
}

// Routed owns the global keys and picks the screen. Screens and components only display.
function Routed(
  props: ScreensProps & {
    pulls: (cwd: string) => Promise<PullRequest[]>;
    pull: (cwd: string) => Promise<PullContext>;
    providerValues: Record<string, string>;
    onRescan: () => void;
    isInstalled: (id: AgentId) => boolean;
    openProvider: (id: AgentId) => void;
    openInstall: (id: AgentId) => void;
    onAddProvider: () => void;
    onDeleteProvider: (id: string) => Promise<string>;
    openTracker: (id: TrackerId) => void;
    onDeleteTracker: (id: string) => Promise<string>;
    issues: (cwd: string) => Promise<IssueList>;
    dialogOpen: boolean;
  },
) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const bannerRows = useBannerRows();
  const state = useAppState();
  const agentMeta = useAgentMeta();
  const { unsent, connection } = useDelivery();
  const {
    dispatch,
    send,
    queue,
    steer,
    sendNow,
    steerQueued,
    takeQueued,
    dismiss,
    respond,
    cancel,
    deleteThread,
    togglePlan,
    changeSettings,
    quit,
    openSession,
    startThread,
    listModels,
    listSessions,
    workspace,
  } = useActions();
  const metaOf = (id: AgentId) => {
    const local = props.agents.find((a) => a.id === id);
    const live = agentMeta[id];
    return {
      commands: live?.commands.length ? live.commands : (local?.commands ?? []),
      models: live?.models.length ? live.models : (local?.models ?? []),
      efforts: live?.efforts.length ? live.efforts : (local?.efforts ?? []),
      limits: live?.limits.length ? live.limits : (local?.limits ?? []),
      canSteer: live ? live.canSteer : (local?.canSteer ?? false),
    };
  };
  const modelName = (t: Thread) =>
    t.model
      ? (metaOf(t.agentId).models.find((m) => m.id === t.model)?.name ??
        t.model)
      : "default model";
  // The picker asks every agent it lists for its models: "" while it waits, else why there are none.
  const [noModels, setNoModels] = useState<Record<AgentId, string>>({});
  const pickFor = state.threads.find(
    (t) => state.route.name === "model-pick" && t.id === state.route.threadId,
  );
  useEffect(() => {
    if (!pickFor) return;
    const { cwd, error } = placeOf(state, pickFor);
    if (error) return;
    for (const { id } of props.agents) {
      if (!isEnabled(state.settings, id) || !props.isInstalled(id)) continue;
      setNoModels((all) => ({ ...all, [id]: "" }));
      void listModels(id, cwd).then((why) =>
        setNoModels(({ [id]: _, ...rest }) =>
          why ? { ...rest, [id]: why } : rest,
        ),
      );
    }
  }, [pickFor?.id]);
  const drafts = useRef<Record<string, Draft>>({}); // thread id → the prompt left in its composer; not state, so typing never re-renders
  const transcriptView = useRef<TranscriptView | null>(null);
  const cursorDiff = useRef<string | undefined>(undefined); // the edit under the transcript's block cursor
  const onCursorDiff = useCallback(
    (id: string | undefined) => void (cursorDiff.current = id),
    [],
  );
  const slashOpen = useRef(false); // the / popup takes Tab and Esc
  const promptControl = useRef<PromptControl | null>(null); // the shown composer: Esc Esc and Ctrl+C clear it
  // SPEC-composer-keys step 36: a first Esc on a filled prompt arms the second for 800 ms.
  const [escArmed, setEscArmed] = useState(false);
  const escTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(escTimer.current), []);
  // SPEC-phase2 step 20, as T3 Code's double press: while agents work, the first Ctrl+C warns for 3 s.
  const [quitWarning, setQuitWarning] = useState("");
  // A newer habi is an alert for 20 s, then the first key hint, until it is installed. Asked again while habi is
  // open; the check itself limits how often it reaches GitHub.
  const [newVersion, setNewVersion] = useState<string | null>(null);
  const [announced, setAnnounced] = useState<string | null>(null);
  const { checkUpdate } = props;
  useEffect(() => {
    if (!checkUpdate) return;
    let live = true;
    const check = () =>
      void checkUpdate().then((version) => live && setNewVersion(version));
    check();
    const timer = setInterval(check, 10 * 60_000);
    return () => ((live = false), clearInterval(timer));
  }, [checkUpdate]);
  useEffect(() => {
    if (!newVersion) return;
    const timer = setTimeout(() => setAnnounced(newVersion), 20_000);
    return () => clearTimeout(timer);
  }, [newVersion]);
  const updateNotice = newVersion
    ? `habi ${newVersion} is out · run habi update`
    : "";
  const [gitPane, setGitPane] = useState(false); // the Ctrl+G pane (SPEC-phase2 step 27); not saved
  const sidebarCrowded =
    gitPane && !sidebarFits(width, state.settings.diffWidth);
  const quitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(quitTimer.current), []);
  // Copy: the mouse is habi's (useMouse), so the terminal cannot select text; habi copies its own highlight with
  // OSC 52 and, on macOS, pbcopy when the mouse is released, and again on ⌘C / Ctrl+Shift+C when the terminal passes those keys on.
  const [note, setNote] = useState("");
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(noteTimer.current), []);
  const tell = (text: string, ms: number) => {
    setNote(text);
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(""), ms);
  };
  const copy = (text: string | undefined) => {
    if (!text?.trim()) return false;
    const done = (copied: boolean) =>
      tell(
        copied
          ? `Copied ${text.length} character${text.length === 1 ? "" : "s"}`
          : (copyFallbackMessage(state.capabilities) ??
              "This terminal did not accept the copy (OSC 52)."),
        copied ? 2000 : 5000,
      );
    const sent =
      hasClipboard(state.capabilities) && renderer.copyToClipboardOSC52(text);
    const system = props.systemCopy?.(text);
    if (sent || !system) done(sent);
    else void system.then(done);
    return true;
  };
  const copyRef = useRef(copy);
  copyRef.current = copy;
  const copyText = useCallback(
    (text: string) => void copyRef.current(text),
    [],
  );
  // Quote: a highlighted part of a reply goes into the prompt, with a button where the mouse was released.
  const [quoteAt, setQuoteAt] = useState<{
    threadId: string;
    text: string;
    x: number;
    y: number;
  } | null>(null);
  useEffect(() => {
    if (!quoteAt) return;
    const timer = setTimeout(() => setQuoteAt(null), 8000);
    return () => clearTimeout(timer);
  }, [quoteAt]);
  const quote = (text: string) => {
    if (!promptControl.current) return;
    promptControl.current.quote(text);
    renderer.clearSelection();
    setQuoteAt(null);
    dispatch({ type: "focus", pane: "prompt" });
  };
  const shownThread = useRef<string | null>(null);
  shownThread.current =
    state.route.name === "main" ? state.activeThreadId : null;
  useEffect(() => {
    const onSelection = (selection: Selection | null) => {
      copyRef.current(selection?.getSelectedText());
      const text = replyText(selection);
      const threadId = shownThread.current;
      setQuoteAt(
        text && threadId && promptControl.current
          ? { threadId, text, ...selection!.focus }
          : null,
      );
    };
    renderer.on("selection", onSelection);
    return () => void renderer.off("selection", onSelection);
  }, [renderer]);
  // A rejected change is named in the prompt: the user says why, or only presses Enter, and the agent is steered.
  const reviewed = (threadId: string, { line }: Done, undone: boolean) => {
    if (!line) return;
    const change = (text: string) => (undone ? takeLine : addLine)(text, line);
    if (promptControl.current && shownThread.current === threadId)
      return promptControl.current.edit(change);
    const draft = drafts.current[threadId];
    drafts.current[threadId] = { ...draft, text: change(draft?.text ?? "") };
  };
  // The prompt of the last Send now, until its turn begins or the user stops it with Esc.
  const [sending, setSending] = useState<{
    threadId: string;
    text: string;
    accepted?: boolean; // the service has put it first
  } | null>(null);
  const queued = (threadId: string, index: number) => {
    const prompt = state.queues[threadId]?.[index];
    return prompt === undefined ? undefined : queuedText(prompt);
  };
  const queue0 = (threadId: string) => queued(threadId, 0);
  const sendingStatus = state.threads.find(
    (t) => t.id === sending?.threadId,
  )?.status;
  const sendingGone =
    sending?.accepted && queue0(sending.threadId) !== sending.text;
  useEffect(() => {
    if (
      sendingGone ||
      (sendingStatus !== "running" && sendingStatus !== "waiting")
    )
      setSending(null);
  }, [sendingStatus, sendingGone]);
  // Why a queued prompt stayed where it was; each time anew, also with the same words.
  const [problem, setProblem] = useState<{ id: number; text: string } | null>(
    null,
  );
  const failed = (why: string | undefined) =>
    why && setProblem({ id: Date.now(), text: why });
  // SPEC-phase2 step 21, as T3 Code: a delete without a confirmation, or a move, can be undone for 5 s (u).
  const [undo, setUndo] = useState<{
    label: string;
    action: Extract<Action, { type: "undo" }>;
  } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(undoTimer.current), []);
  const undoable = (
    label: string,
    back: Omit<Extract<Action, { type: "undo" }>, "type">,
    run: () => void,
  ) => {
    run();
    clearTimeout(undoTimer.current);
    setUndo({ label, action: { type: "undo", ...back } });
    undoTimer.current = setTimeout(() => setUndo(null), 5000);
  };
  const sidebarAction = (action: Action) => {
    if (action.type === "route" && action.route.name === "thread-delete") {
      const { threadId } = action.route;
      const t = state.threads.find((x) => x.id === threadId);
      // A thread with messages (or children) still asks first; an empty one goes at once.
      if (
        t &&
        isEmpty(t) &&
        !state.threads.some((x) => x.parentId === threadId)
      )
        return undoable(
          `Deleted "${t.title}"`,
          {
            threads: [
              {
                thread: t,
                at: state.threads.indexOf(t),
                queue: state.queues[threadId],
              },
            ],
          },
          () => deleteThread(threadId),
        );
    }
    if (action.type === "group-delete") {
      const g = state.groups.find((x) => x.id === action.groupId);
      if (g)
        return undoable(
          `Deleted group "${g.name}"`,
          {
            groups: [{ group: g, at: state.groups.indexOf(g) }],
            moves: state.threads
              .filter((t) => t.groupId === g.id)
              .map((t) => ({ threadId: t.id, from: g.id, to: null })),
          },
          () => dispatch(action),
        );
    }
    if (action.type === "thread-move") {
      const t = state.threads.find((x) => x.id === action.threadId);
      if (t)
        return undoable(
          `Moved "${t.title}"`,
          { moves: [{ threadId: t.id, from: t.groupId, to: action.groupId }] },
          () => dispatch(action),
        );
    }
    dispatch(action);
  };
  const onSlashOpen = useCallback(
    (open: boolean) => void (slashOpen.current = open),
    [],
  );
  const { route, threads, projects } = state;
  const active = threads.findIndex((t) => t.id === state.activeThreadId);
  const thread = threads[active];
  const home = props.openPath ?? process.cwd();

  const launch = useRef<Launch | null>(null); // New Thread's choices
  const screenBack = useRef<(() => boolean) | null>(null); // what Esc does inside a screen of steps
  const newThread = (projectPath?: string) => {
    launch.current = null;
    dispatch({
      type: "route",
      route: projectPath
        ? { name: "new-thread", projectPath }
        : { name: "new-thread" },
    });
  };
  const openSwitcher = (tab?: "all" | "threads" | "projects") =>
    dispatch({
      type: "route",
      route:
        route.name === "switch" && !tab
          ? { name: "main" }
          : { name: "switch", ...(tab ? { tab } : {}) },
    });
  /** The thread New Thread waited for. */
  const showThread = (threadId: string, note?: string) => {
    launch.current = null;
    dispatch({ type: "sidebar-tab", tab: "all" }); // the tab or a filter could hide it
    dispatch({ type: "filter", text: null });
    const groupId = threads.find((t) => t.id === threadId)?.groupId;
    if (state.groups.some((g) => g.id === groupId && g.collapsed))
      dispatch({ type: "group-toggle", groupId: groupId! });
    dispatch({ type: "thread-select", threadId });
    dispatch({ type: "focus", pane: "prompt" });
    dispatch({ type: "route", route: { name: "main" } });
    if (note) tell(note, 10_000);
  };
  const currentAgent = thread
    ? props.agents.find((a) => a.id === thread.agentId)
    : undefined;
  const showPermission = (currentAgent?.permissions.length ?? 1) > 0;
  const cyclePermission = () => {
    if (!thread || !showPermission) return;
    dispatch({
      type: "permission-cycle",
      threadId: thread.id,
      allowed: currentAgent?.permissions,
    });
  };
  const pickModel = () =>
    thread &&
    dispatch({
      type: "route",
      route: { name: "model-pick", threadId: thread.id },
    });
  const pickEffort = () =>
    thread &&
    dispatch({
      type: "route",
      route: { name: "effort-pick", threadId: thread.id },
    });
  const resume = () =>
    thread &&
    dispatch({
      type: "route",
      route: { name: "session-pick", threadId: thread.id },
    });
  const pickTheme = () =>
    dispatch({ type: "route", route: { name: "theme-pick" } });
  const openDiff = () => {
    if (!thread) return;
    const target = diffTarget(
      thread,
      threads.filter((t) => t.parentId === thread.id),
      cursorDiff.current,
    );
    if (target) dispatch({ type: "route", route: { name: "diff", ...target } });
  };
  const toggleGitPane = () => {
    setGitPane(!gitPane);
    dispatch({ type: "focus", pane: gitPane ? "prompt" : "diff" });
  };
  const tasksRunning =
    Boolean(thread) &&
    threads.some(
      (t) => t.parentId === (thread!.parentId ?? thread!.id) && taskActive(t),
    );
  const openWorkspace = () =>
    dispatch({
      type: "route",
      route: { name: "workspace", threadId: thread?.id },
    });
  const openCatchUp = () =>
    thread &&
    dispatch({
      type: "route",
      route: { name: "catchup", threadId: thread.id },
    });
  const showChanges = () => {
    setGitPane(true);
    toRoute("main");
    dispatch({ type: "focus", pane: "diff" });
  };
  // Reads the disk, so not on every streamed word.
  const place = useMemo(
    () => (thread ? placeOf(state, thread) : undefined),
    [
      state.projects,
      state.workspaces,
      thread?.projectId,
      thread?.workspaceId,
      thread?.subdir,
      thread?.task?.worktree,
      thread?.status,
    ],
  );
  const toggleTasks = () =>
    tasksRunning &&
    dispatch({
      type: "focus",
      pane: state.focus === "tasks" ? "prompt" : "tasks",
    });
  const toggleSidebar = () => {
    // The start page has no sidebar: open the latest thread with the list in focus.
    if (!thread) {
      const latest = threads.findLast((t) => !t.parentId);
      if (!latest) return;
      dispatch({ type: "thread-select", threadId: latest.id });
      if (!state.settings.sidebarOpen)
        changeSettings({ ...state.settings, sidebarOpen: true });
      return dispatch({ type: "focus", pane: "sidebar" });
    }
    // SPEC-phase2 step 26: Ctrl+B hides/shows the sidebar on wide terminals (saved in settings);
    // under 90 columns it toggles the sidebar view in place of the transcript.
    if (width < 90)
      return dispatch({
        type: "focus",
        pane: state.focus === "sidebar" ? "prompt" : "sidebar",
      });
    // The Ctrl+G pane hides the sidebar when both do not fit: Ctrl+B then closes that pane to show it.
    if (sidebarCrowded) {
      setGitPane(false);
      if (state.focus === "diff") dispatch({ type: "focus", pane: "prompt" });
    }
    const next = sidebarCrowded || !state.settings.sidebarOpen;
    changeSettings({ ...state.settings, sidebarOpen: next });
    if (!next && state.focus === "sidebar")
      dispatch({ type: "focus", pane: "transcript" });
  };
  const toRoute = (name: "main" | "help" | "settings" | "tasks") =>
    dispatch({ type: "route", route: { name } });
  // Help and settings opened from a screen of steps go back to it.
  const under = useRef<Route>({ name: "main" });
  const toggleRoute = (name: "help" | "settings") => {
    if (route.name === name)
      return dispatch({ type: "route", route: under.current });
    const keeps = route.name === "new-thread" || route.name === "workspace";
    under.current = keeps ? route : { name: "main" };
    toRoute(name);
  };
  // The command palette's actions (SPEC-phase2 step 23): the same handlers as their keys.
  const runAction = (action: PaletteAction) => {
    toRoute("main");
    const run: Record<PaletteAction, () => unknown> = {
      "new-thread": () => newThread(),
      switch: () => openSwitcher("all"),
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
      tasks: toggleTasks,
      "task-list": () => toRoute("tasks"),
      workspace: openWorkspace,
      catchup: openCatchUp,
    };
    run[action]();
  };

  const availableAgents = props.agents.filter(
    (a) => isEnabled(state.settings, a.id) && props.isInstalled(a.id),
  );
  const hasAnyInstalled = props.agents.some((a) => props.isInstalled(a.id));
  const allInstalledOff = hasAnyInstalled && availableAgents.length === 0;
  const noInstalledAgents =
    props.agents.some((a) => Boolean(a.auth)) && !hasAnyInstalled;
  const installableAgents = props.agents
    .filter((a) => !props.isInstalled(a.id))
    .flatMap((a) => {
      const inst = instances(state.settings).find((p) => p.id === a.id);
      const spec = installSpecFor(a.id, inst?.agent);
      return spec
        ? [
            {
              id: a.id,
              label: a.label,
              binary: spec.binary,
              docsUrl: spec.docsUrl,
            },
          ]
        : [];
    });

  const keymap = useKeymap();
  const muxWarnings = useMemo(
    () => keymapWarnings(keymap, state.capabilities),
    [keymap, state.capabilities],
  );
  // A paste belongs in the prompt, also while the conversation or another pane has the focus. The filter keeps its own.
  usePaste((event) => {
    const control = promptControl.current;
    if (!control || props.dialogOpen || route.name !== "main") return;
    if (state.focus === "prompt" || state.sidebarMenu) return;
    if (renderer.currentFocusedEditor) return; // the thread filter
    control.paste(event);
    dispatch({ type: "focus", pane: "prompt" });
  });
  // NOTE: OpenTUI has no automatic Tab order: the app decides what is focused.
  useKeyboard((key) => {
    const handled = () => key.preventDefault();
    if (
      keymap.matches(key, "copy") &&
      copy(renderer.getSelection()?.getSelectedText())
    )
      return handled();
    if (quoteAt) setQuoteAt(null); // the button goes with the next key; the highlight stays
    if (
      keymap.matches(key, "quote") &&
      route.name === "main" &&
      !props.dialogOpen &&
      promptControl.current
    ) {
      handled();
      const last = thread?.messages.findLast(
        (m) => m.role === "agent" && m.text.trim(),
      );
      const highlight = renderer.getSelection();
      if (highlight?.getSelectedText().trim()) {
        const text = replyText(highlight);
        return text
          ? quote(text)
          : tell("Only text from a reply can be quoted.", 3000);
      }
      return last?.role === "agent"
        ? quote(last.text)
        : tell("No reply to quote yet.", 2000);
    }
    if (
      undo &&
      keymap.matches(key, "undo") &&
      state.focus !== "prompt" &&
      route.name === "main"
    ) {
      handled();
      dispatch(undo.action);
      return setUndo(null);
    }
    if (keymap.matches(key, "quit")) {
      // A filled prompt is cleared first (as Claude Code and Pi); ↑ brings it back.
      if (
        route.name === "main" &&
        !props.dialogOpen &&
        state.focus === "prompt" &&
        promptControl.current?.filled()
      )
        return (handled(), promptControl.current.clear());
      const busy = state.threads.filter(
        (t) => t.status === "running" || t.status === "waiting",
      ).length;
      if (!busy || quitWarning) return void quit();
      setQuitWarning(
        `Press ${keymap.displayKeys("quit")} again to quit · ${busy} agent${busy === 1 ? "" : "s"} running`,
      );
      quitTimer.current = setTimeout(() => setQuitWarning(""), 3000);
      return;
    }
    if (props.dialogOpen) return; // the provider or install dialog has the keys
    if (
      !thread &&
      route.name === "main" &&
      noInstalledAgents &&
      key.name === "i"
    )
      return (handled(), newThread());
    // Sign in to this thread's agent (/connect, /login, or legacy F4).
    if (keymap.matches(key, "sign-in") && thread && route.name === "main")
      return (handled(), props.openProvider(thread.agentId));
    if (keymap.matches(key, "logs"))
      return (handled(), renderer.console.toggle());
    // Plain "?" opens help outside text inputs; F1 or a custom chord works anywhere.
    const isPlainQuestion =
      (key.name === "?" || key.sequence === "?") &&
      !key.ctrl &&
      !key.meta &&
      !key.super;
    const allowHelpKey =
      !isPlainQuestion ||
      route.name === "help" ||
      (route.name === "main" &&
        state.focus !== "prompt" &&
        state.sidebarFilter === null);
    if (allowHelpKey && keymap.matches(key, "help"))
      return (handled(), toggleRoute("help"));
    if (keymap.matches(key, "settings"))
      return (handled(), toggleRoute("settings"));
    if (keymap.matches(key, "diff") && route.name === "diff")
      return (handled(), dispatch({ type: "route", route: { name: "main" } }));
    if (keymap.matches(key, "diff") && route.name === "main" && thread)
      return (handled(), openDiff());
    if (keymap.matches(key, "palette"))
      return (
        handled(),
        dispatch({
          type: "route",
          route: { name: route.name === "palette" ? "main" : "palette" },
        })
      );
    if (keymap.matches(key, "switch")) return (handled(), openSwitcher());
    // Every route other than main goes back to main on Esc (spec section 5.4, rule 1); one with steps, a step first.
    if (keymap.matches(key, "git-diff") && route.name === "catchup")
      return (handled(), showChanges());
    if (route.name !== "main") {
      if (!keymap.matches(key, "back")) return;
      handled();
      if (route.name === "help" || route.name === "settings")
        return toggleRoute(route.name);
      if (!screenBack.current?.())
        dispatch({ type: "route", route: { name: "main" } });
      return;
    }
    if (
      slashOpen.current &&
      (keymap.matches(key, "focus-next") || keymap.matches(key, "back"))
    )
      return; // Composer's / popup has them
    // Esc rules 4 and 5 of spec section 5.4; rule 3 (reject an approval) is in ApprovalBar.
    if (keymap.matches(key, "back") && state.sidebarMenu)
      return (handled(), dispatch({ type: "sidebar-menu", at: null }));
    if (keymap.matches(key, "back") && state.queuePick !== null)
      return (handled(), dispatch({ type: "queue-pick", index: null }));
    if (keymap.matches(key, "back") && thread) {
      if (state.focus === "sidebar" && state.sidebarFilter !== null)
        return (handled(), dispatch({ type: "filter", text: null }));
      if (state.focus !== "prompt")
        return (handled(), dispatch({ type: "focus", pane: "prompt" }));
      // A shown approval takes Esc (ApprovalBar rejects it); else Esc stops this turn and its children's (SPEC-v2 section 7).
      const children = state.threads.filter((t) => t.parentId === thread.id);
      if (thread.approval || children.some((t) => t.approval)) return;
      // A child counts while its task runs, also when it still waits for its folder (SPEC-v2 step 10).
      const stop = [
        ...(thread.status === "running" ||
        thread.waitingCheckout ||
        taskActive(thread)
          ? [thread]
          : []),
        ...children.filter(taskActive),
      ];
      if (stop.length)
        return (handled(), setSending(null), stop.forEach((t) => cancel(t.id)));
      // Nothing to stop in a subagent's thread: Esc goes back to its parent (PLAN-inline-subagents phase 2).
      if (thread.parentId)
        return (
          handled(),
          dispatch({ type: "thread-select", threadId: thread.parentId })
        );
      if (promptControl.current?.filled()) {
        handled();
        clearTimeout(escTimer.current);
        if (escArmed)
          return (setEscArmed(false), promptControl.current.clear());
        setEscArmed(true);
        escTimer.current = setTimeout(() => setEscArmed(false), 800);
        return;
      }
    }
    if (keymap.matches(key, "focus-next"))
      return (
        handled(),
        dispatch({
          type: "focus-cycle",
          dir: 1,
          skipSidebar:
            width >= 90 ? !state.settings.sidebarOpen || sidebarCrowded : false,
          diffPane: gitPane,
          tasks: tasksRunning,
        })
      );
    if (keymap.matches(key, "focus-prev"))
      return (
        handled(),
        dispatch({
          type: "focus-cycle",
          dir: -1,
          skipSidebar:
            width >= 90 ? !state.settings.sidebarOpen || sidebarCrowded : false,
          diffPane: gitPane,
          tasks: tasksRunning,
        })
      );
    if (keymap.matches(key, "threads")) return (handled(), toggleSidebar());
    if (keymap.matches(key, "git-diff") && thread)
      return (handled(), toggleGitPane());
    if (keymap.matches(key, "tasks")) return (handled(), toggleTasks());
    if (keymap.matches(key, "new-thread")) return (handled(), newThread());
    if (keymap.matches(key, "permission"))
      return (handled(), cyclePermission());
    if (keymap.matches(key, "plan") && thread)
      return (handled(), togglePlan(thread.id));
    if (keymap.matches(key, "model") && thread) return (handled(), pickModel());
  });

  if (width < 80 || height - bannerRows < 24) {
    return (
      <text>
        habi needs 80x{24 + bannerRows} (now {width}x{height})
      </text>
    );
  }

  if (route.name === "new-thread") {
    return (
      <NewThreadScreen
        initialPath={route.projectPath}
        // On the start page the folder habi was started in comes first.
        projects={
          thread
            ? projects
            : projects.toSorted(
                (a, b) => Number(b.path === home) - Number(a.path === home),
              )
        }
        launch={launch}
        back={screenBack}
        agents={props.agents.map((a) => ({
          id: a.id,
          label: a.label,
          ...(!props.isInstalled(a.id)
            ? { off: "Not installed" as const }
            : isEnabled(state.settings, a.id)
              ? {}
              : { off: "Off in Settings" as const }),
        }))}
        defaultAgent={state.settings.defaultAgent}
        groupId={cursorGroup(state)}
        operations={state.operations}
        threadIds={threads.map((t) => t.id)}
        workspace={workspace}
        onReady={showThread}
        installable={installableAgents}
        allOff={allInstalledOff}
        inactive={props.dialogOpen}
        onInstallAgent={props.openInstall}
        onOpenSettings={() => toggleRoute("settings")}
      />
    );
  }

  if (route.name === "settings")
    return (
      <SettingsScreen
        settings={state.settings}
        onChange={changeSettings}
        onOpenProvider={(id: string) => props.openProvider(id as AgentId)}
        inactive={props.dialogOpen}
        providerValues={props.providerValues}
        onRescan={props.onRescan}
        onAddProvider={props.onAddProvider}
        onDeleteProvider={props.onDeleteProvider}
        onOpenTracker={(id: string) => props.openTracker(id as TrackerId)}
        onDeleteTracker={props.onDeleteTracker}
      />
    );
  if (route.name === "workspace")
    return (
      <WorkspaceScreen
        state={state}
        thread={threads.find((t) => t.id === route.threadId)}
        open={route.open}
        back={screenBack}
        workspace={workspace}
        dispatch={dispatch}
        pull={props.pull}
        openUrl={props.openUrl ?? openInBrowser}
        onShowChanges={showChanges}
        inactive={props.dialogOpen}
      />
    );
  if (route.name === "catchup")
    return (
      <CatchUpScreen
        state={state}
        thread={threads.find((t) => t.id === route.threadId)}
        load={props.catchUpGit}
        gitDiffKey={keymap.displayKeys("git-diff")}
        width={width}
        inactive={props.dialogOpen}
      />
    );
  if (route.name === "tasks") {
    const open = (threadId: string) => {
      dispatch({ type: "thread-select", threadId });
      dispatch({ type: "focus", pane: "prompt" });
      toRoute("main");
    };
    return (
      <TasksScreen
        threads={threads}
        projects={projects}
        width={width}
        inactive={props.dialogOpen}
        onOpen={open}
        onStop={cancel}
      />
    );
  }
  if (route.name === "help")
    return <HelpScreen width={width} warnings={muxWarnings} />;
  if (route.name === "image")
    return (
      <ImageScreen
        image={route.image}
        width={width}
        height={height - bannerRows}
        inlineImages={hasInlineImages(state.capabilities)}
      />
    );
  if (route.name === "diff") {
    const { threadId, toolCallId } = route;
    const call = toolCalls(
      threads.find((t) => t.id === threadId)?.messages ?? [],
    ).find((c) => c.id === toolCallId);
    return <DiffScreen call={call} />;
  }

  const toMain = () => dispatch({ type: "route", route: { name: "main" } });
  const modelOf = (t: Thread): [provider: string, model: string] => [
    instances(state.settings).find((p) => p.id === t.agentId)?.name ??
      agentLabel(t.agentId),
    t.model ? modelName(t) : "default",
  ];
  // Floating dialogs over MainScreen keep spatial context visible behind them; MainScreen gets focus=null while open.
  let overlayDialog: ReactNode = null;
  if (route.name === "palette") {
    overlayDialog = <PaletteDialog dialogWidth={width} onRun={runAction} />;
  } else if (route.name === "switch") {
    overlayDialog = (
      <SwitchDialog
        threads={threads}
        projects={projects}
        workspaces={state.workspaces}
        groups={state.groups}
        activeThreadId={state.activeThreadId}
        modelOf={modelOf}
        initialTab={route.tab}
        dialogWidth={width}
        reduceMotion={state.settings.reduceMotion}
        back={screenBack}
        onSelectThread={(threadId) => showThread(threadId)}
        onNewInProject={(projectPath) => newThread(projectPath)}
        onOpenFolder={() => newThread()}
      />
    );
  } else if (route.name === "waiting") {
    overlayDialog = (
      <PickDialog
        dialogWidth={width}
        title="Waiting for you"
        verb="open"
        empty="Nothing is waiting any more."
        choices={threads
          .filter((t) => t.status === "waiting")
          .map((t) => {
            const from = t.parentId
              ? `subagent of ${threads.find((p) => p.id === t.parentId)?.title ?? "?"}`
              : (projects.find((p) => p.id === t.projectId)?.name ?? "?");
            return {
              id: t.id,
              name: shortenMiddle(
                `${t.title} · ${from}`,
                Math.min(64, width - 4) - 16,
              ), // borders, padding, cursor, "  (now)"
            };
          })}
        current={thread?.id ?? null}
        onPick={(threadId) => {
          if (!threadId) return;
          dispatch({ type: "thread-select", threadId });
          dispatch({ type: "focus", pane: "prompt" }); // its approval bar has the keys
          toMain();
        }}
      />
    );
  } else if (route.name === "theme-pick") {
    overlayDialog = (
      <ThemeDialog
        current={state.settings.theme}
        dialogWidth={width}
        onPreview={props.onPreviewTheme}
        onPick={(theme) => (
          changeSettings({ ...state.settings, theme }),
          toMain()
        )}
      />
    );
  } else if (route.name === "group-name") {
    const { groupId } = route;
    const group = state.groups.find((g) => g.id === groupId);
    overlayDialog = (
      <NameDialog
        dialogWidth={width}
        title={group ? "Rename group" : "New group"}
        label="Group name"
        placeholder="e.g. auth"
        initialName={group?.name ?? ""}
        onSave={(name) => {
          if (!name.trim()) return; // an empty name is ignored and the screen stays
          dispatch(
            groupId
              ? { type: "group-rename", groupId, name }
              : { type: "group-create", id: crypto.randomUUID(), name },
          );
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
      const ownModels = metaOf(target.agentId).models;
      const idle = target.status !== "running" && target.status !== "waiting";
      const others = idle
        ? props.agents.filter(
            (a) =>
              a.id !== target.agentId &&
              isEnabled(state.settings, a.id) &&
              props.isInstalled(a.id),
          )
        : [];
      const currentModel = target.model ?? "";
      const choicesOf = (id: string, label: string, models: Model[]) =>
        models.map((m) => {
          // OpenCode's names start with the provider that serves the model: "Anthropic / Claude …".
          const cut = m.name.indexOf(" / ");
          return {
            id: `${id}\n${m.id}`,
            group: cut > 0 ? `${label} · ${m.name.slice(0, cut)}` : label,
            name: cut > 0 ? m.name.slice(cut + 3) : m.name,
          };
        });
      const ownLabel = own?.label ?? target.agentId;
      const listed = [
        ...(ownModels.some((m) => m.id === currentModel)
          ? []
          : [
              {
                id: `${target.agentId}\n${currentModel}`,
                group: ownLabel,
                name: currentModel || "default model",
              },
            ]),
        ...choicesOf(target.agentId, ownLabel, ownModels),
        ...others.flatMap((a) => {
          const { models } = metaOf(a.id);
          if (models.length) return choicesOf(a.id, a.label, models);
          const why = noModels[a.id];
          if (why === NOT_SIGNED_IN)
            return {
              id: `${a.id}\n${SIGN_IN}`,
              group: a.label,
              name: "Sign in to see its models",
            };
          return {
            id: `${a.id}\n`,
            group:
              why === undefined
                ? a.label
                : `${a.label} · ${why || `Loading models…`}`,
            name: "default model",
          };
        }),
      ];
      const byGroup = [...Map.groupBy(listed, (c) => c.group).values()]
        .flat()
        .map((c) => ({
          ...c,
          also: findProvider(c.id.split("\n")[0]!)?.binary, // agy: Antigravity
        }));
      // The models of the threads used last, this thread's own first.
      const lastUsed = (t: Thread) => lastPrompt(t) ?? 0;
      const recent = [
        ...new Set([
          `${target.agentId}\n${currentModel}`,
          ...threads
            .filter((t) => t.model)
            .sort((a, b) => lastUsed(b) - lastUsed(a))
            .map((t) => `${t.agentId}\n${t.model}`),
        ]),
      ]
        .flatMap((id) => listed.find((c) => c.id === id) ?? [])
        .slice(0, 5)
        .map((c) => ({
          id: c.id,
          group: "Recent",
          name: `${c.name} · ${c.group}`,
          shortcut: true,
        }));
      const choices = recent.length > 1 ? [...recent, ...byGroup] : byGroup;
      const pick = (id: string | null) => {
        const [agentId, model] = (id ?? "").split("\n") as [string, string];
        if (model === SIGN_IN) return (toMain(), props.openProvider(agentId));
        const to = props.agents.find((a) => a.id === agentId);
        if (agentId === target.agentId)
          model && dispatch({ type: "thread-model", threadId, model });
        else if (to)
          dispatch({
            type: "thread-agent",
            threadId,
            agentId,
            model: model || undefined,
            allowed: to.permissions,
            from: own?.label ?? target.agentId,
            to: to.label,
          });
        if (to && metaOf(agentId).efforts.length)
          dispatch({ type: "route", route: { name: "effort-pick", threadId } });
        else toMain();
      };
      overlayDialog = (
        <PickDialog
          dialogWidth={width}
          empty="The agent has not listed its models yet (they come with the first turn)."
          title="Agent and model"
          highlightOnly
          description={
            !idle
              ? "Change models now. Switch agents after the current turn ends."
              : others.length
                ? "Pick a model under another agent to switch this thread. Your next message includes recent chat history."
                : "Install or enable another agent in Settings › Providers to switch."
          }
          verb="select"
          search="Search models…"
          choices={choices}
          current={`${target.agentId}\n${target.model ?? ""}`}
          onPick={pick}
        />
      );
    }
  } else if (
    route.name === "move-thread" ||
    route.name === "thread-name" ||
    route.name === "thread-delete" ||
    route.name === "effort-pick" ||
    route.name === "session-pick"
  ) {
    const { threadId } = route;
    const target = threads.find((t) => t.id === threadId);
    if (!target) return <text>The thread no longer exists. Press Esc.</text>;
    if (route.name === "thread-name") {
      overlayDialog = (
        <NameDialog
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
        <DeleteThreadDialog
          dialogWidth={width}
          title={target.title}
          childCount={
            state.threads.filter((t) => t.parentId === threadId).length
          }
          onDelete={() => (deleteThread(threadId), toMain())}
          onKeep={toMain}
        />
      );
    } else if (route.name === "session-pick") {
      const at = placeOf(state, target);
      const open = new Set(threads.map((t) => t.sessionId));
      // Sessions open in a thread already are left out: a second thread on one session would fight over it.
      const load = async () => {
        if (at.error) throw new Error(at.error);
        return (await listSessions(target.agentId, at.cwd)).filter(
          (s) => !open.has(s.sessionId),
        );
      };
      overlayDialog = (
        <SessionPickDialog
          key={threadId}
          dialogWidth={width}
          load={load}
          onPick={(session) =>
            openSession(target.projectId, target.agentId, session, {
              workspaceId: target.workspaceId,
              subdir: target.subdir,
            })
          }
        />
      );
    } else if (route.name === "effort-pick") {
      const efforts = metaOf(target.agentId).efforts;
      overlayDialog = (
        <PickDialog
          dialogWidth={width}
          key={`effort-${threadId}-${target.agentId}`}
          highlightOnly
          empty="The agent lists no effort levels for this model (yet: they come with the first turn)."
          title={`Effort for "${target.title}"`}
          verb="pick"
          choices={efforts}
          current={target.effort ?? null}
          onPick={(effort) => (
            effort && dispatch({ type: "thread-effort", threadId, effort }),
            toMain()
          )}
        />
      );
    } else {
      overlayDialog = (
        <PickDialog
          dialogWidth={width}
          title={`Move "${target.title}" to`}
          verb="move"
          choices={[
            ...state.groups.map((g) => ({
              id: g.id as string | null,
              name: g.name,
            })),
            { id: null, name: "Ungrouped" },
          ]}
          current={target.groupId}
          onPick={(groupId) => (
            sidebarAction({ type: "thread-move", threadId, groupId }),
            toMain()
          )}
        />
      );
    }
  }

  if (!thread) {
    return (
      <>
        <Welcome
          title="habi"
          subtitle="Run coding agents in your terminal"
          rows={[
            ...(connection
              ? [["service", connection] as [string, string]]
              : []),
            ["folder", shortenMiddle(home.replace(homedir(), "~"), width - 16)],
            ...(props.version
              ? [["version", props.version] as [string, string]]
              : []),
            ...(updateNotice
              ? [["update", updateNotice] as [string, string]]
              : []),
            ...(noInstalledAgents
              ? [
                  ["agents", "none installed · press i to install"] as [
                    string,
                    string,
                  ],
                ]
              : []),
          ]}
          tips={[
            ...(noInstalledAgents
              ? [["i", "install an agent"] as [string, string]]
              : [["Ctrl+N", "start a thread"] as [string, string]]),
            ...(threads.length
              ? [
                  ["Ctrl+F", "switch thread or project"] as [string, string],
                  ["Ctrl+B", "other threads"] as [string, string],
                ]
              : projects.length > 1
                ? [["Ctrl+F", "projects"] as [string, string]]
                : []),
            ["Ctrl+K", "command palette"],
            ["Ctrl+,", "settings"],
            ["Ctrl+C", "quit"],
          ]}
        />
        {overlayDialog}
      </>
    );
  }

  const changed = place?.workspace?.changed;
  const gitWork = state.operations.findLast((o) => !operationEnded(o));
  // The bar has one line, so the toast says it in full.
  const toast =
    place?.error ??
    (changed
      ? `Workspace branch changed externally: ${changed.from} → ${changed.to}. Open /workspace to continue on it.`
      : "");
  const checkoutAlert = thread.waitingCheckout
    ? "Waiting for shared checkout · Esc stops waiting"
    : place?.error
      ? "Folder problem · /workspace"
      : changed
        ? "Branch changed · /workspace"
        : gitWork
          ? `git works: ${gitWork.kind} ${gitWork.branch ? shortRef(gitWork.branch) : ""} · /workspace`
          : "";
  return (
    <>
      <CopyContext.Provider value={copyText}>
        <MainScreen
          width={width}
          projects={projects}
          threads={threads}
          activeIndex={active}
          sidebarOpen={state.settings.sidebarOpen}
          sidebarWidth={state.settings.sidebarWidth}
          onSidebarWidth={(sidebarWidth) =>
            changeSettings({ ...state.settings, sidebarWidth })
          }
          diffWidth={state.settings.diffWidth}
          onDiffWidth={(diffWidth) =>
            changeSettings({ ...state.settings, diffWidth })
          }
          thinking={state.settings.thinking}
          reduceMotion={state.settings.reduceMotion}
          density={state.settings.density}
          inlineImages={hasInlineImages(state.capabilities)}
          kittyKeyboard={hasKittyKeyboard(state.capabilities)}
          place={place!}
          gitPane={gitPane ? props.gitDiff : undefined}
          reviews={props.reviews}
          onReviewed={(done, undone) => reviewed(thread.id, done, undone)}
          onPickCompare={() =>
            dispatch({
              type: "route",
              route: {
                name: "workspace",
                threadId: thread.id,
                open: "compare",
              },
            })
          }
          onOpenWorkspace={openWorkspace}
          onCatchUp={openCatchUp}
          onToggleSidebar={toggleSidebar}
          focus={props.dialogOpen || overlayDialog ? null : state.focus} // a dialog over it has the keys
          agentOff={!isEnabled(state.settings, thread.agentId)}
          alert={
            quitWarning ||
            connection ||
            note ||
            (escArmed ? "Esc again to clear the prompt" : "") ||
            (undo ? `${undo.label} · u undo` : "") ||
            checkoutAlert ||
            keymap.errors[0] ||
            muxWarnings[0] ||
            (newVersion !== announced ? updateNotice : "")
          }
          version={props.version}
          updateHint={
            newVersion ? `${newVersion} is out: habi update` : undefined
          }
          drafts={drafts.current}
          unsent={unsent}
          onDismissUnsent={dismiss}
          queue={state.queues[thread.id] ?? []}
          overlaps={state.overlapWarnings?.[thread.id]}
          sidebarRows={sidebarRows(state)}
          sidebarCursor={state.sidebarCursor}
          sidebarTab={state.sidebarTab}
          sidebarFilter={state.sidebarFilter}
          sidebarMenu={state.sidebarMenu}
          queuePick={state.queuePick}
          onSidebarAction={sidebarAction}
          onFocus={(pane) => dispatch({ type: "focus", pane })}
          onCursorDiff={onCursorDiff}
          commands={withHabiCommands(metaOf(thread.agentId).commands)}
          agentCommandsPending={metaOf(thread.agentId).commands.length === 0}
          claude={
            (instances(state.settings).find((p) => p.id === thread.agentId)
              ?.agent ?? thread.agentId) === "claude"
          }
          onSlashOpen={onSlashOpen}
          pulls={props.pulls}
          issues={props.issues}
          files={props.files}
          skillNames={props.skillNames}
          promptControl={promptControl}
          transcriptView={transcriptView}
          onNewThread={() => newThread()}
          onDraftChange={(id, draft) => (drafts.current[id] = draft)}
          onStart={() => startThread(thread.id)}
          onSend={(text, images) => send(thread.id, text, images)}
          onQueue={(text, images) => queue(thread.id, text, images)}
          canSteer={metaOf(thread.agentId).canSteer}
          followUp={state.settings.followUp}
          onSteer={(text) => steer(thread.id, text)}
          sendingNow={
            sending?.threadId === thread.id &&
            queue0(thread.id) === sending.text
          }
          onSteerQueued={(index) =>
            void steerQueued(thread.id, index).then(failed)
          }
          onSendNow={(index) => {
            const text = queued(thread.id, index);
            if (text === undefined) return;
            setSending({ threadId: thread.id, text });
            void sendNow(thread.id, index).then((why) => {
              setSending((s) => (why || !s ? null : { ...s, accepted: true }));
              failed(why);
            });
          }}
          onEditQueued={(index) => takeQueued(thread.id, index)}
          onDeleteQueued={(index) =>
            dispatch({
              type: "queue-remove",
              threadId: thread.id,
              index,
              text: queued(thread.id, index),
            })
          }
          onRespond={respond}
          onStopTask={cancel}
          permission={fitPermission(
            thread.permission,
            currentAgent?.permissions,
          )}
          showPermission={showPermission}
          onCyclePermission={cyclePermission}
          onTogglePlan={() => togglePlan(thread.id)}
          workspaces={state.workspaces}
          modelOf={modelOf}
          model={(() => {
            const meta = metaOf(thread.agentId);
            const name = modelName(thread);
            return thread.effort
              ? `${name} · ${meta.efforts.find((e) => e.id === thread.effort)?.name ?? thread.effort}`
              : name;
          })()}
          onPickModel={pickModel}
          onPickEffort={pickEffort}
          onResume={resume}
          onPickTheme={pickTheme}
          onOpenHelp={() =>
            dispatch({ type: "route", route: { name: "help" } })
          }
          onOpenSettings={() =>
            dispatch({ type: "route", route: { name: "settings" } })
          }
          onConnect={() => props.openProvider(thread.agentId)}
          onOpenDiff={openDiff}
          onToggleLogs={() => renderer.console.toggle()}
          onOpenTasks={() => toRoute("tasks")}
          onOpenSwitch={openSwitcher}
          limits={metaOf(thread.agentId).limits}
          onClear={() =>
            dispatch({
              type: "thread-create",
              id: crypto.randomUUID(),
              projectId: thread.projectId,
              agentId: thread.agentId,
              workspaceId: thread.workspaceId,
              subdir: thread.subdir,
              allowed: currentAgent?.permissions,
            })
          }
        />
      </CopyContext.Provider>
      {quoteAt?.threadId === thread.id && !props.dialogOpen && (
        <QuoteButton
          x={quoteAt.x}
          y={quoteAt.y}
          onClick={() => quote(quoteAt.text)}
        />
      )}
      {toast && <Toast key={`${thread.id} ${toast}`} text={toast} />}
      {problem && <Toast key={`problem-${problem.id}`} text={problem.text} />}
      {overlayDialog}
    </>
  );
}
