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
  const level = pct >= 95 ? "error" : pct >= 80 ? "warning" : "normal";
  const text =
    width >= 52
      ? `context ${pct}% · ${formatTokens(usage.used)} / ${formatTokens(usage.size)}`
      : `context ${pct}%`;
  return { text, level };
}

/** "$0.42 · limit 62% · resets in 1h 30m": the thread's cost and the agent's busiest limit (SPEC-phase2 steps 16 & 28). */
export function usageText(
  usage: Thread["usage"],
  limits: Limit[] = [],
  now = Date.now(),
): string {
  const parts: string[] = [];
  if (usage?.cost !== undefined) parts.push(`$${usage.cost.toFixed(2)}`);
  const top = limits
    .filter((l) => l.usedPercent !== undefined)
    .sort((a, b) => b.usedPercent! - a.usedPercent!)[0];
  if (top) {
    const left = top.resetsAt
      ? Math.max(0, Math.round((Date.parse(top.resetsAt) - now) / 60_000))
      : NaN;
    const reset = Number.isNaN(left)
      ? ""
      : ` · resets in ${left >= 60 ? `${Math.floor(left / 60)}h ${left % 60}m` : `${left}m`}`;
    parts.push(`limit ${Math.round(top.usedPercent!)}%${reset}`);
  }
  return parts.join(" · ");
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
