// Pure formatting helpers for token counts, context window previews, rate limits, and status-bar hints.
import type { Limit } from "../agents/types";
import type { Thread } from "./types";

/** Formats a token count: raw under 1k, one decimal under 10k (9.5k), integer k (50k), and M from 1M (SPEC-phase2 step 28). */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${Number(m.toFixed(1))}M`;
  }
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1_000) return `${Number((n / 1000).toFixed(1))}k`;
  return String(Math.round(n));
}

export type ContextPreview = {
  text: string;
  level: "normal" | "warning" | "error";
};

/**
 * Context window preview for the composer's bottom border (SPEC-phase2 step 28):
 * "context 25% · 50k / 200k"; drops token counts on narrow widths, then the whole preview.
 */
export function contextPreview(
  usage: Thread["usage"],
  width = 80,
): ContextPreview | null {
  if (!usage?.size || width < 32) return null;
  const pct = Math.max(0, Math.round((usage.used / usage.size) * 100));
  const level = levelOf(pct);
  const text =
    width >= 52
      ? `context ${pct}% · ${formatTokens(usage.used)} / ${formatTokens(usage.size)}`
      : `context ${pct}%`;
  return { text, level };
}

export type UsagePart = { text: string; level: ContextPreview["level"] };

const ACCOUNT_POOLS = ["plan", "codex"]; // Claude's and Codex's; their other pools are for one model, or credits
const WINDOWS: Record<string, string> = {
  PT5H: "5h",
  P1D: "day",
  P7D: "week",
  P1M: "month",
};
const levelOf = (pct: number) =>
  pct >= 95 ? "error" : pct >= 80 ? "warning" : "normal";

/** The account's limits, one per window, the shortest first. */
function accountLimits(limits: Limit[]) {
  const used = limits.filter((l) => l.usedPercent !== undefined);
  const pool =
    ACCOUNT_POOLS.find((id) => used.some((l) => l.pool === id)) ??
    used[0]?.pool;
  const byWindow = new Map<string, Limit>();
  for (const l of used) {
    if (l.pool !== pool) continue;
    const name = WINDOWS[l.window ?? ""] ?? l.label;
    const known = byWindow.get(name);
    if (!known || known.usedPercent! < l.usedPercent!) byWindow.set(name, l);
  }
  const order = Object.values(WINDOWS);
  const at = (name: string) => order.indexOf(name) + 1 || order.length + 1;
  return [...byWindow]
    .map(([name, l]) => ({ ...l, name }))
    .sort((a, b) => at(a.name) - at(b.name));
}

/** "2h 0m", "41m", or "3d" from a day on. */
function timeLeft(resetsAt: string | undefined, now: number): string {
  const minutes = resetsAt
    ? Math.max(0, Math.round((Date.parse(resetsAt) - now) / 60_000))
    : NaN;
  if (Number.isNaN(minutes)) return "";
  return minutes >= 1440
    ? `${Math.floor(minutes / 1440)}d`
    : minutes >= 60
      ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
      : `${minutes}m`;
}

/**
 * The thread's cost and the account's limits: "$0.42", "5h 25% (2h 0m)", "week 41% (3d)". What does not fit in `room`
 * columns goes, in this order: the reset times, the lower limit, everything. sep: how wide the text between parts is.
 */
export function usageParts(
  usage: Thread["usage"],
  limits: Limit[] = [],
  room = Infinity,
  now = Date.now(),
  sep = 3,
): UsagePart[] {
  const all = accountLimits(limits);
  const top = Math.max(...all.map((l) => l.usedPercent!));
  const parts = (shown: typeof all, reset: boolean): UsagePart[] => [
    ...(usage?.cost !== undefined
      ? [{ text: `$${usage.cost.toFixed(2)}`, level: "normal" as const }]
      : []),
    ...shown.map((l): UsagePart => {
      const pct = Math.round(l.usedPercent!);
      const left = reset ? timeLeft(l.resetsAt, now) : "";
      return {
        text: `${l.name} ${pct}%${left && ` (${left})`}`,
        level: levelOf(pct),
      };
    }),
  ];
  const highest = all.filter((l) => l.usedPercent === top).slice(0, 1);
  return (
    [parts(all, true), parts(all, false), parts(highest, false)].find(
      (p) => p.reduce((n, { text }) => n + text.length + sep, 0) <= room,
    ) ?? []
  );
}

/** Picks as many whole hints as fit inside `budget` columns, so the status bar never truncates mid-word. */
export function fitHints(hints: string[], budget: number): string {
  const kept: string[] = [];
  let used = 0;
  for (const h of hints) {
    const add = (kept.length ? 3 : 0) + h.length;
    if (used + add > budget) break;
    kept.push(h);
    used += add;
  }
  return kept.join(" · ");
}
