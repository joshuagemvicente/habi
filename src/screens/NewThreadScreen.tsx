import { textStyle } from "../theme";
import { Clickable } from "../components/Clickable";
import { useKeyboard } from "@opentui/react";
import { useEffect, useMemo, useState } from "react";
import { Pane } from "../components/Pane";
import { useTheme } from "../hooks/useTheme";
import { listFolders, resolveFolder } from "../workspace/projects";
import type { Project } from "../state/types";
import type { AgentId } from "../agents/types";

// Picks the folder a new thread works in: any folder reached by path from ~/, or a known project
// (spec section 4), and the agent it runs (only installed & enabled agents; the Default agent setting,
// else the first). When no agent is installed, offers in-app installation instead of a broken picker.

const ROWS = 10; // folder rows shown at once; the list scrolls with the highlight

export type InstallableAgent = {
  id: AgentId;
  label: string;
  binary: string;
  docsUrl?: string;
};

export function NewThreadScreen(props: {
  projects: Project[];
  agents: { id: AgentId; label: string }[];
  defaultAgent: AgentId;
  /** Missing agents that can be installed in-app when no installed agent is available. */
  installable?: InstallableAgent[];
  /** True when at least one agent is installed, but all of them are switched off in settings. */
  allOff?: boolean;
  /** True while a modal overlay (e.g. InstallAgentDialog) is open above this screen. */
  inactive?: boolean;
  onInstallAgent?: (agentId: AgentId) => void;
  onOpenSettings?: () => void;
  onPick: (projectId: string, agentId: AgentId) => void;
  onOpenFolder: (path: string, agentId: AgentId) => void;
}) {
  const theme = useTheme();
  const [field, setField] = useState<"path" | "list" | "agent">("path");
  const [agentIndex, setAgentIndex] = useState(() =>
    Math.max(
      0,
      props.agents.findIndex((a) => a.id === props.defaultAgent),
    ),
  );
  const [installIndex, setInstallIndex] = useState(0);
  // Keep agentIndex valid if installed agents arrive or change (e.g. after installing one in-app).
  useEffect(() => {
    const preferred = props.agents.findIndex(
      (a) => a.id === props.defaultAgent,
    );
    setAgentIndex((i) =>
      i >= 0 && i < props.agents.length ? i : preferred >= 0 ? preferred : 0,
    );
  }, [props.agents, props.defaultAgent]);
  const safeAgentIndex = Math.min(
    agentIndex,
    Math.max(0, props.agents.length - 1),
  );
  const agentId = props.agents[safeAgentIndex]?.id ?? props.defaultAgent;
  const installable = props.installable ?? [];
  const noAgents =
    props.agents.length === 0 &&
    (Boolean(props.allOff) || installable.length > 0);
  const safeInstallIndex = Math.min(
    installIndex,
    Math.max(0, installable.length - 1),
  );
  // Tab goes through the fields that are shown.
  const fields = (["path", "list", "agent"] as const).filter(
    (f) =>
      f === "path" ||
      (f === "list" ? props.projects.length > 0 : props.agents.length > 1),
  );
  const [text, setText] = useState("~/");
  const [highlight, setHighlight] = useState(-1); // -1 = none: Enter opens the typed path itself
  const [error, setError] = useState<string | null>(null);
  // PERF: reads the folder on every keystroke; fine for one folder, capped at 200 entries.
  const folders = useMemo(() => listFolders(text), [text]);
  const base = text.slice(0, text.lastIndexOf("/") + 1); // the typed folder, kept as typed (~ stays ~)

  const edit = (value: string) => {
    setText(value);
    setHighlight(-1);
    setError(null);
  };
  const enter = (name: string) => edit(`${base}${name}/`);
  const open = (value: string) => {
    if (!agentId) return;
    const result = resolveFolder(value);
    if ("error" in result) return setError(result.error);
    props.onOpenFolder(result.path, agentId);
  };

  useKeyboard((key) => {
    if (props.inactive) return;
    if (noAgents) {
      if (props.allOff) {
        if (key.name === "return") {
          key.preventDefault();
          props.onOpenSettings?.();
        }
        return;
      }
      if (installable.length === 0) return;
      if (key.name === "down" || key.name === "j") {
        key.preventDefault();
        return setInstallIndex((i) => (i + 1) % installable.length);
      }
      if (key.name === "up" || key.name === "k") {
        key.preventDefault();
        return setInstallIndex(
          (i) => (i - 1 + installable.length) % installable.length,
        );
      }
      if (key.name === "return") {
        key.preventDefault();
        const picked = installable[safeInstallIndex];
        if (picked) props.onInstallAgent?.(picked.id);
      }
      return;
    }
    if (key.name === "tab") {
      key.preventDefault();
      return setField((f) => fields[(fields.indexOf(f) + 1) % fields.length]!);
    }
    if (field === "agent" && (key.name === "left" || key.name === "right")) {
      key.preventDefault();
      const step = key.name === "right" ? 1 : props.agents.length - 1;
      return setAgentIndex((i) => (i + step) % props.agents.length);
    }
    if (field !== "path") return;
    if (key.name === "down") {
      key.preventDefault();
      setHighlight((h) => Math.min(h + 1, folders.length - 1));
    } else if (key.name === "up") {
      key.preventDefault();
      setHighlight((h) => Math.max(h - 1, -1));
    } else if (key.name === "right" && highlight >= 0) {
      key.preventDefault(); // without a highlight, → moves the text cursor as usual
      enter(folders[highlight]!);
    }
  });

  if (noAgents) {
    return (
      <Pane title="New thread" flexGrow={1} focused={!props.inactive}>
        {props.allOff ? (
          <box flexDirection="column" flexGrow={1} marginTop={1} gap={1}>
            <text fg={theme.status.warning} attributes={textStyle.heading}>
              All installed coding agents are turned off.
            </text>
            <text attributes={textStyle.muted}>
              Enable an installed agent in Settings › Providers (F2) to start a
              thread.
            </text>
            {props.onOpenSettings && (
              <Clickable onClick={() => props.onOpenSettings?.()}>
                <text fg={theme.text.accent}>
                  {"▸ Open Settings › Providers"}
                </text>
              </Clickable>
            )}
          </box>
        ) : (
          <box flexDirection="column" flexGrow={1} marginTop={1}>
            <text fg={theme.status.warning} attributes={textStyle.heading}>
              No coding agent installed
            </text>
            <text attributes={textStyle.muted} marginTop={1}>
              habi did not find Claude Code, Codex, or another supported agent
              CLI on your PATH.
            </text>
            {installable.length > 0 && (
              <box flexDirection="column" marginTop={1}>
                <text fg={theme.text.accent}>Install an agent inside habi</text>
                <box
                  border
                  borderStyle="rounded"
                  borderColor={theme.border.focused}
                  flexDirection="column"
                  paddingLeft={1}
                  paddingRight={1}
                  marginTop={1}
                >
                  {installable.map((item, i) => {
                    const on = i === safeInstallIndex;
                    return (
                      <Clickable
                        key={item.id}
                        flexShrink={0}
                        backgroundColor={on ? theme.bg.overlay : undefined}
                        onClick={() => (
                          setInstallIndex(i),
                          props.onInstallAgent?.(item.id)
                        )}
                      >
                        <text>
                          <span
                            fg={on ? theme.text.accent : undefined}
                            attributes={on ? textStyle.heading : undefined}
                          >
                            {`${on ? "▸ " : "  "}Install ${item.label}`}
                          </span>
                          <span
                            attributes={textStyle.muted}
                          >{`  (${item.binary})`}</span>
                        </text>
                      </Clickable>
                    );
                  })}
                </box>
              </box>
            )}
            <text attributes={textStyle.muted} marginTop={1}>
              Once installed, the agent will appear in the picker automatically.
              Open F2 › Providers for upcoming agents (Antigravity, OpenCode,
              Pi, Gemini CLI).
            </text>
          </box>
        )}
        <text attributes={textStyle.muted}>
          {props.allOff
            ? "Enter settings · Esc back"
            : "↑↓ agent · Enter install · F2 providers · Esc back"}
        </text>
      </Pane>
    );
  }

  const first = Math.max(
    0,
    Math.min(highlight - ROWS + 1, folders.length - ROWS),
  );
  const muted = field === "path" ? undefined : textStyle.muted;

  return (
    <Pane title="New thread" flexGrow={1} focused={!props.inactive}>
      <text attributes={textStyle.muted}>
        Choose the folder this thread works in.
      </text>
      {props.agents.length > 1 && (
        <box flexDirection="row" flexShrink={0} gap={2} marginTop={1}>
          <text fg={field === "agent" ? theme.text.accent : theme.text.muted}>
            Agent
          </text>
          {props.agents.map((a, i) => (
            <Clickable
              key={a.id}
              onClick={() => (setField("agent"), setAgentIndex(i))}
            >
              <text
                attributes={
                  i === safeAgentIndex ? textStyle.heading : textStyle.muted
                }
              >
                {i === safeAgentIndex ? "● " : "○ "}
                {a.label}
              </text>
            </Clickable>
          ))}
        </box>
      )}
      <text
        marginTop={1}
        fg={field === "path" ? theme.text.accent : theme.text.muted}
      >
        Open folder
      </text>
      <box
        border
        borderStyle={field === "path" ? "heavy" : "rounded"}
        borderColor={
          field === "path" ? theme.border.focused : theme.border.default
        }
        height={3}
        flexShrink={0}
        onMouseDown={() => setField("path")}
      >
        <input
          value={text}
          focused={field === "path" && !props.inactive}
          onInput={edit}
          // The input's own value, not `text`: a paste then Enter can arrive before the next render.
          onSubmit={(value) =>
            open(highlight >= 0 ? `${base}${folders[highlight]}` : value)
          }
        />
      </box>
      <box
        flexGrow={1}
        flexDirection="column"
        overflow="hidden"
        // Not a scrollbox: the window follows the highlight, so the wheel moves the highlight like ↑↓.
        onMouseScroll={(e) => {
          const step =
            e.scroll?.direction === "up"
              ? -1
              : e.scroll?.direction === "down"
                ? 1
                : 0; // a sideways wheel does nothing
          if (step)
            setHighlight((h) =>
              Math.min(folders.length - 1, Math.max(0, h + step)),
            );
        }}
      >
        {folders.length === 0 && (
          <text attributes={textStyle.muted}>{"  no folders here"}</text>
        )}
        {folders.slice(first, first + ROWS).map((name, i) => {
          const index = first + i;
          const on = index === highlight;
          return (
            <Clickable
              key={name}
              flexShrink={0}
              backgroundColor={on ? theme.bg.overlay : undefined}
              // First click highlights a folder, a click on the highlighted one opens it.
              onClick={() => (
                setField("path"),
                on ? open(`${base}${name}`) : setHighlight(index)
              )}
            >
              <text attributes={muted}>
                {on ? "▶ " : "  "}
                {name}/
              </text>
            </Clickable>
          );
        })}
        {folders.length > ROWS && (
          <text attributes={textStyle.muted}>
            {"  "}
            {folders.length} folders, ↑↓ to see more
          </text>
        )}
      </box>
      {props.projects.length > 0 && (
        <>
          <text fg={field === "list" ? theme.text.accent : theme.text.muted}>
            Projects
          </text>
          <select
            height={Math.min(props.projects.length, 3) * 2}
            flexShrink={0}
            options={props.projects.map((p) => ({
              name: p.name,
              description: p.path,
            }))}
            focused={field === "list" && !props.inactive}
            onSelect={(index) => {
              const project = props.projects[index];
              if (project && agentId) props.onPick(project.id, agentId);
            }}
            onMouseDown={() => setField("list")}
          />
        </>
      )}
      {error && <text fg={theme.status.error}>Error: {error}</text>}
      <text attributes={textStyle.muted}>
        {field === "agent"
          ? "←→ agent · Tab next · Esc back"
          : "↑↓ folder · → go in · Enter open · Tab next · Esc back"}
      </text>
    </Pane>
  );
}
