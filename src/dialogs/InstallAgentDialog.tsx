import { textStyle } from "../theme";
import { useKeyboard } from "@opentui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  availableInstallMethods,
  checkInstall,
  runInstall,
  which,
  type BinaryCheck,
  type InstallMethod,
  type InstallRunner,
  type InstallSpec,
} from "../agents/install";
import { Backdrop } from "../components/Backdrop";
import { Clickable } from "../components/Clickable";
import { useTheme } from "../hooks/useTheme";

// Floating modal for installing an agent/harness CLI inside habi.
// Always shows the exact command and asks for confirmation before running anything,
// streams live output while installing, supports Esc to cancel, and re-checks PATH after.

const MAX_LOG_LINES = 8;

export type InstallAgentDialogProps = {
  spec: InstallSpec;
  /** True for upcoming Phase 3 agents not yet wired as a provider in habi. */
  planned?: boolean;
  /** Override available methods (for tests). */
  methods?: readonly InstallMethod[];
  /** Lists the methods, again after each step (for tests). */
  availableMethods?: (spec: InstallSpec) => readonly InstallMethod[];
  /** Injectable command runner (defaults to runInstall). */
  run?: InstallRunner;
  /** Injectable post-install binary check (defaults to checkInstall). */
  checkBinary?: (spec: InstallSpec) => BinaryCheck | Promise<BinaryCheck>;
  openUrl: (url: string) => void;
  /** Called after a successful install so the app refreshes agent detection. Resolves with a note for the user. */
  onInstalled?: () => Promise<string | undefined>;
  /** Called when the user presses Enter on the done screen (e.g. jump to sign-in or close). */
  onContinue?: () => void;
  onClose: () => void;
  width: number;
};

type Phase =
  | { name: "choose" }
  | { name: "running"; method: InstallMethod }
  | { name: "done"; check: BinaryCheck }
  | { name: "error"; code: number };

export function InstallAgentDialog(props: InstallAgentDialogProps) {
  const theme = useTheme();
  const [step, setStep] = useState(0); // what is installed changes the methods: Pi, then its adapter
  const methods = useMemo(
    () =>
      props.methods ??
      (props.availableMethods ?? availableInstallMethods)(props.spec),
    [props.methods, props.availableMethods, props.spec, step],
  );
  const [sel, setSel] = useState(0);
  const [phase, setPhase] = useState<Phase>({ name: "choose" });
  const [lines, setLines] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const current = methods[Math.min(sel, Math.max(0, methods.length - 1))];

  const startInstall = (method: InstallMethod) => {
    const abort = new AbortController();
    abortRef.current = abort;
    setNotice("");
    setLines([]);
    setPhase({ name: "running", method });
    const runner = props.run ?? runInstall;
    const verify = props.checkBinary ?? checkInstall;

    void runner(method, {
      signal: abort.signal,
      onOutput: (line) =>
        setLines((prev) => [...prev.slice(-(MAX_LOG_LINES - 1)), line]),
    })
      .then(async (result) => {
        if (result.aborted) {
          setPhase({ name: "choose" });
          setNotice("Install cancelled.");
          return;
        }
        if (!result.ok) {
          setPhase({ name: "error", code: result.code });
          return;
        }
        const check = await verify(props.spec);
        setPhase({ name: "done", check });
        if (!check.missing) setNotice((await props.onInstalled?.()) ?? "");
      })
      .catch((e: Error) => {
        setLines((prev) => [...prev.slice(-(MAX_LOG_LINES - 1)), e.message]);
        setPhase({ name: "error", code: -1 });
      })
      .finally(() => {
        abortRef.current = null;
      });
  };

  useKeyboard((key) => {
    if (key.name === "escape") {
      key.preventDefault();
      if (phase.name === "running") {
        abortRef.current?.abort();
        return;
      }
      return props.onClose();
    }
    if (phase.name === "running") return;

    if (key.name === "d") {
      key.preventDefault();
      return props.openUrl(props.spec.docsUrl);
    }

    if (phase.name === "done") {
      if (key.name === "return") {
        key.preventDefault();
        if (phase.check.missing) {
          setStep((n) => n + 1);
          setSel(0);
          return setPhase({ name: "choose" }); // the next command is shown and confirmed like the first
        }
        return (props.onContinue ?? props.onClose)();
      }
      return;
    }

    if (phase.name === "error") {
      if (key.name === "return" && current) {
        key.preventDefault();
        return startInstall(current);
      }
      return;
    }

    // phase.name === "choose"
    if (key.name === "up" && methods.length > 1) {
      key.preventDefault();
      return setSel((i) => (i - 1 + methods.length) % methods.length);
    }
    if (key.name === "down" && methods.length > 1) {
      key.preventDefault();
      return setSel((i) => (i + 1) % methods.length);
    }
    if (key.name === "return" && current) {
      key.preventDefault();
      return startInstall(current);
    }
  });

  const dialogWidth = Math.min(72, Math.max(44, props.width - 4));
  const DIM = textStyle.muted;

  return (
    <Backdrop zIndex={35}>
      <box
        width={dialogWidth}
        border
        borderStyle="rounded"
        borderColor={theme.border.focused}
        backgroundColor={theme.bg.overlay}
        flexDirection="column"
        paddingLeft={2}
        paddingRight={2}
        paddingTop={1}
        paddingBottom={1}
        title={` Install ${props.spec.label} `}
      >
        {props.planned && (
          <text fg={theme.status.warning} marginBottom={1}>
            {`${props.spec.label} (${props.spec.acpCommand}) is planned for an upcoming habi release. You can still install its CLI now.`}
          </text>
        )}

        <text>
          <span attributes={DIM}>{"Binary   "}</span>
          {props.spec.binary}
          <span attributes={DIM}>{`   ACP  ${props.spec.acpCommand}`}</span>
        </text>
        <Clickable onClick={() => props.openUrl(props.spec.docsUrl)}>
          <text>
            <span attributes={DIM}>{"Docs     "}</span>
            <span fg={theme.text.accent}>{props.spec.docsUrl}</span>
          </text>
        </Clickable>
        {props.spec.acpDocsUrl &&
          props.spec.acpDocsUrl !== props.spec.docsUrl && (
            <Clickable onClick={() => props.openUrl(props.spec.acpDocsUrl!)}>
              <text>
                <span attributes={DIM}>{"ACP      "}</span>
                <span fg={theme.text.muted}>{props.spec.acpDocsUrl}</span>
              </text>
            </Clickable>
          )}

        <text> </text>

        {phase.name === "choose" && (
          <>
            {methods.length === 0 ? (
              <text fg={theme.status.warning}>
                {`No automatic installer is listed for this OS (${process.platform}). Open the docs (d) to install manually.`}
              </text>
            ) : (
              <>
                {methods.map((m, i) => (
                  <Clickable
                    key={m.id}
                    onClick={() => (setSel(i), startInstall(m))}
                  >
                    <text>
                      <span attributes={DIM}>
                        {i === 0 ? "Method   " : "         "}
                      </span>
                      <span
                        fg={i === sel ? theme.text.accent : undefined}
                      >{`${i === sel ? "▸" : " "} ${m.label}`}</span>
                    </text>
                  </Clickable>
                ))}
                {current && (
                  <box
                    marginTop={1}
                    border
                    borderStyle="single"
                    borderColor={theme.border.default}
                    paddingLeft={1}
                    paddingRight={1}
                    flexDirection="column"
                  >
                    <text attributes={DIM}>
                      Command to run (press Enter to confirm):
                    </text>
                    <text fg={theme.text.primary}>{current.command}</text>
                    {current.requires && !which(current.requires) && (
                      <text fg={theme.status.warning}>
                        {`${current.requires} was not found on PATH. Install it first, or check the docs (d).`}
                      </text>
                    )}
                  </box>
                )}
              </>
            )}
          </>
        )}

        {phase.name === "running" && (
          <box flexDirection="column">
            <text
              fg={theme.text.accent}
            >{`Installing ${props.spec.label}…`}</text>
            <text attributes={DIM}>{phase.method.command}</text>
            <box
              marginTop={1}
              border
              borderStyle="single"
              borderColor={theme.border.default}
              paddingLeft={1}
              paddingRight={1}
              flexDirection="column"
            >
              {lines.length === 0 ? (
                <text attributes={DIM}>Running installer…</text>
              ) : (
                lines.map((line, i) => (
                  <text
                    key={`${i}-${line.slice(0, 16)}`}
                    attributes={DIM}
                    wrapMode="none"
                    truncate
                  >
                    {line}
                  </text>
                ))
              )}
            </box>
          </box>
        )}

        {phase.name === "done" && (
          <box flexDirection="column">
            {phase.check.installed ? (
              <>
                <text
                  fg={theme.status.success}
                >{`● ${props.spec.label} installed (${phase.check.path ?? props.spec.binary})`}</text>
                {phase.check.addedToPath && (
                  <text fg={theme.status.warning} marginTop={1}>
                    {`Added ${phase.check.addedToPath} to PATH for this session. Add it to your shell profile for future terminals.`}
                  </text>
                )}
              </>
            ) : phase.check.missing ? (
              <text fg={theme.status.warning}>
                {`${props.spec.label} is installed, but it also needs ${phase.check.missing}.`}
              </text>
            ) : (
              <text fg={theme.status.warning}>
                {`Install finished, but "${props.spec.binary}" was not found on PATH. Restart your terminal or check the docs (d).`}
              </text>
            )}
          </box>
        )}

        {phase.name === "error" && (
          <box flexDirection="column">
            <text
              fg={theme.status.error}
            >{`Install failed (exit ${phase.code}).`}</text>
            {lines.length > 0 && (
              <box
                marginTop={1}
                border
                borderStyle="single"
                borderColor={theme.status.error}
                paddingLeft={1}
                paddingRight={1}
                flexDirection="column"
              >
                {lines.slice(-4).map((line, i) => (
                  <text
                    key={`${i}-${line.slice(0, 16)}`}
                    attributes={DIM}
                    wrapMode="none"
                    truncate
                  >
                    {line}
                  </text>
                ))}
              </box>
            )}
          </box>
        )}

        {notice && (
          <text marginTop={1} fg={theme.text.accent}>
            {notice}
          </text>
        )}

        <text marginTop={1} attributes={DIM}>
          {phase.name === "running"
            ? "Esc cancel install"
            : phase.name === "done" && phase.check.missing
              ? "Enter next step · d open docs · Esc close"
              : phase.name === "done"
                ? props.planned
                  ? "Enter close · d open docs · Esc close"
                  : "Enter continue · d open docs · Esc close"
                : phase.name === "error"
                  ? "Enter retry · d open docs · Esc close"
                  : "↑↓ method · Enter install · d open docs · Esc cancel"}
        </text>
      </box>
    </Backdrop>
  );
}
