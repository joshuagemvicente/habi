// User settings: their shapes, the list the settings screen draws from, and the file (spec F-45).
import { homedir } from "node:os";
import { join } from "node:path";
import { permissionModes, type PermissionMode } from "../agents/types";

export type Settings = {
  notifyApprovals: boolean; // alert when a background thread needs approval
  notifyTurnEnd: boolean; // alert when a background thread finishes or fails
  defaultPermission: PermissionMode; // for a new thread
  defaultPlan: boolean; // plan mode for a new thread
};

export const defaultSettings: Settings = {
  notifyApprovals: true,
  notifyTurnEnd: true,
  defaultPermission: "supervised",
  defaultPlan: false,
};

export const settingsPath = join(homedir(), ".config", "likha", "settings.json");

type Base = { section: string; group: string; title: string; description: string };
export type SettingDef = Base &
  (
    | { key: { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings]; kind: "switch" }
    | { key: "defaultPermission"; kind: "choice"; options: { value: PermissionMode; label: string }[] }
  );

/** Sidebar of the settings screen: headers (null section) and sections, in order. */
export const settingsSections: { header: string | null; sections: string[] }[] = [
  { header: null, sections: ["General"] },
  { header: "Agents", sections: ["Threads"] },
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
];

/** The new settings after one change of a setting: a switch flips, a choice moves by dir and wraps. */
export function changed(settings: Settings, def: SettingDef, dir: 1 | -1 = 1): Settings {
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
    if (def.kind === "choice" && def.options.some((o) => o.value === value)) settings[def.key] = value as PermissionMode;
  }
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
