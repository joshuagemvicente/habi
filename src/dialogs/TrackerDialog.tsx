import { useKeyboard, usePaste } from "@opentui/react";
import { useRef, useState } from "react";
import { Backdrop } from "../components/Backdrop";
import { useTheme } from "../hooks/useTheme";
import { textStyle } from "../theme";
import type { Tracker, TrackerValues } from "../workspace/issues";

// One issue tracker's setup, over Settings: only the fields that tracker needs. Enter asks the tracker whose
// values they are and saves them when it answers. The token is never shown: typed, it is dots; saved, the field is empty.

export type TrackerDialogProps = {
  tracker: Tracker;
  saved?: TrackerValues | null; // what is set up now: fills the fields that are not the token
  /** Checks and saves. Resolves with the account's name; rejects with why. */
  onSave: (values: Record<string, string>) => Promise<string>;
  onClose: () => void;
  width: number;
};

export function TrackerDialog(props: TrackerDialogProps) {
  const theme = useTheme();
  const { tracker } = props;
  const [form, setForm] = useState({
    at: 0,
    values: {
      site: props.saved?.site?.replace(/^https:\/\//, "") ?? "",
      email: props.saved?.email ?? "",
    } as Record<string, string>,
  });
  // From the newest value: several keys can come before one render.
  const live = useRef(form);
  const change = (next: typeof form) => setForm((live.current = next));
  const { at, values } = form;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string }>();
  const edit = (to: (value: string) => string) => {
    const { at, values } = live.current;
    const { key } = tracker.fields[at]!;
    change({ at, values: { ...values, [key]: to(values[key] ?? "") } });
  };

  useKeyboard((key) => {
    if (key.name === "escape") return props.onClose();
    if (busy) return;
    const n = tracker.fields.length;
    if (key.name === "tab" || key.name === "down" || key.name === "up") {
      const step = key.name === "up" || key.shift ? n - 1 : 1;
      return change({
        ...live.current,
        at: (live.current.at + step) % n,
      });
    }
    if (key.name === "return") {
      setBusy(true);
      setResult(undefined);
      return void props
        .onSave(live.current.values)
        .then(
          (who) => setResult({ ok: true, text: `Connected as ${who}.` }),
          (e: Error) => setResult({ ok: false, text: e.message }),
        )
        .finally(() => setBusy(false));
    }
    if (key.name === "backspace") return edit((v) => v.slice(0, -1));
    if (
      key.sequence &&
      key.sequence.length === 1 &&
      !key.ctrl &&
      !key.meta &&
      key.sequence >= " "
    )
      edit((v) => v + key.sequence);
  });
  usePaste(
    (event) =>
      !busy && edit((v) => v + new TextDecoder().decode(event.bytes).trim()),
  );

  return (
    <Backdrop zIndex={20}>
      <box
        width={Math.min(72, props.width - 4)}
        border
        borderStyle="rounded"
        borderColor={theme.border.focused}
        backgroundColor={theme.bg.overlay}
        flexDirection="column"
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
        title={` ${tracker.label} `}
      >
        <text attributes={textStyle.muted}>{tracker.how}</text>
        <text> </text>
        {tracker.fields.map((f, i) => {
          const value = values[f.key] ?? "";
          return (
            <text key={f.key} wrapMode="none" truncate>
              <span fg={i === at ? theme.text.accent : theme.text.muted}>
                {`${i === at ? "▸" : " "} ${f.label.padEnd(10)}`}
              </span>
              {f.key === "token" ? "•".repeat(value.length) : value}
              {!value && (
                <span attributes={textStyle.muted}>
                  {f.key === "token" && props.saved
                    ? "saved · type a new one to replace it"
                    : f.placeholder}
                </span>
              )}
            </text>
          );
        })}
        {(busy || result) && (
          <text
            marginTop={1}
            fg={
              busy
                ? undefined
                : result!.ok
                  ? theme.status.success
                  : theme.status.error
            }
          >
            {busy ? `Asking ${tracker.label}…` : result!.text}
          </text>
        )}
        <text marginTop={1} attributes={textStyle.muted}>
          {`${tracker.fields.length > 1 ? "Tab next field · " : ""}Enter check and save · Esc close`}
        </text>
        <text attributes={textStyle.muted}>
          Kept in the system keychain. In a prompt, type # to list the issues.
        </text>
      </box>
    </Backdrop>
  );
}
