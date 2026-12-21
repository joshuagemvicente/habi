import { TextAttributes } from "@opentui/core";
import { Clickable } from "../components/Clickable";
import { useKeyboard } from "@opentui/react";
import { useMemo, useState } from "react";
import { Pane } from "../components/Pane";
import { useTheme } from "../hooks/useTheme";
import { listFolders, resolveFolder } from "../workspace/projects";
import type { Project } from "../state/types";
import type { AgentId } from "../agents/types";

// Picks the folder a new thread works in: any folder reached by path from ~/, or a known project
// (spec section 4), and the agent it runs (the Default agent setting, else the first; decision 14).

const ROWS = 10; // folder rows shown at once; the list scrolls with the highlight

export function NewThreadScreen(props: {
  projects: Project[];
  agents: { id: AgentId; label: string }[];
  defaultAgent: AgentId;
  onPick: (projectId: string, agentId: AgentId) => void;
  onOpenFolder: (path: string, agentId: AgentId) => void;
}) {
  const theme = useTheme();
  const [field, setField] = useState<"path" | "list" | "agent">("path");
  const [agentIndex, setAgentIndex] = useState(() => Math.max(0, props.agents.findIndex((a) => a.id === props.defaultAgent)));
  const agentId = props.agents[agentIndex]?.id ?? props.defaultAgent;
  // Tab goes through the fields that are shown.
  const fields = (["path", "list", "agent"] as const).filter(
    (f) => f === "path" || (f === "list" ? props.projects.length > 0 : props.agents.length > 1),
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
    const result = resolveFolder(value);
    if ("error" in result) return setError(result.error);
    props.onOpenFolder(result.path, agentId);
  };

  useKeyboard((key) => {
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

  const first = Math.max(0, Math.min(highlight - ROWS + 1, folders.length - ROWS));
  const muted = field === "path" ? undefined : TextAttributes.DIM;

  return (
    <Pane title="New thread" flexGrow={1} focused>
      <text attributes={TextAttributes.DIM}>Choose the folder this thread works in.</text>
      {props.agents.length > 1 && (
        <box flexDirection="row" flexShrink={0} gap={2} marginTop={1}>
          <text fg={field === "agent" ? theme.text.accent : theme.text.muted}>Agent</text>
          {props.agents.map((a, i) => (
            <Clickable key={a.id} onClick={() => (setField("agent"), setAgentIndex(i))}>
              <text attributes={i === agentIndex ? TextAttributes.BOLD : TextAttributes.DIM}>
                {i === agentIndex ? "● " : "○ "}
                {a.label}
              </text>
            </Clickable>
          ))}
        </box>
      )}
      <text marginTop={1} fg={field === "path" ? theme.text.accent : theme.text.muted}>Open folder</text>
      <box
        border
        borderStyle={field === "path" ? "heavy" : "rounded"}
        borderColor={field === "path" ? theme.border.focused : theme.border.default}
        height={3}
        flexShrink={0}
        onMouseDown={() => setField("path")}
      >
        <input
          value={text}
          focused={field === "path"}
          onInput={edit}
          // The input's own value, not `text`: a paste then Enter can arrive before the next render.
          onSubmit={(value) => open(highlight >= 0 ? `${base}${folders[highlight]}` : value)}
        />
      </box>
      <box
        flexGrow={1}
        flexDirection="column"
        overflow="hidden"
        // Not a scrollbox: the window follows the highlight, so the wheel moves the highlight like ↑↓.
        onMouseScroll={(e) => {
          const step = e.scroll?.direction === "up" ? -1 : e.scroll?.direction === "down" ? 1 : 0; // a sideways wheel does nothing
          if (step) setHighlight((h) => Math.min(folders.length - 1, Math.max(0, h + step)));
        }}
      >
        {folders.length === 0 && <text attributes={TextAttributes.DIM}>  no folders here</text>}
        {folders.slice(first, first + ROWS).map((name, i) => {
          const index = first + i;
          const on = index === highlight;
          return (
            <Clickable key={name} flexShrink={0} backgroundColor={on ? theme.bg.overlay : undefined}
              // First click highlights a folder, a click on the highlighted one opens it.
              onClick={() => (setField("path"), on ? open(`${base}${name}`) : setHighlight(index))}
            >
              <text attributes={muted}>
                {on ? "▶ " : "  "}
                {name}/
              </text>
            </Clickable>
          );
        })}
        {folders.length > ROWS && (
          <text attributes={TextAttributes.DIM}>  {folders.length} folders, ↑↓ to see more</text>
        )}
      </box>
      {props.projects.length > 0 && (
        <>
          <text fg={field === "list" ? theme.text.accent : theme.text.muted}>Projects</text>
          <select
            height={Math.min(props.projects.length, 3) * 2}
            flexShrink={0}
            options={props.projects.map((p) => ({ name: p.name, description: p.path }))}
            focused={field === "list"}
            onSelect={(index) => {
              const project = props.projects[index];
              if (project) props.onPick(project.id, agentId);
            }}
            onMouseDown={() => setField("list")}
          />
        </>
      )}
      {error && <text fg={theme.status.error}>Error: {error}</text>}
      <text attributes={TextAttributes.DIM}>{field === "agent" ? "←→ agent · Tab next · Esc back" : "↑↓ folder · → go in · Enter open · Tab next · Esc back"}</text>
    </Pane>
  );
}
