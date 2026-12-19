// User settings: their shapes, the list the settings screen draws from, and the file (spec F-45).
import { rename } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { agentCatalog } from "../agents/catalog";
import { permissionModes, type AgentId, type PermissionMode } from "../agents/types";

export type Settings = {
  notifyApprovals: boolean; // alert when a background thread needs approval
  notifyTurnEnd: boolean; // alert when a background thread finishes or fails
  defaultPermission: PermissionMode; // for a new thread
  defaultPlan: boolean; // plan mode for a new thread
  defaultAgent: AgentId; // the agent the new-thread screen starts with
  followUp: FollowUp; // what Enter does while a turn runs; Cmd/Ctrl+Enter does the other (SPEC-v1 step 13)
  providers: ProviderSetting[]; // SPEC-providers: on/off per agent (more fields come with step 7's instances)
};

/** One agent's provider settings. An agent with no entry is on. No secret is kept here. */
export type ProviderSetting = { id: string; enabled: boolean };

export const isEnabled = (settings: Settings, id: string) => settings.providers.find((p) => p.id === id)?.enabled ?? true;
export const withEnabled = (settings: Settings, id: string, enabled: boolean): Settings => ({
  ...settings,
  providers: [...settings.providers.filter((p) => p.id !== id), { id, enabled }],
});

/** A prompt sent while a turn runs: steer it into the turn (agents that can), or queue it for after (T3 Code's names). */
export type FollowUp = "steer" | "queue";

export const defaultSettings: Settings = {
  notifyApprovals: true,
  notifyTurnEnd: true,
  defaultPermission: "supervised",
  defaultPlan: false,
  defaultAgent: "claude",
  followUp: "steer", // as T3 Code
  providers: [],
};

/** All of likha's files (SPEC-v1 section 3). LIKHA_HOME replaces it, for tests and a second likha. */
export const likhaHome = process.env.LIKHA_HOME || join(homedir(), ".likha");
export const settingsPath = join(likhaHome, "settings.json");
const oldSettingsPath = join(homedir(), ".config", "likha", "settings.json");

/** Moves the settings file from where likha kept it before V1, once: only if the new one does not exist. */
export async function moveOldSettings(from = oldSettingsPath, to = settingsPath): Promise<void> {
  if ((await Bun.file(to).exists()) || !(await Bun.file(from).exists())) return;
  await Bun.write(to, Bun.file(from)); // makes the folder; a copy, then the old file goes
  await rename(from, `${from}.moved`).catch(() => {});
}

type Base = { section: string; group: string; title: string; description: string };
export type SettingDef = Base &
  (
    | { key: { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings]; kind: "switch" }
    | { key: "defaultPermission"; kind: "choice"; options: { value: PermissionMode; label: string }[] }
    | { key: "defaultAgent"; kind: "choice"; options: { value: AgentId; label: string }[] }
    | { key: "followUp"; kind: "choice"; options: { value: FollowUp; label: string }[] }
    | { key: string; kind: "info"; value: string } // read-only preview row: not saved, never changes
  );

/** Sidebar of the settings screen: headers (null section) and sections, in order. */
export const settingsSections: { header: string | null; sections: string[] }[] = [
  { header: null, sections: ["General"] },
  { header: "Agents", sections: ["Providers","Threads"] },
];

// WARN: the alerts use the terminal's notification (OSC 9/777); terminals without it ignore them silently.
export const settingDefs: SettingDef[] = [
  {
    section: "General",
    group: "Notifications",
    key: "notifyApprovals",
    kind: "switch",
    title: "Approval alerts",
    description: "Alert when a thread you are not looking at needs approval.",
  },
  {
    section: "General",
    group: "Notifications",
    key: "notifyTurnEnd",
    kind: "switch",
    title: "Turn end alerts",
    description: "Alert when a thread you are not looking at finishes or fails.",
  },
  // Read-only: the agents (Mock and Claude Code work, the others come in Phase 4).
  ...agentCatalog.map((a): SettingDef => ({
    section: "Providers",
    group: "Agents",
    key: `provider-${a.id}`,
    kind: "info",
    title: a.label,
    description: a.how,
    value: a.id === "claude" || a.id === "codex" ? "Enter: sign in" : a.phase <= 2 ? "● active" : `Phase ${a.phase}`, // NOTE: 2 = the phase likha is in
  })),
  {
    section: "Providers",
    group: "Selection",
    key: "defaultAgent",
    kind: "choice",
    // Only the agents that work now, in the catalog's order (Claude Code first).
    options: agentCatalog
      .filter((a) => a.phase <= 2)
      .map((a) => ({ value: a.id, label: a.label })),
    title: "Default agent",
    description: "The agent a new thread starts with. The new-thread screen can still pick another one.",
  },
  {
    section: "Threads",
    group: "New threads",
    key: "defaultPermission",
    kind: "choice",
    options: permissionModes.map((m) => ({ value: m.id, label: m.label })),
    title: "Permission mode",
    description: "How much the agent may do without asking. Ctrl+P changes it per thread.",
  },
  {
    section: "Threads",
    group: "New threads",
    key: "defaultPlan",
    kind: "switch",
    title: "Plan mode",
    description: "Start new threads in plan mode: the agent proposes and changes no files. Ctrl+O changes it per thread.",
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
];

/** The new settings after one change of a setting: a switch flips, a choice moves by dir and wraps. */
export function changed(settings: Settings, def: SettingDef, dir: 1 | -1 = 1): Settings {
  if (def.kind === "info") return settings; // the same object: callers skip the save
  if (def.kind === "switch") return { ...settings, [def.key]: !settings[def.key] };
  const at = def.options.findIndex((o) => o.value === settings[def.key]);
  const n = def.options.length;
  return { ...settings, [def.key]: def.options[(at + dir + n) % n]!.value };
}

/** The file is outside the project, so each field is checked; a bad or missing field gets its default. */
export function parseSettings(raw: unknown): Settings {
  const file = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const settings: Settings = { ...defaultSettings };
  for (const def of settingDefs) {
    const value = file[def.key];
    if (def.kind === "switch" && typeof value === "boolean") settings[def.key] = value;
    if (def.kind === "choice" && def.options.some((o) => o.value === value)) Object.assign(settings, { [def.key]: value });
  }
  if (Array.isArray(file.providers))
    settings.providers = file.providers.flatMap((p: unknown) => {
      const { id, enabled } = (p ?? {}) as Record<string, unknown>;
      return typeof id === "string" && typeof enabled === "boolean" ? [{ id, enabled }] : [];
    });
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
export async function saveSettings(settings: Settings, path = settingsPath): Promise<void> {
  await Bun.write(path, `${JSON.stringify(settings, null, 2)}\n`);
}
