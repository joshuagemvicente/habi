import { textStyle } from "../theme";
import { useKeyboard, usePaste } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import type {
  AuthMethod,
  AuthStatus,
  ProviderAuth,
  RunInTerminal,
} from "../agents/auth";
import { AGENT_BUSY } from "../core/protocol";
import { useTheme } from "../hooks/useTheme";
import { Backdrop } from "../components/Backdrop";
import { Clickable } from "../components/Clickable";

// One agent's sign-in, over the current view (docs/SPEC-providers.md, section 3): status, the sign-in methods,
// the link (and device code), the code and key fields, on/off, sign out. Esc closes it, or stops what runs.

export type ProviderDialogProps = {
  label: string; // "Claude Code"
  auth: ProviderAuth;
  enabled: boolean;
  onToggle: () => void; // o: on or off for new threads
  apiKey?: {
    save: (key: string) => Promise<void>;
    remove: () => Promise<unknown>;
    saved: () => Promise<boolean>;
  }; // Claude: the keychain key (step 3)
  /** After a sign-in change, so the next turn uses the new account. Resolves with why it did not restart. */
  onRestart: (force?: boolean) => Promise<string | undefined>;
  /** Offered when the agent CLI is not installed on PATH. */
  onInstall?: () => void;
  /** Official docs URL shown when the CLI is not installed. */
  docsUrl?: string;
  openUrl: (url: string) => void;
  terminal?: RunInTerminal; // OpenCode: its own sign-in screens
  onClose: () => void;
  width: number;
};

type Phase =
  | { name: "idle" }
  | { name: "signing"; label: string; link?: string; userCode?: string }
  | { name: "code"; link: string } // Claude: the code from the browser page
  | { name: "key"; value: string; method: AuthMethod } // masked
  | { name: "restart" }; // a turn runs: restart now?

const KEY_METHOD: AuthMethod = {
  id: "habi-api-key",
  label: "API key …",
  kind: "key",
};

export function ProviderDialog(props: ProviderDialogProps) {
  const theme = useTheme();
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [keySaved, setKeySaved] = useState(false); // Claude: the agent starts with the keychain's API key
  const [sel, setSel] = useState(0);
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const [message, setMessage] = useState("");
  const stop = useRef<AbortController | null>(null);
  const answer = useRef<((code: string) => void) | null>(null); // the code field gives the code to claude
  const methods = [
    ...props.auth.methods.map((m) =>
      m.kind === "key" ? { ...m, label: `${m.label} …` } : m,
    ),
    ...(props.apiKey ? [KEY_METHOD] : []),
  ];

  const check = () => {
    setStatus(null);
    void props.auth
      .status()
      .then(setStatus, (e: Error) =>
        setStatus({ installed: true, signedIn: false, error: e.message }),
      );
    void props.apiKey?.saved().then(setKeySaved, () => setKeySaved(false));
  };
  useEffect(check, [props.auth]);

  // After a change: check again, and restart the agent (ask first while a turn runs).
  const changed = async (done: string) => {
    setMessage(done);
    check();
    await restart();
  };
  // A running turn may be another terminal's, so the service decides: refused, it asks here first.
  const restart = async (force?: boolean) => {
    const refused = await props.onRestart(force);
    setPhase(refused === AGENT_BUSY ? { name: "restart" } : { name: "idle" });
    if (refused && refused !== AGENT_BUSY) setMessage(refused);
  };
  const fail = (e: Error) => (
    setPhase({ name: "idle" }),
    setMessage(e.message)
  );

  const signIn = (method: AuthMethod, key?: string) => {
    setMessage("");
    if (method === KEY_METHOD)
      return void props
        .apiKey!.save(key!)
        .then(() => changed("The API key is saved in the keychain."), fail);
    const abort = (stop.current = new AbortController());
    setPhase({ name: "signing", label: method.label });
    void props.auth
      .signIn(method.id, {
        signal: abort.signal,
        key,
        terminal: props.terminal,
        link: (url, userCode) => {
          props.openUrl(url);
          // Claude's link methods: the page shows a code, which the user types here.
          if (
            props.auth.methods.some((m) => m.id === "claudeai") &&
            method.kind === "link"
          )
            setPhase({ name: "code", link: url });
          else
            setPhase({
              name: "signing",
              label: method.label,
              link: url,
              userCode,
            });
        },
        code: () =>
          new Promise<string>((resolve) => (answer.current = resolve)),
      })
      .then(
        () =>
          changed(
            method.kind === "terminal"
              ? "Done."
              : `Signed in with ${method.label.replace(" …", "")}.`,
          ),
        fail,
      )
      .finally(() => (stop.current = null));
  };

  const signOut = () =>
    void props.auth
      .signOut({ terminal: props.terminal })
      .then(() => props.apiKey?.remove())
      .then(() => changed("Signed out."), fail);

  const notInstalled = Boolean(status && !status.installed);

  useKeyboard((key) => {
    if (phase.name === "key") {
      if (key.name === "escape") return setPhase({ name: "idle" });
      if (key.name === "return")
        return phase.value.trim()
          ? signIn(phase.method, phase.value)
          : undefined;
      if (key.name === "backspace")
        return setPhase({ ...phase, value: phase.value.slice(0, -1) });
      if (
        key.sequence &&
        key.sequence.length === 1 &&
        !key.ctrl &&
        !key.meta &&
        key.sequence >= " "
      )
        setPhase({ ...phase, value: phase.value + key.sequence });
      return;
    }
    if (phase.name === "restart") {
      if (key.name === "y")
        return void (setPhase({ name: "idle" }), restart(true));
      if (key.name === "n" || key.name === "escape")
        return (
          setPhase({ name: "idle" }),
          setMessage(
            `${props.label} uses the new sign-in after its next start.`,
          )
        );
      return;
    }
    if (key.name === "escape")
      return phase.name === "idle"
        ? props.onClose()
        : (stop.current?.abort(), setPhase({ name: "idle" }));
    if (phase.name !== "idle") return; // the code field has its own keys
    if (notInstalled) {
      if ((key.name === "return" || key.name === "i") && props.onInstall)
        return props.onInstall();
      if (key.name === "d" && props.docsUrl)
        return props.openUrl(props.docsUrl);
      if (key.name === "o") return props.onToggle();
      if (key.name === "r") return check();
      return;
    }
    if (methods.length > 0) {
      if (key.name === "up")
        return setSel((sel - 1 + methods.length) % methods.length);
      if (key.name === "down") return setSel((sel + 1) % methods.length);
      if (key.name === "return") {
        const method = methods[sel]!;
        return method.kind === "key"
          ? setPhase({ name: "key", value: "", method })
          : signIn(method);
      }
    }
    if (key.name === "o") return props.onToggle();
    if (key.name === "s") return signOut();
    if (key.name === "r") return check();
  });
  usePaste(
    (event) =>
      phase.name === "key" &&
      setPhase({
        ...phase,
        value: phase.value + new TextDecoder().decode(event.bytes).trim(),
      }),
  );

  const width = Math.min(64, props.width - 4);
  const userText = !status
    ? "Checking…"
    : !status.installed
      ? `Not installed: ${status.error ?? `${props.label}'s CLI is not on your PATH.`}`
      : status.signedIn
        ? (status.user ?? "Signed in")
        : keySaved
          ? "Uses the API key in the keychain"
          : `Not signed in${status.error ? ` · ${status.error}` : ""}`;
  const methodText = status?.signedIn
    ? status.method
    : keySaved
      ? "API key (keychain)"
      : undefined;
  return (
    <Backdrop zIndex={20}>
      <box
        width={width}
        border
        borderStyle="rounded"
        borderColor={theme.border.focused}
        backgroundColor={theme.bg.overlay}
        flexDirection="column"
        paddingLeft={2}
        paddingRight={2}
        paddingTop={2}
        paddingBottom={2}
        title={` ${props.label}${status?.version ? `  ${status.version}` : ""} `}
      >
        <text>
          <span attributes={textStyle.muted}>{"Status   "}</span>
          <span fg={props.enabled ? theme.status.success : theme.text.muted}>
            {props.enabled ? "on ●" : "off ○"}
          </span>
        </text>
        <text>
          <span attributes={textStyle.muted}>{"User     "}</span>
          {userText}
        </text>
        {methodText && (
          <text>
            <span attributes={textStyle.muted}>{"Method   "}</span>
            {methodText}
          </text>
        )}
        {status?.providers?.map((name, i) => (
          <text key={name}>
            <span attributes={textStyle.muted}>
              {i === 0 ? "Uses     " : "         "}
            </span>
            {name}
          </text>
        ))}
        <text> </text>
        {notInstalled ? (
          <box flexDirection="column">
            {props.onInstall && (
              <Clickable onClick={() => props.onInstall?.()}>
                <text>
                  <span attributes={textStyle.muted}>{"Install  "}</span>
                  <span
                    fg={theme.text.accent}
                  >{`▸ Install ${props.label}…`}</span>
                </text>
              </Clickable>
            )}
            {props.docsUrl && (
              <Clickable onClick={() => props.openUrl(props.docsUrl!)}>
                <text>
                  <span attributes={textStyle.muted}>{"Docs     "}</span>
                  <span fg={theme.text.muted}>{props.docsUrl}</span>
                </text>
              </Clickable>
            )}
          </box>
        ) : methods.length === 0 ? (
          <text attributes={textStyle.muted}>
            {"Sign in  Managed in the agent's own CLI (terminal)."}
          </text>
        ) : (
          methods.map((m, i) => (
            <Clickable
              key={m.id}
              onClick={() =>
                phase.name === "idle" &&
                (setSel(i),
                m.kind === "key"
                  ? setPhase({ name: "key", value: "", method: m })
                  : signIn(m))
              }
            >
              <text>
                <span attributes={textStyle.muted}>
                  {i === 0 ? "Sign in  " : "         "}
                </span>
                <span
                  fg={i === sel ? theme.text.accent : undefined}
                >{`${i === sel ? "▸" : " "} ${m.label}`}</span>
              </text>
            </Clickable>
          ))
        )}
        {phase.name === "signing" && (
          <box flexDirection="column" marginTop={1}>
            <text>
              {phase.link ? `Open: ${phase.link}` : `Starting ${phase.label}…`}
            </text>
            {phase.userCode && <text>{`Code:  ${phase.userCode}`}</text>}
            {phase.link && (
              <text attributes={textStyle.muted}>
                Waiting for the browser… Esc stops.
              </text>
            )}
          </box>
        )}
        {phase.name === "code" && (
          <box flexDirection="column" marginTop={1}>
            <text>{`Open: ${phase.link}`}</text>
            <box flexDirection="row">
              <text>{"Code from the page: "}</text>
              <input
                flexGrow={1}
                focused
                placeholder="paste the code"
                onSubmit={(code) =>
                  code.trim() &&
                  (answer.current?.(code),
                  setPhase({
                    name: "signing",
                    label: "the code",
                    link: phase.link,
                  }))
                }
              />
            </box>
          </box>
        )}
        {phase.name === "key" && (
          <text marginTop={1}>
            {"API key: "}
            {"•".repeat(phase.value.length)}
            <span attributes={textStyle.muted}>
              {phase.value ? "" : "type or paste · Enter save · Esc back"}
            </span>
          </text>
        )}
        {phase.name === "restart" && (
          <text
            marginTop={1}
          >{`Restart ${props.label} now? Its running turn stops. y / n`}</text>
        )}
        {message && (
          <text marginTop={1} fg={theme.text.accent}>
            {message}
          </text>
        )}
        <text marginTop={1} attributes={textStyle.muted}>
          {notInstalled
            ? `${props.onInstall ? "Enter install · " : ""}${props.docsUrl ? "d docs · " : ""}o on/off · r check again · Esc close`
            : "↑↓ choose · Enter sign in · o on/off · s sign out · r check again · Esc close"}
        </text>
      </box>
    </Backdrop>
  );
}
