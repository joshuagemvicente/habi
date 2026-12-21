import { ConsolePosition, createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { createAgentForInstance, providerRegistry } from "./agents/catalog";
import { startingHost } from "./agents/mcp/habi-server";
import type { Agent } from "./agents/types";
import { App, emptyState } from "./app";
import { runDoctor } from "./core/doctor";
import { runServiceCli, runServiceDaemon, spawnDetachedService } from "./core/service-cli";
import { servicePaths } from "./core/service-paths";
import { ensureService } from "./core/service-server";
import { instances, loadSettings, moveOldSettings, settingsPath } from "./core/settings";

const args = process.argv.slice(2);
const serviceNameArg = (() => {
  const idx = args.indexOf("--service-name");
  return idx >= 0 ? args[idx + 1] : undefined;
})();

if (args[0] === "doctor") {
  console.log(await runDoctor());
  process.exit(0);
}

if (args[0] === "service") {
  const res = await runServiceCli(args[1], { paths: servicePaths({ name: serviceNameArg }) });
  console.log(res.output);
  process.exit(res.code);
}

if (args.includes("--service")) {
  await runServiceDaemon({ name: serviceNameArg });
  // Daemon stays alive until idle grace exit or SIGTERM; keep process running via Bun.serve.
} else {
  // Before the screen opens, connect to (or auto-start) the background service so any startup error prints cleanly.
  await moveOldSettings();
  const settings = await loadSettings(settingsPath);
  const paths = servicePaths({ name: serviceNameArg });
  const link = await ensureService({
    paths,
    spawnService: () => spawnDetachedService({ paths }),
  });

  const renderer = await createCliRenderer({
    exitOnCtrlC: false, // App owns quitting so it disconnects cleanly
    useMouse: true,
    autoFocus: false, // a click focuses a pane through App's focus state, never a widget behind its back
    useKittyKeyboard: {}, // tells Ctrl+H/J/L apart from Backspace/Enter where the terminal supports it
    consoleOptions: { position: ConsolePosition.BOTTOM, sizePercent: 30 },
  });
  const agents: Agent[] = [];
  const tasks = startingHost(() => agents);
  // Built-in providers from the registry, then user-configured instances (for UI metadata & F4 sign-in).
  agents.push(
    ...providerRegistry.map((p) => p.create({ tasks })),
    ...instances(settings).map((inst) => createAgentForInstance(inst, tasks)),
  );
  createRoot(renderer).render(
    <App
      agents={agents}
      makeAgent={(i) => createAgentForInstance(i, tasks)}
      tasks={tasks}
      settings={settings}
      settingsPath={settingsPath}
      link={link}
      initialState={emptyState(settings)}
    />,
  );
}
