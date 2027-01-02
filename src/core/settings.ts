// User settings: their shapes, the list the settings screen draws from, and the file (spec F-45).
import { rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  agentCatalog,
  instanceProviders,
  providerRegistry,
} from "../agents/catalog";
import { expandHome, type AgentInstance } from "../agents/instance";
import {
  permissionModes,
  type AgentId,
  type PermissionMode,
} from "../agents/types";
import { buildKeymap } from "../keys";
import { themeOptions, type GlyphMode, type ThemeId } from "../theme";
import { trackers } from "../workspace/issues";
import { sourceProviders } from "../workspace/source";

export type Settings = {
  notifyApprovals: boolean; // alert when a background thread needs approval
  notifyTurnEnd: boolean; // alert when a background thread finishes or fails
  notifyFallback: NotifyFallback; // when the terminal lacks OSC 9/777 notifications (SPEC-phase3 step 19)
  theme: ThemeId; // "auto" (Midnight/Daylight) or one of the 10 curated developer themes
  glyphs: GlyphMode; // "unicode" or "ascii" symbols (SPEC-phase3 step 27)
  density: Density; // "comfortable" or "compact" spacing (SPEC-phase3 step 28)
  defaultPermission: PermissionMode; // for a new thread
  defaultPlan: boolean; // plan mode for a new thread
  defaultAgent: AgentId; // the agent the new-thread screen starts with
  followUp: FollowUp; // what Enter does while a turn runs; Cmd/Ctrl+Enter does the other (SPEC-v1 step 13)
  thinking: Thinking; // "show": thinking blocks start open (SPEC-phase2 step 30c)
  reduceMotion: boolean; // no spinner or shimmer (SPEC-phase2 step 30d)
  sidebarOpen: boolean; // whether the thread sidebar is shown on wide terminals (SPEC-phase2 step 26)
  sidebarWidth: number; // columns, set by dragging its edge; 0 = habi chooses
  diffWidth: number; // the same for the Ctrl+G pane; 0 = half the terminal
  serviceGraceSeconds: number; // idle seconds (> 0) before the background service exits (SPEC-phase3 step 7 & 29)
  updateCheck: boolean; // ask GitHub once an hour for a newer habi
  keybindings: Record<string, string>; // action id → key chord overrides (SPEC-phase3 step 23)
  worktreeRoot: string; // where habi makes worktrees; "" = worktrees in habi's home
  branchNaming: BranchNaming; // who names a new worktree's branch: the prefix below, or the thread's agent
  branchPrefix: string; // static: a new worktree's branch is <prefix>-<slug>
  providers: ProviderSetting[]; // SPEC-providers: on/off per agent (more fields come with step 7's instances)
  sourceControl: Record<string, boolean>; // source control provider id → on; no entry: only GitHub is on
};

/** Whether habi asks this source control provider for pull requests. GitHub is on until it is turned off. */
export const sourceOn = (settings: Settings, id: string) =>
  settings.sourceControl[id] ?? id === "github";
/** The ids of the source control providers that are on. */
export const sourcesOn = (settings: Settings) =>
  sourceProviders.filter((p) => sourceOn(settings, p.id)).map((p) => p.id);

/** One agent's provider settings. An agent with no entry is on. No secret is kept here.
 * With `agent` (and a name) it is an instance: a second Claude or Codex account (SPEC-providers step 7). */
export type ProviderSetting = {
  id: string;
  enabled: boolean;
} & Partial<AgentInstance>;
export type InstanceSetting = ProviderSetting & AgentInstance;

export const instances = (settings: Settings) =>
  settings.providers.filter((p): p is InstanceSetting =>
    Boolean(p.agent && p.name),
  );
/** An instance id: lower case, digits and _, starting with a letter; not a built-in agent's id. */
export const instanceIdOk = (id: string) =>
  /^[a-z][a-z0-9_]*$/.test(id) && !agentCatalog.some((a) => a.id === id);

/** A terminal's settings change: accounts come and go only through provider-add and -remove, so an old list revives none. */
export const keepInstances = (now: Settings, change: Settings): Settings => ({
  ...change,
  providers: [
    ...now.providers.map((p) => ({
      ...p,
      enabled:
        change.providers.find((c) => c.id === p.id)?.enabled ?? p.enabled,
    })),
    ...change.providers.filter(
      (c) => !(c.agent && c.name) && !now.providers.some((p) => p.id === c.id),
    ),
  ],
});

export const isEnabled = (settings: Settings, id: string) =>
  settings.providers.find((p) => p.id === id)?.enabled ?? true;
export const withEnabled = (
  settings: Settings,
  id: string,
  enabled: boolean,
): Settings => ({
  ...settings,
  providers: settings.providers.some((p) => p.id === id)
    ? settings.providers.map((p) => (p.id === id ? { ...p, enabled } : p)) // an instance keeps its fields
    : [...settings.providers, { id, enabled }],
});

/** Vertical layout rhythm across the sidebar and transcript (SPEC-phase3 step 28). */
export type Density = "comfortable" | "compact";
/** Fallback when the terminal does not support OSC 9/777 desktop notifications (SPEC-phase3 step 19). */
export type NotifyFallback = "bell" | "none";
/** A prompt sent while a turn runs: steer it into the turn (agents that can), or queue it for after (T3 Code's names). */
export type FollowUp = "steer" | "queue";
/** Static: habi names a new worktree's branch <prefix>-<slug>. Dynamic: the thread's agent renames it after the task. */
export type BranchNaming = "static" | "dynamic";
/** Thinking blocks start folded (hide) or open (show), as OpenCode's session.thinking. */
export type Thinking = "hide" | "show";

export const defaultSettings: Settings = {
  notifyApprovals: true,
  notifyTurnEnd: true,
  notifyFallback: "bell",
  theme: "auto",
  glyphs: "unicode",
  density: "comfortable",
  defaultPermission: "supervised",
  defaultPlan: false,
  defaultAgent: "claude",
  followUp: "steer", // as T3 Code
  thinking: "hide",
  reduceMotion: false,
  sidebarOpen: true,
  sidebarWidth: 0,
  diffWidth: 0,
  serviceGraceSeconds: 60,
  updateCheck: true,
  keybindings: {},
  worktreeRoot: "",
  branchNaming: "static",
  branchPrefix: "habi",
  providers: [],
  sourceControl: {},
};

/** All of habi's files (SPEC-v1 section 3). HABI_HOME replaces it, for tests and a second habi. */
export const habiHome = process.env.HABI_HOME || join(homedir(), ".habi");
export const reviewDir = join(habiHome, "review"); // the service and its windows use it
export const settingsPath = join(habiHome, "settings.json");
const oldSettingsPath = join(homedir(), ".config", "habi", "settings.json");

/** Moves the settings file from where habi kept it before V1, once: only if the new one does not exist. */
export async function moveOldSettings(
  from = oldSettingsPath,
  to = settingsPath,
): Promise<void> {
  if ((await Bun.file(to).exists()) || !(await Bun.file(from).exists())) return;
  await Bun.write(to, Bun.file(from)); // makes the folder; a copy, then the old file goes
  await rename(from, `${from}.moved`).catch(() => {});
}

/** The folder habi makes worktrees in. */
export const worktreeRoot = (settings: Settings) =>
  settings.worktreeRoot
    ? expandHome(settings.worktreeRoot)
    : join(habiHome, "worktrees");

/** A folder that means the same place for every service start, or "" for habi's own; null: neither. */
const cleanRoot = (raw: string) =>
  !raw.trim() || /^(\/|~\/)/.test(raw.trim()) ? raw.trim() : null;

/** A prefix git takes at the start of a branch name; null: it cannot be one. "" = the default. */
export const cleanPrefix = (raw: string): string | null => {
  // A "/" at the end stays: feat/ gives feat/3f9a2c, and feat gives feat-3f9a2c.
  const prefix = raw.trim().replace(/[-.]+$|[-/.]+(?=\/$)/g, "");
  if (!prefix || prefix === "/") return "";
  const ok =
    prefix.length <= 40 &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(prefix) &&
    !/\.\.|\/\/|\/\.|\.lock(\/|$)|^refs\//.test(prefix);
  return ok ? prefix : null;
};

/** The branch habi proposes for a new worktree. Its end is the start of the workspace's id. */
export const freshBranch = (settings: Settings, workspaceId: string) => {
  const prefix =
    cleanPrefix(settings.branchPrefix) || defaultSettings.branchPrefix;
  return `${prefix}${prefix.endsWith("/") ? "" : "-"}${workspaceId.slice(0, 6)}`;
};

/**
 * What tells the agent to name the branch, while a worktree habi made still has the name habi proposed.
 * A name the user typed, or one the agent already gave, is left alone.
 */
export const namingRequest = (
  settings: Settings,
  workspace?: { id: string; owner: string; branch?: string | null },
): string | undefined => {
  const branch = workspace?.branch?.replace(/^refs\/heads\//, "");
  if (
    settings.branchNaming !== "dynamic" ||
    workspace?.owner !== "habi" ||
    !branch?.endsWith(workspace.id.slice(0, 6)) // any prefix: the setting can have changed since
  )
    return;
  return `Habi made this worktree on a branch with a placeholder name: ${branch}. Before other work, rename it after the task in the prompt: run git branch -m <type>/<slug>, where <type> is feat, fix, chore, docs, refactor or test, and <slug> is 2 to 5 lower-case words joined by "-". If that name is taken, choose another. Do not ask about the name, and mention it only if the rename fails.`;
};

type Base = {
  section: string;
  group: string;
  title: string;
  description: string;
};
export type SettingDef = Base &
  (
    | {
        key: {
          [K in keyof Settings]: Settings[K] extends boolean ? K : never;
        }[keyof Settings];
        kind: "switch";
      }
    | {
        key: "notifyFallback";
        kind: "choice";
        options: { value: NotifyFallback; label: string }[];
      }
    | {
        key: "defaultPermission";
        kind: "choice";
        options: { value: PermissionMode; label: string }[];
      }
    | {
        key: "defaultAgent";
        kind: "choice";
        options: { value: AgentId; label: string }[];
      }
    | {
        key: "followUp";
        kind: "choice";
        options: { value: FollowUp; label: string }[];
      }
    | {
        key: "theme";
        kind: "choice";
        options: { value: ThemeId; label: string }[];
      }
    | {
        key: "glyphs";
        kind: "choice";
        options: { value: GlyphMode; label: string }[];
      }
    | {
        key: "density";
        kind: "choice";
        options: { value: Density; label: string }[];
      }
    | {
        key: "thinking";
        kind: "choice";
        options: { value: Thinking; label: string }[];
      }
    | {
        key: "serviceGraceSeconds";
        kind: "choice";
        options: { value: number; label: string }[];
      }
    | {
        key: "branchNaming";
        kind: "choice";
        options: { value: BranchNaming; label: string }[];
      }
    | {
        key: "branchPrefix" | "worktreeRoot";
        kind: "text";
        placeholder: string; // shown for "", which means the default
        clean: (raw: string) => string | null; // the value to save; null: not valid
        invalid: string; // what to say then
      }
    | { key: string; kind: "info"; value: string } // read-only preview row: not saved, never changes
  );

/** Sidebar of the settings screen: headers (null section) and sections, in order. */
export const settingsSections: { header: string | null; sections: string[] }[] =
  [
    { header: null, sections: ["General"] },
    { header: "Agents", sections: ["Providers", "Threads"] },
    { header: "Projects", sections: ["Integrations", "Worktrees"] },
  ];

// WARN: the alerts use the terminal's notification (OSC 9/777); terminals without it ignore them silently.
export const settingDefs: SettingDef[] = [
  {
    section: "General",
    group: "Notifications",
    key: "notifyApprovals",
    kind: "switch",
    title: "Approval alerts",
    description:
      "Alert when a thread you are not looking at needs approval or has a question.",
  },
  {
    section: "General",
    group: "Notifications",
    key: "notifyTurnEnd",
    kind: "switch",
    title: "Turn end alerts",
    description:
      "Alert when a thread you are not looking at finishes or fails.",
  },
  {
    section: "General",
    group: "Notifications",
    key: "notifyFallback",
    kind: "choice",
    options: [
      { value: "bell", label: "Terminal bell" },
      { value: "none", label: "None" },
    ],
    title: "Notification fallback",
    description:
      "What to do when the terminal does not support desktop notifications (OSC 9/777).",
  },
  {
    section: "General",
    group: "Appearance",
    key: "theme",
    kind: "choice",
    options: themeOptions.map((t) => ({ value: t.id, label: t.label })),
    title: "Theme",
    description:
      "Colour palette for the UI and code blocks. Or type /theme for live preview.",
  },
  {
    section: "General",
    group: "Appearance",
    key: "glyphs",
    kind: "choice",
    options: [
      { value: "unicode", label: "Unicode" },
      { value: "ascii", label: "ASCII" },
    ],
    title: "Glyphs",
    description:
      "Symbols and borders across the UI. Switch to ASCII for limited terminal fonts.",
  },
  {
    section: "General",
    group: "Appearance",
    key: "density",
    kind: "choice",
    options: [
      { value: "comfortable", label: "Comfortable" },
      { value: "compact", label: "Compact" },
    ],
    title: "Density",
    description:
      "Comfortable keeps generous spacing; Compact fits more threads and messages on screen.",
  },
  {
    section: "General",
    group: "Appearance",
    key: "thinking",
    kind: "choice",
    options: [
      { value: "hide", label: "Folded" },
      { value: "show", label: "Open" },
    ],
    title: "Thinking",
    description:
      "How the agent's thinking starts in the transcript. Enter on a block opens or folds it.",
  },
  {
    section: "General",
    group: "Appearance",
    key: "reduceMotion",
    kind: "switch",
    title: "Reduce motion",
    description: "No spinner or shimmer while the agent thinks.",
  },
  {
    section: "General",
    group: "Background service",
    key: "serviceGraceSeconds",
    kind: "choice",
    options: [
      { value: 30, label: "30 seconds" },
      { value: 60, label: "1 minute" },
      { value: 120, label: "2 minutes" },
      { value: 300, label: "5 minutes" },
      { value: 1800, label: "30 minutes" },
    ],
    title: "Idle shutdown",
    description:
      "How long the background service stays alive with no terminal connected and no turn running. Takes effect on next service start.",
  },
  {
    section: "General",
    group: "Updates",
    key: "updateCheck",
    kind: "switch",
    title: "Check for updates",
    description:
      "Ask GitHub once an hour whether a newer habi is out. habi never updates by itself: run habi update.",
  },
  // Read-only: the built-in providers.
  ...agentCatalog.map((a): SettingDef => ({
    section: "Providers",
    group: "Agents",
    key: `provider-${a.id}`,
    kind: "info",
    title: a.label,
    description: a.how,
    value: "Enter: sign in",
  })),
  {
    section: "Providers",
    group: "Selection",
    key: "defaultAgent",
    kind: "choice",
    // Only the registered providers that work now, in registry order (Claude Code first).
    options: providerRegistry.map((a) => ({ value: a.id, label: a.label })),
    title: "Default agent",
    description:
      "The agent a new thread starts with. The new-thread screen can still pick another one.",
  },
  {
    section: "Threads",
    group: "New threads",
    key: "defaultPermission",
    kind: "choice",
    options: permissionModes.map((m) => ({ value: m.id, label: m.label })),
    title: "Permission mode",
    description:
      "How much the agent may do without asking. Ctrl+P changes it per thread.",
  },
  {
    section: "Threads",
    group: "New threads",
    key: "defaultPlan",
    kind: "switch",
    title: "Plan mode",
    description:
      "Start new threads in plan mode: the agent proposes and changes no files. Ctrl+O changes it per thread.",
  },
  {
    section: "Threads",
    group: "While a turn runs",
    key: "followUp",
    kind: "choice",
    options: [
      { value: "steer", label: "Steer" },
      { value: "queue", label: "Queue" },
    ],
    title: "Follow-up",
    description:
      "What Enter does while the agent works. Steer: the agent reads the prompt at its next step (agents that can steer; others queue). Queue: it waits for the turn to end. Cmd+Enter or Ctrl+Enter does the other one.",
  },
  // A row per source control provider: Enter turns it on or off. Its prerequisites are the user's to run.
  ...sourceProviders.map((p): SettingDef => ({
    section: "Integrations",
    group: "Source control",
    key: `source-${p.id}`,
    kind: "info",
    title: p.label,
    description: `${p.request[0]!.toUpperCase()}${p.request.slice(1)}s through the ${p.cli.label} (${p.cli.binary}).
Prerequisites
  1. Install: ${p.cli.install}
  2. Sign in: ${p.signIn}
  Docs: ${p.cli.docsUrl}`,
    value: p.id === "github" ? "● on" : "○ off",
  })),
  // Read-only: what a tracker needs is set in its dialog and kept in the keychain, not in this file.
  ...trackers.map((t): SettingDef => ({
    section: "Integrations",
    group: "Issue trackers",
    key: `tracker-${t.id}`,
    kind: "info",
    title: t.label,
    description: `${t.description} Type # in a prompt to list them.`,
    value: "Enter: set up",
  })),
  {
    section: "Worktrees",
    group: "Branches",
    key: "branchNaming",
    kind: "choice",
    options: [
      { value: "static", label: "Static prefix" },
      { value: "dynamic", label: "Dynamic" },
    ],
    title: "Branch name",
    description:
      "How habi names the branch of a new worktree. Static prefix: the prefix below and a generated slug. Dynamic: the agent renames the branch after your first prompt, e.g. feat/dark-mode. You can still type a name on the new-thread screen.",
  },
  {
    section: "Worktrees",
    group: "Branches",
    key: "branchPrefix",
    kind: "text",
    placeholder: "habi",
    clean: cleanPrefix,
    invalid:
      "Not a valid branch prefix. Use letters, digits, . _ - and /, at most 40.",
    title: "Prefix",
    description:
      "The start of a new worktree's branch name: habi gives habi-3f9a2c. Enter edits it.",
  },
  {
    section: "Worktrees",
    group: "Location",
    key: "worktreeRoot",
    kind: "text",
    placeholder: "~/.habi/worktrees",
    clean: cleanRoot,
    invalid: "Start the path with / or ~/.",
    title: "Worktree folder",
    description:
      "Where habi makes new worktrees. It cannot be inside a repository you make worktrees of. A change applies only to new worktrees. Enter edits it.",
  },
];

/** All settings rows: the fixed ones, with a live keybindings summary and a row per instance. */
export function settingDefsFor(settings: Settings): SettingDef[] {
  const customCount = Object.keys(settings.keybindings).length;
  const keymapErrors = customCount
    ? buildKeymap(settings.keybindings).errors.length
    : 0;
  const keybindingsRow: SettingDef = {
    section: "General",
    group: "Key bindings",
    key: "keybindings-info",
    kind: "info",
    title: "Custom keybindings",
    description:
      'Edit "keybindings" in ~/.habi/settings.json (e.g. { "git-diff": "ctrl+y" }). Press ? or /help to view all shortcuts.',
    value:
      customCount === 0
        ? "defaults"
        : keymapErrors > 0
          ? `${customCount} custom · ${keymapErrors} conflict${keymapErrors === 1 ? "" : "s"}`
          : `${customCount} custom`,
  };
  const rows = instances(settings).map((p): SettingDef => ({
    section: "Providers",
    group: "Agents",
    key: `provider-${p.id}`,
    kind: "info",
    title: p.name,
    description: `${agentCatalog.find((a) => a.id === p.agent)?.label} · ${p.configDir || "default config folder"}${p.binary ? ` · ${p.binary}` : ""}`,
    value: "Enter: sign in",
  }));
  const generalEnd = settingDefs.findIndex((d) => d.section !== "General");
  const at = settingDefs.findIndex((d) => d.key === "defaultAgent");
  return [
    ...settingDefs.slice(0, generalEnd),
    keybindingsRow,
    ...settingDefs.slice(generalEnd, at),
    ...rows,
    ...settingDefs.slice(at),
    // The agent chooses the whole name, so there is no prefix to set.
  ].filter(
    (d) => d.key !== "branchPrefix" || settings.branchNaming === "static",
  );
}

/** The new settings after one change of a setting: a switch flips, a choice moves by dir and wraps. */
export function changed(
  settings: Settings,
  def: SettingDef,
  dir: 1 | -1 = 1,
): Settings {
  if (def.key.startsWith("source-")) {
    const id = def.key.slice("source-".length);
    const sourceControl = {
      ...settings.sourceControl,
      [id]: !sourceOn(settings, id),
    };
    return { ...settings, sourceControl };
  }
  if (def.kind === "info" || def.kind === "text") return settings; // the same object: callers skip the save
  if (def.kind === "switch")
    return { ...settings, [def.key]: !settings[def.key] };
  const at = def.options.findIndex((o) => o.value === settings[def.key]);
  const n = def.options.length;
  return { ...settings, [def.key]: def.options[(at + dir + n) % n]!.value };
}

/** The settings with a typed value in a text setting; the same object when it is not valid or not new. */
export function withText(
  settings: Settings,
  def: Extract<SettingDef, { kind: "text" }>,
  raw: string,
): Settings {
  const value = def.clean(raw);
  if (value === null) return settings;
  const next = value || defaultSettings[def.key];
  return next === settings[def.key]
    ? settings
    : { ...settings, [def.key]: next };
}

/** The file is outside the project, so each field is checked; a bad or missing field gets its default. */
export function parseSettings(raw: unknown): Settings {
  const file =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const settings: Settings = { ...defaultSettings };
  for (const def of settingDefs) {
    const value = file[def.key];
    if (def.kind === "switch" && typeof value === "boolean")
      settings[def.key] = value;
    if (def.kind === "choice" && def.options.some((o) => o.value === value))
      Object.assign(settings, { [def.key]: value });
    if (def.kind === "text" && typeof value === "string")
      settings[def.key] = def.clean(value) || defaultSettings[def.key];
  }
  if (typeof file.sidebarOpen === "boolean")
    settings.sidebarOpen = file.sidebarOpen;
  for (const key of ["sidebarWidth", "diffWidth"] as const)
    if (Number.isInteger(file[key]) && Number(file[key]) > 0)
      settings[key] = Number(file[key]);
  if (
    typeof file.serviceGraceSeconds === "number" &&
    Number.isFinite(file.serviceGraceSeconds) &&
    file.serviceGraceSeconds > 0
  ) {
    settings.serviceGraceSeconds = file.serviceGraceSeconds;
  }
  if (
    file.keybindings &&
    typeof file.keybindings === "object" &&
    !Array.isArray(file.keybindings)
  ) {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(
      file.keybindings as Record<string, unknown>,
    )) {
      if (typeof v === "string" && v.trim()) clean[k] = v.trim();
    }
    settings.keybindings = clean;
  }
  if (file.sourceControl && typeof file.sourceControl === "object")
    for (const p of sourceProviders) {
      const on = (file.sourceControl as Record<string, unknown>)[p.id];
      if (typeof on === "boolean")
        settings.sourceControl = { ...settings.sourceControl, [p.id]: on };
    }
  if (Array.isArray(file.providers))
    settings.providers = file.providers.flatMap(
      (p: unknown): ProviderSetting[] => {
        const { id, enabled, agent, name, configDir, binary, env } = (p ??
          {}) as Record<string, unknown>;
        if (typeof id !== "string" || typeof enabled !== "boolean") return [];
        if (agent === undefined) return [{ id, enabled }];
        // An instance: a bad field drops the whole entry, so habi never starts a half-set account.
        const str = (v: unknown) => v === undefined || typeof v === "string";
        const envOk =
          env === undefined ||
          (env !== null &&
            typeof env === "object" &&
            Object.values(env).every((v) => typeof v === "string"));
        const validAgent =
          typeof agent === "string" &&
          instanceProviders().some((p) => p.id === agent);
        if (
          !validAgent ||
          typeof name !== "string" ||
          !name.trim() ||
          !instanceIdOk(id) ||
          !str(configDir) ||
          !str(binary) ||
          !envOk
        )
          return [];
        return [
          {
            id,
            enabled,
            agent,
            name,
            configDir: configDir as string | undefined,
            binary: binary as string | undefined,
            env: env as Record<string, string> | undefined,
          },
        ];
      },
    );
  return settings;
}

/** A missing, unreadable or invalid file gives the defaults, and the file is left alone. */
export async function loadSettings(path = settingsPath): Promise<Settings> {
  try {
    return parseSettings(await Bun.file(path).json());
  } catch {
    return { ...defaultSettings };
  }
}

/** Bun.write makes the missing folders. */
export async function saveSettings(
  settings: Settings,
  path = settingsPath,
): Promise<void> {
  await Bun.write(path, `${JSON.stringify(settings, null, 2)}\n`);
}
