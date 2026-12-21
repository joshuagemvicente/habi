import { ConsolePosition, createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { createAgentForInstance, providerRegistry } from "./agents/catalog";
import { startingHost } from "./agents/mcp/likha-server";
import { createMockAgent } from "./agents/mock";
import type { Agent } from "./agents/types";
import { App } from "./app";
import { loadState, openDb } from "./core/db";
import { instances, loadSettings, moveOldSettings, settingsPath } from "./core/settings";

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
const tasks = startingHost(() => agents); // AppProvider / Engine fills the task tools
// Built-in providers from the registry, then user-configured instances, then Mock.
agents.push(
  ...providerRegistry.map((p) => p.create({ tasks })),
  ...instances(settings).map((inst) => createAgentForInstance(inst, tasks)),
  createMockAgent(),
);
createRoot(renderer).render(
  <App
    agents={agents}
    makeAgent={(i) => createAgentForInstance(i, tasks)}
    tasks={tasks}
    settings={settings}
    settingsPath={settingsPath}
    db={db}
    initialState={initialState}
  />,
);
