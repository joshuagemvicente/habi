import { ConsolePosition, createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { createClaudeAgent } from "./agents/claude";
import { createCodexAgent } from "./agents/codex";
import { likhaServer, startingHost } from "./agents/likha-mcp";
import type { Agent } from "./agents/types";
import { createMockAgent } from "./agents/mock";
import { App } from "./app";
import { loadState, openDb } from "./state/db";
import { instances, loadSettings, moveOldSettings, settingsPath } from "./state/settings";

// Before the screen opens, so an error (such as a database from a newer likha) shows in the terminal.
await moveOldSettings();
const settings = await loadSettings(settingsPath);
const db = openDb();
const initialState = loadState(db, settings, process.cwd());

const renderer = await createCliRenderer({
  exitOnCtrlC: false, // App owns quitting so it can stop agent processes first
  useMouse: true,
  autoFocus: false, // a click focuses a pane through App's focus state, never a widget behind its back
  useKittyKeyboard: {}, // tells Ctrl+H/J/L apart from Backspace/Enter where the terminal supports it
  consoleOptions: { position: ConsolePosition.BOTTOM, sizePercent: 30 },
});
const agents: Agent[] = [];
const tasks = startingHost(() => agents); // AppProvider fills the task tools
// The order the new-thread screen shows; the first is used when the Default agent setting is not here.
// Instances (SPEC-providers step 7) follow the built-in agents; each is its own process with its own account.
const instanceAgent = (p: ReturnType<typeof instances>[number]) => (p.agent === "claude" ? createClaudeAgent([likhaServer(tasks)], undefined, p) : createCodexAgent(p));
agents.push(createClaudeAgent([likhaServer(tasks)]), createCodexAgent(), ...instances(settings).map(instanceAgent), createMockAgent());
createRoot(renderer).render(<App agents={agents} makeAgent={(i) => instanceAgent({ ...i, enabled: true })} tasks={tasks} settings={settings} settingsPath={settingsPath} db={db} initialState={initialState} />);
