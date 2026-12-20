import { TextAttributes } from "@opentui/core";
import { permissionModes, type Limit, type PermissionMode } from "../agents/types";
import { useTheme } from "../hooks/useTheme";
import type { Thread } from "../state/types";
import { glyph } from "../theme";
import { Clickable } from "./Clickable";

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

export type ContextPreview = { text: string; level: "normal" | "warning" | "error" };

/**
 * Context window preview for the composer's bottom border (SPEC-phase2 step 28):
 * "context 25% · 50k / 200k"; drops token counts on narrow widths, then the whole preview.
 */
export function contextPreview(usage: Thread["usage"], width = 80): ContextPreview | null {
  if (!usage?.size || width < 32) return null;
  const pct = Math.max(0, Math.round((usage.used / usage.size) * 100));
  const level = pct >= 95 ? "error" : pct >= 80 ? "warning" : "normal";
  const text = width >= 52 ? `context ${pct}% · ${formatTokens(usage.used)} / ${formatTokens(usage.size)}` : `context ${pct}%`;
  return { text, level };
}

/** "$0.42 · limit 62% · resets in 1h 30m": the thread's cost and the agent's busiest limit (SPEC-phase2 steps 16 & 28). */
export function usageText(usage: Thread["usage"], limits: Limit[] = [], now = Date.now()): string {
  const parts: string[] = [];
  if (usage?.cost !== undefined) parts.push(`$${usage.cost.toFixed(2)}`);
  const top = limits.filter((l) => l.usedPercent !== undefined).sort((a, b) => b.usedPercent! - a.usedPercent!)[0];
  if (top) {
    const left = top.resetsAt ? Math.max(0, Math.round((Date.parse(top.resetsAt) - now) / 60_000)) : NaN;
    const reset = Number.isNaN(left) ? "" : ` · resets in ${left >= 60 ? `${Math.floor(left / 60)}h ${left % 60}m` : `${left}m`}`;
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

/** The last row: brand, adaptive hints (never colliding or mid-truncating), thread controls, and clickable fleet counts. */
export function StatusBar(props: {
  agentOff?: boolean; // the thread's agent is turned off (SPEC-providers section 2): its threads still work
  hints: string[];
  alert?: string; // in place of the hints, in the warning colour
  running: number;
  waiting: number;
  width: number;
  permission: PermissionMode;
  plan: boolean;
  onCyclePermission: () => void;
  onTogglePlan: () => void;
  model: string;
  onPickModel: () => void;
  onJumpRunning?: () => void;
  onJumpWaiting?: () => void;
  usage?: string; // usageText(); left of the model
}) {
  const theme = useTheme();
  const mode = permissionModes.find((m) => m.id === props.permission)!;
  // Full access in the error colour: the one mode where nothing asks first.
  const modeFg = props.permission === "full" ? theme.status.error : props.permission === "supervised" ? undefined : theme.status.warning;
  const runningText = props.running > 0 ? (props.width >= 96 ? `${glyph.running} ${props.running} running` : `${glyph.running} ${props.running}`) : "";
  const waitingText = props.waiting > 0 ? (props.width >= 96 ? `${glyph.waiting} ${props.waiting} waiting` : `${glyph.waiting} ${props.waiting}`) : "";
  const modeLabel = `${glyph.permission} ${props.width >= 90 ? mode.label : mode.short}`;
  const rightLen =
    (props.agentOff ? "agent off (F4) · ".length : 0) +
    (props.usage ? props.usage.length + 3 : 0) +
    props.model.length + 3 +
    modeLabel.length +
    (props.plan ? " · plan".length : 0) +
    (runningText ? 3 + runningText.length : 0) +
    (waitingText ? 3 + waitingText.length : 0);
  // 2 outer padding + "likha │ " (8) + 2 gap before right side
  const hintText = fitHints(props.hints, Math.max(0, props.width - rightLen - 12));

  return (
    <box height={1} flexShrink={0} flexDirection="row" backgroundColor={theme.bg.surface} paddingLeft={1} paddingRight={1}>
      {props.alert ? (
        <text fg={theme.status.warning} flexGrow={1} flexShrink={1} wrapMode="none" truncate paddingRight={2}>
          {props.alert}
        </text>
      ) : (
        <text flexGrow={1} flexShrink={1} wrapMode="none" paddingRight={2}>
          <span fg={theme.text.accent} attributes={TextAttributes.BOLD}>likha</span>
          {hintText ? <span fg={theme.text.muted}>{` │ ${hintText}`}</span> : ""}
        </text>
      )}
      {props.agentOff && <text flexShrink={0} fg={theme.status.warning}>{"agent off (F4) · "}</text>}
      {props.usage && <text flexShrink={0} fg={theme.text.muted}>{`${props.usage} · `}</text>}
      <Clickable flexShrink={0} onClick={props.onPickModel}>
        <text fg={theme.text.primary}>{`${props.model} · `}</text>
      </Clickable>
      <Clickable flexShrink={0} onClick={props.onCyclePermission}>
        <text fg={modeFg ?? theme.text.primary}>{modeLabel}</text>
      </Clickable>
      {props.plan && (
        <Clickable flexShrink={0} onClick={props.onTogglePlan}>
          <text fg={theme.text.accent}> · plan</text>
        </Clickable>
      )}
      {runningText && (
        <>
          <text flexShrink={0} attributes={TextAttributes.DIM}>{" · "}</text>
          <Clickable flexShrink={0} onClick={props.onJumpRunning}>
            <text fg={theme.text.accent}>{runningText}</text>
          </Clickable>
        </>
      )}
      {waitingText && (
        <>
          <text flexShrink={0} attributes={TextAttributes.DIM}>{" · "}</text>
          <Clickable flexShrink={0} onClick={props.onJumpWaiting}>
            <text fg={theme.status.warning}>{waitingText}</text>
          </Clickable>
        </>
      )}
    </box>
  );
}
