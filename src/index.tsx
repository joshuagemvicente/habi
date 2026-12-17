import { ConsolePosition, createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { createClaudeAgent } from "./agents/claude";
import { createMockAgent } from "./agents/mock";
import { App } from "./app";
import { loadSettings, settingsPath } from "./state/settings";

const renderer = await createCliRenderer({
  exitOnCtrlC: false, // App owns quitting so it can stop agent processes first
  useMouse: true,
  autoFocus: false, // a click focuses a pane through App's focus state, never a widget behind its back
  useKittyKeyboard: {}, // tells Ctrl+H/J/L apart from Backspace/Enter where the terminal supports it
  consoleOptions: { position: ConsolePosition.BOTTOM, sizePercent: 30 },
});
const settings = await loadSettings(settingsPath);
const agents = [createClaudeAgent(), createMockAgent()]; // Claude Code first: new threads use it unless the user picks another
createRoot(renderer).render(<App agents={agents} settings={settings} settingsPath={settingsPath} />);
