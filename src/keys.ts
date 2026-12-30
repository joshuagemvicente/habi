// Single source of truth for every keybinding in habi (SPEC-phase3 Part D, Steps 22–24):
// key handlers, F1 HelpScreen, F5 PaletteDialog, user overrides, and multiplexer warnings all read this keymap.
import type { TerminalCapabilities } from "@opentui/core";

export type PaletteAction =
  | "new-thread"
  | "switch"
  | "threads"
  | "help"
  | "settings"
  | "theme"
  | "sign-in"
  | "diff"
  | "logs"
  | "quit"
  | "permission"
  | "plan"
  | "model"
  | "effort"
  | "resume"
  | "git-diff"
  | "tasks"
  | "task-list"
  | "workspace"
  | "catchup";

export type KeyScope =
  "Global" | "Prompt" | "Threads" | "Transcript" | "Approval";

export type KeyActionId =
  | PaletteAction
  | "focus-next"
  | "focus-prev"
  | "back"
  | "palette"
  | "prompt-send"
  | "prompt-other"
  | "prompt-newline"
  | "prompt-history"
  | "attach-image"
  | "copy"
  | "quote"
  | "sidebar-down"
  | "sidebar-up"
  | "sidebar-first"
  | "sidebar-last"
  | "sidebar-open"
  | "sidebar-collapse"
  | "sidebar-expand"
  | "sidebar-filter"
  | "sidebar-needs-you"
  | "group-create"
  | "rename"
  | "thread-move"
  | "thread-pin"
  | "delete"
  | "undo"
  | "transcript-prev"
  | "transcript-next"
  | "transcript-open-image"
  | "transcript-fold"
  | "approval-down"
  | "approval-up"
  | "approval-accept"
  | "approval-reject";

export type KeyChord = {
  name: string;
  ctrl?: boolean;
  shift?: boolean;
  meta?: boolean;
  super?: boolean;
};

/** Subset of OpenTUI's KeyEvent needed for matching. */
export type KeyLike = {
  name?: string;
  sequence?: string;
  ctrl?: boolean;
  shift?: boolean;
  meta?: boolean;
  super?: boolean;
};

export type KeyHint = {
  id?: KeyActionId;
  scope: KeyScope;
  keys: string;
  label: string;
  palette?: string;
  action?: PaletteAction;
};

type BindingSpec = {
  id: KeyActionId;
  scope: KeyScope;
  chords: readonly string[];
  label: string;
  /** Optional static display label used when no user override is set (e.g. grouped rows in F1). */
  display?: string;
  /** If true, omit from F1 (because another entry already groups it, e.g. focus-prev paired with focus-next). */
  hideInHelp?: boolean;
  palette?: string;
  action?: PaletteAction;
  rebindable?: boolean;
  /** A default newer than some users' settings: an action that they gave its key keeps it, and this one has none. */
  yields?: boolean;
};

type InformationalRow = {
  scope: KeyScope;
  keys: string;
  label: string;
  afterId: KeyActionId;
  palette?: string;
  action?: PaletteAction;
};

const NAMED_KEYS = new Set([
  "return",
  "escape",
  "tab",
  "space",
  "backspace",
  "delete",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  "f1",
  "f2",
  "f3",
  "f4",
  "f5",
  "f6",
  "f7",
  "f8",
  "f9",
  "f10",
  "f11",
  "f12",
]);

const KEY_ALIASES: Record<string, string> = {
  enter: "return",
  esc: "escape",
  del: "delete",
  bs: "backspace",
  pgup: "pageup",
  pgdn: "pagedown",
};

/** Parses a human key spec such as "ctrl+g", "shift+tab", "^b", "f1", or "]" into a normalized KeyChord. */
export function parseKeyChord(spec: string): KeyChord | null {
  const trimmed = spec.trim();
  if (!trimmed) return null;

  // Shorthand ^x → ctrl+x
  if (
    trimmed.length === 2 &&
    trimmed[0] === "^" &&
    /[a-z0-9[\]\\/^_]/i.test(trimmed[1]!)
  ) {
    return { name: trimmed[1]!.toLowerCase(), ctrl: true };
  }

  // Standalone "+" is a literal key; otherwise split on "+".
  if (trimmed === "+") return { name: "+" };
  if (trimmed.startsWith("+") || trimmed.endsWith("+")) return null;

  const parts = trimmed.split("+").map((p) => p.trim().toLowerCase());
  if (parts.some((p) => !p)) return null;

  const keyRaw = parts.pop()!;
  const name = KEY_ALIASES[keyRaw] ?? keyRaw;
  const isSingleChar = name.length === 1;
  if (!isSingleChar && !NAMED_KEYS.has(name)) return null;

  const chord: KeyChord = { name };
  for (const mod of parts) {
    if (mod === "ctrl" || mod === "control") chord.ctrl = true;
    else if (mod === "shift") chord.shift = true;
    else if (
      mod === "alt" ||
      mod === "meta" ||
      mod === "opt" ||
      mod === "option"
    )
      chord.meta = true;
    else if (mod === "cmd" || mod === "super" || mod === "command")
      chord.super = true;
    else return null;
  }
  return chord;
}

const DISPLAY_NAMES: Record<string, string> = {
  return: "Enter",
  escape: "Esc",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Del",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  home: "Home",
  end: "End",
  pageup: "PgUp",
  pagedown: "PgDn",
};

/** Formats a KeyChord for F1 HelpScreen, F5 PaletteDialog, and conflict messages. */
export function formatKeyChord(chord: KeyChord): string {
  const base =
    DISPLAY_NAMES[chord.name] ??
    (/^f\d+$/.test(chord.name)
      ? chord.name.toUpperCase()
      : chord.name.length === 1 && chord.ctrl
        ? chord.name.toUpperCase()
        : chord.name);
  const parts: string[] = [];
  if (chord.ctrl) parts.push("Ctrl");
  if (chord.meta) parts.push("Alt");
  if (chord.super) parts.push("⌘");
  if (chord.shift) parts.push("Shift");
  if (chord.super && !chord.ctrl && !chord.meta && !chord.shift)
    return `⌘${base}`;
  return parts.length ? `${parts.join("+")}+${base}` : base;
}

const chordSignature = (chord: KeyChord): string =>
  `${chord.ctrl ? "c" : ""}${chord.meta ? "m" : ""}${chord.super ? "u" : ""}${chord.shift ? "s" : ""}:${chord.name}`;

const isPunctuationKey = (name: string) =>
  name.length === 1 && !/^[a-z0-9]$/i.test(name);

/** Tests whether an OpenTUI KeyEvent matches a parsed KeyChord. */
export function matchesKey(event: KeyLike, chord: KeyChord): boolean {
  if (Boolean(event.ctrl) !== Boolean(chord.ctrl)) return false;
  if (Boolean(event.meta) !== Boolean(chord.meta)) return false;
  if (Boolean(event.super) !== Boolean(chord.super)) return false;

  const eventName = (event.name ?? "").toLowerCase();
  if (isPunctuationKey(chord.name)) {
    return eventName === chord.name || event.sequence === chord.name;
  }
  if (Boolean(event.shift) !== Boolean(chord.shift)) return false;
  return eventName === chord.name;
}

const DEFAULT_BINDINGS: readonly BindingSpec[] = [
  // Global — ergonomic non-F-key defaults inspired by T3 Code, OpenCode, Claude Code, and Codex (F-keys kept as aliases).
  {
    id: "new-thread",
    scope: "Global",
    chords: ["ctrl+n"],
    label: "new thread",
    palette: "new thread",
    action: "new-thread",
    rebindable: true,
  },
  {
    id: "threads",
    scope: "Global",
    chords: ["ctrl+b"],
    label: "toggle sidebar",
    palette: "toggle sidebar",
    action: "threads",
    rebindable: true,
  },
  {
    id: "focus-next",
    scope: "Global",
    chords: ["tab"],
    display: "Tab, Shift+Tab",
    label: "next, previous pane",
    rebindable: true,
  },
  {
    id: "focus-prev",
    scope: "Global",
    chords: ["shift+tab"],
    label: "previous pane",
    hideInHelp: true,
    rebindable: true,
  },
  {
    id: "back",
    scope: "Global",
    chords: ["escape"],
    label: "back to the prompt; close a screen",
  },
  {
    id: "palette",
    scope: "Global",
    chords: ["ctrl+k", "super+k", "f5"],
    display: "Ctrl+K",
    label: "command palette: run any action",
    rebindable: true,
  },
  {
    id: "switch",
    scope: "Global",
    chords: ["ctrl+f", "super+p"],
    display: "Ctrl+F, ⌘P",
    label: "switch thread or project (or /switch, /projects)",
    palette: "switch thread or project",
    action: "switch",
    rebindable: true,
    yields: true,
  },
  {
    id: "help",
    scope: "Global",
    chords: ["?", "f1"],
    display: "?, /help",
    label: "this help",
    palette: "keyboard help",
    action: "help",
    rebindable: true,
  },
  {
    id: "settings",
    scope: "Global",
    chords: ["ctrl+,", "super+,", "f2"],
    display: "Ctrl+,, /config",
    label: "settings",
    palette: "settings",
    action: "settings",
    rebindable: true,
  },
  {
    id: "sign-in",
    scope: "Global",
    chords: ["f4"],
    display: "/connect, /login",
    label: "sign in to this thread's agent (provider dialog)",
    palette: "sign in / provider",
    action: "sign-in",
    rebindable: true,
  },
  {
    id: "diff",
    scope: "Global",
    chords: ["ctrl+d", "f3"],
    display: "Ctrl+D, /diff",
    label:
      "diff of the edit at the cursor, waiting for approval, or the latest",
    palette: "view diff",
    action: "diff",
    rebindable: true,
  },
  {
    id: "git-diff",
    scope: "Global",
    chords: ["ctrl+g"],
    label:
      "git diff pane: review changes (a accept, x reject, A X whole file, u undo, n p change, [ ] file, v view, b base, r reload)",
    palette: "git diff pane",
    action: "git-diff",
    rebindable: true,
  },
  {
    id: "tasks",
    scope: "Global",
    chords: ["ctrl+t"],
    label:
      "running subagents, under the prompt: ↑↓ choose, Enter open, x stop, X stop all, Esc back",
    palette: "running subagents",
    action: "tasks",
    rebindable: true,
  },
  {
    id: "task-list",
    scope: "Global",
    chords: [],
    display: "/tasks",
    label:
      "every subagent of every thread, running and ended: open or stop one",
    palette: "all subagents",
    action: "task-list",
  },
  {
    id: "workspace",
    scope: "Global",
    chords: [],
    display: "/workspace",
    label: "branch, worktrees, fetch, pull request",
    palette: "workspace and git",
    action: "workspace",
  },
  {
    id: "catchup",
    scope: "Global",
    chords: [],
    display: "/catchup",
    label: "where this thread stands",
    palette: "catch up on this thread",
    action: "catchup",
  },
  {
    id: "logs",
    scope: "Global",
    chords: ["ctrl+\\", "f12"],
    display: "Ctrl+\\, /logs",
    label: "logs",
    palette: "toggle logs",
    action: "logs",
    rebindable: true,
  },
  {
    id: "quit",
    scope: "Global",
    chords: ["ctrl+c"],
    label:
      "clear the prompt; if it is empty, quit (press it twice while an agent works)",
    palette: "quit habi",
    action: "quit",
    rebindable: true,
  },
  {
    id: "copy",
    scope: "Global",
    chords: ["super+c", "ctrl+shift+c"],
    display: "⌘C, Ctrl+Shift+C",
    label:
      "copy the highlighted text (releasing the mouse after a highlight copies it too)",
    rebindable: true,
  },
  {
    id: "quote",
    scope: "Global",
    chords: ["ctrl+y"],
    label: "quote the highlighted part of a reply, or the whole last reply",
    rebindable: true,
    yields: true,
  },

  // Prompt
  {
    id: "prompt-send",
    scope: "Prompt",
    chords: ["return"],
    label:
      "send; while the agent works, steer or queue it (F2 › Threads › Follow-up)",
  },
  {
    id: "prompt-other",
    scope: "Prompt",
    chords: ["super+return", "ctrl+return", "ctrl+x"],
    display: "⌘/^Enter, Ctrl+X",
    label:
      "while the agent works: the other of steer and queue (Ctrl+X works in any terminal)",
    rebindable: true,
  },
  {
    id: "prompt-newline",
    scope: "Prompt",
    chords: ["shift+return", "ctrl+j"],
    display: "Shift+Enter, Ctrl+J",
    label: "new line",
  },
  {
    id: "prompt-history",
    scope: "Prompt",
    chords: ["ctrl+r"],
    label: "search this thread's earlier prompts",
    rebindable: true,
  },
  {
    id: "permission",
    scope: "Prompt",
    chords: ["ctrl+p"],
    label: "permission mode",
    palette: "permission mode",
    action: "permission",
    rebindable: true,
  },
  {
    id: "plan",
    scope: "Prompt",
    chords: ["ctrl+o"],
    label: "plan mode",
    palette: "plan mode",
    action: "plan",
    rebindable: true,
  },
  {
    id: "attach-image",
    scope: "Prompt",
    chords: ["ctrl+v"],
    label:
      "attach the clipboard's image (macOS); a dropped image file attaches too",
    rebindable: true,
  },
  {
    id: "model",
    scope: "Prompt",
    chords: ["ctrl+l"],
    label: "the thread's agent or model (or type /model)",
    palette: "switch model or agent",
    action: "model",
    rebindable: true,
  },
  {
    id: "effort",
    scope: "Prompt",
    chords: [],
    display: "/effort",
    label: "the thread's reasoning effort",
    palette: "reasoning effort",
    action: "effort",
  },
  {
    id: "resume",
    scope: "Prompt",
    chords: [],
    display: "/resume",
    label:
      "open an earlier session of the folder, also one from the agent's own CLI",
    palette: "resume earlier session",
    action: "resume",
  },
  {
    id: "theme",
    scope: "Prompt",
    chords: [],
    display: "/theme",
    label: "pick a colour theme with live preview (Auto + 10 presets)",
    palette: "switch theme",
    action: "theme",
  },

  // Threads (sidebar)
  {
    id: "sidebar-down",
    scope: "Threads",
    chords: ["down", "j"],
    display: "↑ ↓, j k",
    label: "move",
    rebindable: true,
  },
  {
    id: "sidebar-up",
    scope: "Threads",
    chords: ["up", "k"],
    label: "move up",
    hideInHelp: true,
    rebindable: true,
  },
  {
    id: "sidebar-first",
    scope: "Threads",
    chords: ["home"],
    display: "Home, End",
    label: "first, last",
    rebindable: true,
  },
  {
    id: "sidebar-last",
    scope: "Threads",
    chords: ["end"],
    label: "last",
    hideInHelp: true,
    rebindable: true,
  },
  {
    id: "sidebar-open",
    scope: "Threads",
    chords: ["return", "space"],
    label: "open a thread; fold a group",
    rebindable: true,
  },
  {
    id: "sidebar-collapse",
    scope: "Threads",
    chords: ["left"],
    display: "← →",
    label: "fold, unfold a group",
    rebindable: true,
  },
  {
    id: "sidebar-expand",
    scope: "Threads",
    chords: ["right"],
    label: "unfold a group",
    hideInHelp: true,
    rebindable: true,
  },
  {
    id: "sidebar-filter",
    scope: "Threads",
    chords: ["/"],
    label: "filter the threads",
    rebindable: true,
  },
  {
    id: "sidebar-needs-you",
    scope: "Threads",
    chords: ["w"],
    label: "show all threads, or only those that need you",
    rebindable: true,
  },
  {
    id: "group-create",
    scope: "Threads",
    chords: ["a"],
    label: "new group",
    rebindable: true,
  },
  {
    id: "rename",
    scope: "Threads",
    chords: ["r"],
    label: "rename a thread or group",
    rebindable: true,
  },
  {
    id: "thread-move",
    scope: "Threads",
    chords: ["m"],
    label: "move a thread to a group",
    rebindable: true,
  },
  {
    id: "thread-pin",
    scope: "Threads",
    chords: ["p"],
    label: "pin a thread to the top of its group, or unpin it (▴)",
    rebindable: true,
  },
  {
    id: "delete",
    scope: "Threads",
    chords: ["x"],
    label: "delete a thread or group",
    rebindable: true,
  },
  {
    id: "undo",
    scope: "Threads",
    chords: ["u"],
    label: "undo a delete or a move, for 5 s after it",
    rebindable: true,
  },

  // Transcript
  {
    id: "transcript-prev",
    scope: "Transcript",
    chords: ["["],
    display: "[ ]",
    label: "previous, next block",
    rebindable: true,
  },
  {
    id: "transcript-next",
    scope: "Transcript",
    chords: ["]"],
    label: "next block",
    hideInHelp: true,
    rebindable: true,
  },
  {
    id: "transcript-open-image",
    scope: "Transcript",
    chords: ["o"],
    label: "open the block's image at full size (or click it); Esc closes",
    rebindable: true,
  },
  {
    id: "transcript-fold",
    scope: "Transcript",
    chords: ["return", "space"],
    label: "fold, unfold the block",
    rebindable: true,
  },

  // Approval
  {
    id: "approval-down",
    scope: "Approval",
    chords: ["down", "j"],
    display: "↑ ↓, j k",
    label: "choose",
    rebindable: true,
  },
  {
    id: "approval-up",
    scope: "Approval",
    chords: ["up", "k"],
    label: "choose previous",
    hideInHelp: true,
    rebindable: true,
  },
  {
    id: "approval-accept",
    scope: "Approval",
    chords: ["return"],
    label: "answer",
  },
  {
    id: "approval-reject",
    scope: "Approval",
    chords: ["escape"],
    label: "reject",
  },
];

// Non-keybindable reference rows shown in F1 alongside the keymap.
const INFO_ROWS: readonly InformationalRow[] = [
  {
    scope: "Prompt",
    keys: "/ or #",
    label:
      "after a space: the agent's commands, or the project's open pull requests",
    afterId: "plan",
  },
  {
    scope: "Prompt",
    keys: "@",
    label: "after a space: a project file, sent as a link",
    afterId: "plan",
  },
  {
    scope: "Prompt",
    keys: "Esc",
    label:
      "cancel the running turn; in a subagent with nothing running, back to its parent",
    afterId: "theme",
  },
  {
    scope: "Prompt",
    keys: "↑ (empty prompt)",
    label:
      "pick a queued prompt: ↑↓ move, Enter send now, s steer, e edit, x delete, Esc back",
    afterId: "theme",
  },
  {
    scope: "Prompt",
    keys: "↑ ↓",
    label:
      "on the first or last row: this thread's older or newer prompts; past the newest, the draft",
    afterId: "theme",
  },
  {
    scope: "Prompt",
    keys: "Esc Esc",
    label: "clear the prompt (↑ brings it back)",
    afterId: "theme",
  },
  {
    scope: "Threads",
    keys: "right-click",
    label: "a row's menu: rename, move, pin, delete (↑↓ Enter, Esc closes)",
    afterId: "undo",
  },
  {
    scope: "Transcript",
    keys: "click, ⌘click",
    label: "a link of a reply opens; a file path shows in Finder",
    afterId: "transcript-prev",
  },
];

export type ResolvedBinding = {
  id: KeyActionId;
  scope: KeyScope;
  chords: readonly KeyChord[];
  label: string;
  overridden: boolean;
};

export type Keymap = {
  bindings: ReadonlyMap<KeyActionId, ResolvedBinding>;
  matches: (event: KeyLike, actionId: KeyActionId) => boolean;
  displayKeys: (actionId: KeyActionId) => string;
  help: readonly KeyHint[];
  errors: readonly string[];
};

const parseDefaultChords = (raw: readonly string[]): KeyChord[] =>
  raw.map((s) => {
    const parsed = parseKeyChord(s);
    if (!parsed) throw new Error(`Invalid built-in key chord "${s}".`);
    return parsed;
  });

const byId = new Map<string, BindingSpec>(
  DEFAULT_BINDINGS.map((b) => [b.id, b]),
);

/**
 * Builds a resolved keymap from built-in defaults plus user `keybindings` overrides (SPEC-phase3 Step 23).
 * Any invalid or conflicting binding in the same scope is refused with an error message, keeping the default.
 */
export function buildKeymap(overrides: Record<string, string> = {}): Keymap {
  const resolved = new Map<KeyActionId, ResolvedBinding>();
  for (const spec of DEFAULT_BINDINGS) {
    resolved.set(spec.id, {
      id: spec.id,
      scope: spec.scope,
      chords: parseDefaultChords(spec.chords),
      label: spec.label,
      overridden: false,
    });
  }

  const errors: string[] = [];

  for (const [rawId, rawSpec] of Object.entries(overrides)) {
    const spec = byId.get(rawId);
    if (!spec || !spec.rebindable) {
      errors.push(`Unknown or non-rebindable keybinding action "${rawId}".`);
      continue;
    }
    const chord = parseKeyChord(rawSpec);
    if (!chord) {
      errors.push(
        `Invalid key "${rawSpec}" for "${rawId}"; keeping default ${resolved.get(spec.id)!.chords.map(formatKeyChord).join(", ")}.`,
      );
      continue;
    }

    const sig = chordSignature(chord);
    for (const other of resolved.values())
      if (
        other.id !== spec.id &&
        !other.overridden &&
        byId.get(other.id)!.yields &&
        other.chords.some((c) => chordSignature(c) === sig)
      )
        resolved.set(other.id, { ...other, chords: [] });
    let conflict: ResolvedBinding | null = null;
    for (const other of resolved.values()) {
      if (other.id === spec.id) continue;
      // Same scope conflict (or Global colliding with another Global binding).
      if (other.scope !== spec.scope) continue;
      if (other.chords.some((c) => chordSignature(c) === sig)) {
        conflict = other;
        break;
      }
    }

    if (conflict) {
      const defLabel = resolved
        .get(spec.id)!
        .chords.map(formatKeyChord)
        .join(", ");
      errors.push(
        `Key "${formatKeyChord(chord)}" conflicts (${spec.id} vs ${conflict.id}); kept ${defLabel}.`,
      );
      continue;
    }

    resolved.set(spec.id, {
      ...resolved.get(spec.id)!,
      chords: [chord],
      overridden: true,
    });
  }

  const displayKeys = (actionId: KeyActionId): string => {
    const spec = byId.get(actionId);
    const entry = resolved.get(actionId);
    if (!spec || !entry) return "";
    if (!entry.overridden && spec.display) return spec.display;
    return entry.chords.map(formatKeyChord).join(", ");
  };

  const help: KeyHint[] = [];
  for (const spec of DEFAULT_BINDINGS) {
    if (!spec.hideInHelp) {
      help.push({
        id: spec.id,
        scope: spec.scope,
        keys: displayKeys(spec.id),
        label: spec.label,
        ...(spec.palette ? { palette: spec.palette } : {}),
        ...(spec.action ? { action: spec.action } : {}),
      });
    }
    for (const info of INFO_ROWS) {
      if (info.afterId === spec.id) {
        help.push({
          scope: info.scope,
          keys: info.keys,
          label: info.label,
          ...(info.palette ? { palette: info.palette } : {}),
          ...(info.action ? { action: info.action } : {}),
        });
      }
    }
  }

  return {
    bindings: resolved,
    matches(event, actionId) {
      const entry = resolved.get(actionId);
      if (!entry) return false;
      return entry.chords.some((chord) => matchesKey(event, chord));
    },
    displayKeys,
    help,
    errors,
  };
}

export const defaultKeymap: Keymap = buildKeymap();

/** Default help rows, derived from the keymap so F1 and F5 stay in sync. */
export const keyHelp: readonly KeyHint[] = defaultKeymap.help;

type TakenKey = { chord: KeyChord; tip: string };

const MULTIPLEXER_TAKEN_KEYS: Record<
  "tmux" | "zellij" | "screen",
  readonly TakenKey[]
> = {
  tmux: [
    {
      chord: { name: "b", ctrl: true },
      tip: "press Ctrl+B twice, rebind in settings.json, or use Ctrl+K palette",
    },
  ],
  zellij: [
    {
      chord: { name: "p", ctrl: true },
      tip: "use Zellij locked mode, rebind in settings.json, or use Ctrl+K palette",
    },
    {
      chord: { name: "o", ctrl: true },
      tip: "use Zellij locked mode, rebind in settings.json, or use Ctrl+K palette",
    },
    {
      chord: { name: "g", ctrl: true },
      tip: "use Zellij locked mode, rebind in settings.json, or use Ctrl+K palette",
    },
    {
      chord: { name: "n", ctrl: true },
      tip: "use Zellij locked mode, rebind in settings.json, or use Ctrl+K palette",
    },
  ],
  screen: [
    {
      chord: { name: "a", ctrl: true },
      tip: "press Ctrl+A a or rebind in settings.json",
    },
  ],
};

/**
 * Checks the active keymap against keys captured by the detected terminal multiplexer (SPEC-phase3 Step 24).
 * Rebinding a conflicting action away from the captured key clears its warning.
 */
export function keymapWarnings(
  keymap: Keymap,
  caps: TerminalCapabilities | null,
): string[] {
  if (!caps) return [];
  const mux = caps.multiplexer;
  if (mux !== "tmux" && mux !== "zellij" && mux !== "screen") return [];

  const taken = MULTIPLEXER_TAKEN_KEYS[mux];
  const warnings: string[] = [];

  for (const { chord, tip } of taken) {
    const sig = chordSignature(chord);
    const label = formatKeyChord(chord);
    for (const binding of keymap.bindings.values()) {
      if (binding.chords.some((c) => chordSignature(c) === sig)) {
        warnings.push(`${mux} captures ${label} (${binding.label}) — ${tip}.`);
      }
    }
  }
  return warnings;
}
