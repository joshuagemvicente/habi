import { textStyle } from "../theme";
import { useKeyboard } from "@opentui/react";
import { useState } from "react";
import { instanceProviders } from "../agents/catalog";
import type { AgentInstance } from "../agents/instance";
import { useTheme } from "../hooks/useTheme";
import { Backdrop } from "../components/Backdrop";
import { instanceIdOk } from "../core/settings";

// "Add provider" (docs/SPEC-providers.md, section 4): page 1 picks the agent, page 2 names the instance and
// sets its config folder, binary and env. Enter adds it; Ctrl+Enter adds it and opens its sign-in. Esc goes back.

export type AddProviderDialogProps = {
  taken: string[]; // ids in use: the agents and the instances
  /** Resolves with why it was not added. */
  onAdd: (
    instance: AgentInstance,
    signIn: boolean,
  ) => Promise<string | undefined>;
  onClose: () => void;
  width: number;
};

const FIELDS = ["name", "configDir", "binary", "env"] as const;
type Field = (typeof FIELDS)[number];

/** The id from the name: lower case, "_" for anything else (T3 Code's instance ids, e.g. claude_personal). */
export const idFromName = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

/** "A=1 B=2": one KEY=value per word. NOTE: a value cannot hold a space; one line keeps the dialog's inputs single-line. */
export function parseEnv(text: string): Record<string, string> | string {
  const env: Record<string, string> = {};
  for (const word of text.trim().split(/\s+/).filter(Boolean)) {
    const at = word.indexOf("=");
    if (at < 1) return `"${word}" is not KEY=value`;
    env[word.slice(0, at)] = word.slice(at + 1);
  }
  return env;
}

export function AddProviderDialog(props: AddProviderDialogProps) {
  const theme = useTheme();
  const providers = instanceProviders();
  const [page, setPage] = useState<1 | 2>(1);
  const [agent, setAgent] = useState(0);
  const [field, setField] = useState<Field>("name");
  const [values, setValues] = useState<Record<Field, string>>({
    name: "",
    configDir: "",
    binary: "",
    env: "",
  });
  const [tried, setTried] = useState(false); // show the errors after the first Enter
  const [refused, setRefused] = useState("");
  const pick = providers[agent]!;
  const shortLabel = pick.label.split(" ")[0]!;
  const id = idFromName(values.name);
  const env = parseEnv(values.env);
  const error = !id
    ? "Give it a name."
    : props.taken.includes(id)
      ? `The id ${id} is in use.`
      : !instanceIdOk(id)
        ? `The id ${id} must start with a letter.`
        : typeof env === "string"
          ? env
          : "";

  useKeyboard((key) => {
    if (key.name === "escape") return page === 2 ? setPage(1) : props.onClose();
    if (page === 1) {
      if (
        key.name === "left" ||
        key.name === "right" ||
        key.name === "up" ||
        key.name === "down"
      )
        return setAgent((agent + 1) % providers.length);
      if (key.name === "return") return setPage(2);
      return;
    }
    const at = FIELDS.indexOf(field);
    if (key.name === "tab" || key.name === "down")
      return setField(
        FIELDS[(at + (key.shift ? FIELDS.length - 1 : 1)) % FIELDS.length]!,
      );
    if (key.name === "up")
      return setField(FIELDS[(at + FIELDS.length - 1) % FIELDS.length]!);
    if (key.name === "return") {
      setTried(true);
      if (error || typeof env === "string") return;
      const trim = (v: string) => v.trim() || undefined;
      const added = props.onAdd(
        {
          id,
          agent: pick.id,
          name: values.name.trim(),
          configDir: trim(values.configDir),
          binary: trim(values.binary),
          env: Object.keys(env).length ? env : undefined,
        },
        key.ctrl || key.meta,
      );
      void added.then((why) => setRefused(why ?? ""));
    }
  });

  const row = (f: Field, label: string, placeholder: string, note = "") => (
    <box flexDirection="row" flexShrink={0}>
      <text fg={field === f ? theme.text.accent : undefined}>
        {label.padEnd(9)}
      </text>
      <input
        flexGrow={1}
        value={values[f]}
        placeholder={placeholder}
        focused={field === f}
        onInput={(v) => setValues((old) => ({ ...old, [f]: v }))}
      />
      {note && <text attributes={textStyle.muted}>{`  ${note}`}</text>}
    </box>
  );

  return (
    <Backdrop zIndex={30}>
      <box
        width={Math.min(72, props.width - 4)}
        border
        borderStyle="rounded"
        borderColor={theme.border.focused}
        backgroundColor={theme.bg.overlay}
        flexDirection="column"
        paddingLeft={1}
        paddingRight={1}
        title=" Add provider "
      >
        <text>
          <span fg={page === 1 ? theme.text.accent : undefined}>
            {"1 Agent    "}
          </span>
          {providers
            .map((a, i) =>
              i === agent
                ? `▸ ${a.label.split(" ")[0]}   `
                : `  ${a.label.split(" ")[0]}   `,
            )
            .join("")}
        </text>
        {page === 2 && (
          <box flexDirection="column">
            {row(
              "name",
              "2 Name",
              `${shortLabel} Personal`,
              id ? `id ${id}` : "",
            )}
            {row(
              "configDir",
              "  Config",
              id
                ? `~/.${id}  (empty: the default folder)`
                : "empty: the default folder",
              pick.configDirEnv ? `(${pick.configDirEnv})` : "",
            )}
            {row("binary", "  Binary", pick.binary)}
            {row("env", "  Env", "KEY=value KEY2=value")}
            {((tried && error) || refused) && (
              <text fg={theme.status.error}>{error || refused}</text>
            )}
          </box>
        )}
        <text marginTop={1} attributes={textStyle.muted}>
          {page === 1
            ? "←→ choose · Enter next · Esc close"
            : "Tab next field · Enter add · Ctrl+Enter add and sign in · Esc back"}
        </text>
      </box>
    </Backdrop>
  );
}
