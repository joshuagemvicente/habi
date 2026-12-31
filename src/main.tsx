import { ConsolePosition, createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import pkg from "../package.json";
import { createAgentForInstance, providerRegistry } from "./agents/catalog";
import { startingHost } from "./agents/mcp/habi-server";
import type { Agent } from "./agents/types";
import { App, emptyState } from "./app";
import { systemCopy } from "./core/clipboard";
import { formatHelp, formatVersion, parseCliArgs } from "./core/cli";
import { runDoctor } from "./core/doctor";
import {
  runServiceCli,
  runServiceDaemon,
  spawnDetachedService,
} from "./core/service-cli";
import { servicePaths } from "./core/service-paths";
import { createReviews } from "./workspace/review";
import { ensureService } from "./core/service-server";
import { availableUpdate, currentService, runUpdate } from "./core/update";
import {
  instances,
  loadSettings,
  moveOldSettings,
  reviewDir,
  settingsPath,
} from "./core/settings";

// `bun dev` of habi itself; NODE_ENV alone can also be set in the shell of someone who runs an installed habi.
const devBuild =
  process.env.NODE_ENV === "development" &&
  process.env.npm_package_name === pkg.name;

const command = parseCliArgs(process.argv.slice(2), process.cwd());

if (command.kind === "help") {
  console.log(formatHelp(pkg.version));
  process.exit(0);
}

if (command.kind === "version") {
  console.log(formatVersion(pkg.version));
  process.exit(0);
}

if (command.kind === "error") {
  console.error(command.message);
  process.exit(1);
}

if (command.kind === "doctor") {
  console.log(await runDoctor({ serviceName: command.serviceName }));
  const { updateCheck } = await loadSettings(settingsPath);
  const next = updateCheck && (await availableUpdate({ version: pkg.version }));
  if (next) console.log(`\nhabi ${next} is out. Run: habi update`);
  process.exit(0);
}

if (command.kind === "update") {
  process.exit(
    await runUpdate({
      version: pkg.version,
      paths: servicePaths({ name: command.serviceName }),
      confirm: (question) => Boolean(process.stdin.isTTY) && confirm(question),
    }),
  );
}

if (command.kind === "service") {
  const res = await runServiceCli(command.subcommand, {
    paths: servicePaths({ name: command.serviceName }),
  });
  console.log(res.output);
  process.exit(res.code);
}

if (command.kind === "daemon") {
  await runServiceDaemon({ name: command.serviceName });
  // Daemon stays alive until idle grace exit or SIGTERM; keep process running via Bun.serve.
} else {
  if (command.cwd !== process.cwd()) {
    process.chdir(command.cwd);
  }

  // Before the screen opens, connect to (or auto-start) the background service so any startup error prints cleanly.
  await moveOldSettings();
  const settings = await loadSettings(settingsPath);
  const paths = servicePaths({ name: command.serviceName });
  const connect = () =>
    ensureService({
      paths,
      spawnService: () =>
        spawnDetachedService({
          paths,
          cwd: command.cwd,
          // Its agents would inherit it, and their own builds would run as development ones.
          env: devBuild ? { NODE_ENV: undefined } : undefined,
        }),
    });
  const start = () => {
    const slow = setTimeout(
      () =>
        console.error(
          "Starting the habi service… A large history can take a minute.",
        ),
      1000,
    );
    return connect().finally(() => clearTimeout(slow));
  };
  // A service from before an update is replaced, or the reason is said here, not on a screen that never fills.
  const link = await currentService({
    version: pkg.version,
    paths,
    connect: start,
    confirm: (question) => Boolean(process.stdin.isTTY) && confirm(question),
  });
  if (typeof link === "string") {
    console.error(link);
    process.exit(1);
  }

  const renderer = await createCliRenderer({
    exitOnCtrlC: false, // App owns quitting so it disconnects cleanly
    useMouse: true,
    autoFocus: false, // a click focuses a pane through App's focus state, never a widget behind its back
    useKittyKeyboard: {}, // tells Ctrl+H/J/L apart from Backspace/Enter where the terminal supports it
    consoleOptions: { position: ConsolePosition.BOTTOM, sizePercent: 30 },
  });
  const agents: Agent[] = [];
  const tasks = startingHost(() => agents);
  // Built-in providers from the registry, then user-configured instances (for UI metadata & sign-in).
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
      openPath={process.cwd()}
      reconnect={connect}
      systemCopy={systemCopy()}
      trackers={{ secrets: Bun.secrets, fetch }}
      reviews={createReviews(reviewDir)}
      version={`v${pkg.version}`}
      devBuild={devBuild}
      checkUpdate={
        settings.updateCheck
          ? () => availableUpdate({ version: pkg.version })
          : undefined
      }
      initialState={emptyState(settings, command.cwd)}
    />,
  );
}
