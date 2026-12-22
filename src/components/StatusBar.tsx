import { permissionModes, type PermissionMode } from "../agents/types";
import { useGlyphs, useTheme } from "../hooks/useTheme";
import { fitHints } from "../state/usage";
import { textStyle } from "../theme";
import { Clickable } from "./Clickable";

/** The last row: brand, adaptive hints (never colliding or mid-truncating), thread controls, and clickable fleet counts. */
export function StatusBar(props: {
  agentOff?: boolean; // the thread's agent is turned off (SPEC-providers section 2): its threads still work
  hints: string[];
  alert?: string; // in place of the hints, in the warning colour
  running: number;
  waiting: number;
  width: number;
  permission: PermissionMode;
  /** False when the thread's agent has no permission modes (e.g. pi; SPEC-phase3 D3): hides the mode pill. */
  showPermission?: boolean;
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
  const g = useGlyphs();
  const sep = ` ${g.sep} `;
  const showPermission = props.showPermission !== false;
  const mode = permissionModes.find((m) => m.id === props.permission)!;
  // Full access in the error colour: the one mode where nothing asks first.
  const modeFg =
    props.permission === "full"
      ? theme.status.error
      : props.permission === "supervised"
        ? undefined
        : theme.status.warning;
  const runningText =
    props.running > 0
      ? props.width >= 96
        ? `${g.running} ${props.running} running`
        : `${g.running} ${props.running}`
      : "";
  const waitingText =
    props.waiting > 0
      ? props.width >= 96
        ? `${g.waiting} ${props.waiting} waiting`
        : `${g.waiting} ${props.waiting}`
      : "";
  const modeLabel = showPermission
    ? `${g.permission} ${props.width >= 90 ? mode.label : mode.short}`
    : "";
  const rightLen =
    (props.agentOff ? `agent off (/connect)${sep}`.length : 0) +
    (props.usage ? props.usage.length + sep.length : 0) +
    props.model.length +
    (showPermission ? sep.length + modeLabel.length : 0) +
    (props.plan ? `${sep}plan`.length : 0) +
    (runningText ? sep.length + runningText.length : 0) +
    (waitingText ? sep.length + waitingText.length : 0);
  // 2 outer padding + "habi │ " (7) + 2 gap before right side
  const rawHintText = fitHints(
    props.hints,
    Math.max(0, props.width - rightLen - 11),
  );
  const hintText =
    g.sep === "·" ? rawHintText : rawHintText.replaceAll(" · ", sep);

  return (
    <box
      height={1}
      flexShrink={0}
      flexDirection="row"
      backgroundColor={theme.bg.surface}
      paddingLeft={1}
      paddingRight={1}
    >
      {props.alert ? (
        <text
          fg={theme.status.warning}
          flexGrow={1}
          flexShrink={1}
          wrapMode="none"
          truncate
          paddingRight={2}
        >
          {props.alert}
        </text>
      ) : (
        <text flexGrow={1} flexShrink={1} wrapMode="none" paddingRight={2}>
          <span fg={theme.text.accent} attributes={textStyle.heading}>
            habi
          </span>
          {hintText ? (
            <span fg={theme.text.muted}>{` ${g.bar} ${hintText}`}</span>
          ) : (
            ""
          )}
        </text>
      )}
      {props.agentOff && (
        <text
          flexShrink={0}
          fg={theme.status.warning}
        >{`agent off (/connect)${sep}`}</text>
      )}
      {props.usage && (
        <text
          flexShrink={0}
          fg={theme.text.muted}
        >{`${props.usage}${sep}`}</text>
      )}
      <Clickable flexShrink={0} onClick={props.onPickModel}>
        <text fg={theme.text.primary}>
          {showPermission ? `${props.model}${sep}` : props.model}
        </text>
      </Clickable>
      {showPermission && (
        <Clickable flexShrink={0} onClick={props.onCyclePermission}>
          <text fg={modeFg ?? theme.text.primary}>{modeLabel}</text>
        </Clickable>
      )}
      {props.plan && (
        <Clickable flexShrink={0} onClick={props.onTogglePlan}>
          <text fg={theme.text.accent}>{`${sep}plan`}</text>
        </Clickable>
      )}
      {runningText && (
        <>
          <text flexShrink={0} attributes={textStyle.muted}>
            {sep}
          </text>
          <Clickable flexShrink={0} onClick={props.onJumpRunning}>
            <text fg={theme.text.accent}>{runningText}</text>
          </Clickable>
        </>
      )}
      {waitingText && (
        <>
          <text flexShrink={0} attributes={textStyle.muted}>
            {sep}
          </text>
          <Clickable flexShrink={0} onClick={props.onJumpWaiting}>
            <text fg={theme.status.warning}>{waitingText}</text>
          </Clickable>
        </>
      )}
    </box>
  );
}
