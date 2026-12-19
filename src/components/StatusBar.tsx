import { TextAttributes } from "@opentui/core";
import { permissionModes, type Limit, type PermissionMode } from "../agents/types";
import type { Thread } from "../state/types";

/** "ctx 25% · $0.42 · limit 62% · resets in 1h 30m": the thread's context and cost, and the agent's busiest limit (SPEC-phase2 step 16). */
export function usageText(usage: Thread["usage"], limits: Limit[] = [], now = Date.now()): string {
  const parts: string[] = [];
  if (usage?.size) parts.push(`ctx ${Math.round((usage.used / usage.size) * 100)}%`);
  if (usage?.cost !== undefined) parts.push(`$${usage.cost.toFixed(2)}`);
  const top = limits.filter((l) => l.usedPercent !== undefined).sort((a, b) => b.usedPercent! - a.usedPercent!)[0];
  if (top) {
    const left = top.resetsAt ? Math.max(0, Math.round((Date.parse(top.resetsAt) - now) / 60_000)) : NaN;
    const reset = Number.isNaN(left) ? "" : ` · resets in ${left >= 60 ? `${Math.floor(left / 60)}h ${left % 60}m` : `${left}m`}`;
    parts.push(`limit ${Math.round(top.usedPercent!)}%${reset}`);
  }
  return parts.join(" · ");
}
import { useTheme } from "../hooks/useTheme";
import { glyph } from "../theme";
import { Clickable } from "./Clickable";

/** The last row: name, key hints, the active thread's model and permission mode, and how many threads run and wait (right-aligned, never cut). */
export function StatusBar(props: {
  agentOff?: boolean; // the thread's agent is turned off (SPEC-providers section 2): its threads still work
  hints: string;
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
  usage?: string; // usageText(); left of the model
}) {
  const theme = useTheme();
  const mode = permissionModes.find((m) => m.id === props.permission)!;
  // Full access in the error colour: the one mode where nothing asks first.
  const modeFg = props.permission === "full" ? theme.status.error : props.permission === "supervised" ? undefined : theme.status.warning;
  const counts =
    props.width >= 90
      ? `${glyph.running} ${props.running} running · ${glyph.waiting} ${props.waiting} waiting `
      : `${glyph.running} ${props.running} · ${glyph.waiting} ${props.waiting} `;
  return (
    <box height={1} flexShrink={0} flexDirection="row">
      {props.alert ? (
        <text fg={theme.status.warning} flexGrow={1} flexShrink={1}>{` ${props.alert}`}</text>
      ) : (
        <text attributes={TextAttributes.DIM} flexGrow={1} flexShrink={1}>
          {" likha │ "}
          {props.hints}
        </text>
      )}
      {props.agentOff && <text flexShrink={0} fg={theme.status.warning}>{"agent off (F4) · "}</text>}
      {props.usage && <text flexShrink={0} attributes={TextAttributes.DIM}>{`${props.usage} · `}</text>}
      <Clickable flexShrink={0} onClick={props.onPickModel}>
        <text>{`${props.model} · `}</text>
      </Clickable>
      <Clickable flexShrink={0} onClick={props.onCyclePermission}>
        <text fg={modeFg}>{`${glyph.permission} ${props.width >= 90 ? mode.label : mode.short}`}</text>
      </Clickable>
      {props.plan && (
        <Clickable flexShrink={0} onClick={props.onTogglePlan}>
          <text fg={theme.text.accent}> · plan</text>
        </Clickable>
      )}
      <text flexShrink={0}>
        <span attributes={TextAttributes.DIM}> · </span>
        <span fg={props.running ? theme.text.accent : undefined} attributes={props.running ? 0 : TextAttributes.DIM}>
          {counts.split(" · ")[0]}
        </span>
        <span attributes={TextAttributes.DIM}> · </span>
        <span fg={props.waiting ? theme.status.warning : undefined} attributes={props.waiting ? 0 : TextAttributes.DIM}>
          {counts.split(" · ")[1]}
        </span>
      </text>
    </box>
  );
}
