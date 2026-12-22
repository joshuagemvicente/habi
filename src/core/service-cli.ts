// Phase 3 Part A (Steps 6, 7, 8): detached background service daemon (`habi --service`),
// lifecycle CLI (`habi service status|stop|restart`), and `~/.habi/service.log`.
import {
  appendFileSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { dirname } from "node:path";
import { createAgentForInstance, providerRegistry } from "../agents/catalog";
import { startingHost } from "../agents/mcp/habi-server";
import type { Agent } from "../agents/types";
import { loadState, openDb } from "./db";
import { DEFAULT_IDLE_GRACE_SECONDS, PROTOCOL_VERSION } from "./protocol";
import { createServiceCore } from "./service";
import {
  isPidAlive,
  readServiceInfo,
  removeServiceInfo,
  servicePaths,
  type ServicePaths,
} from "./service-paths";
import {
  connectSocketClient,
  ensureService,
  startSocketServer,
} from "./service-server";
import {
  instances,
  loadSettings,
  moveOldSettings,
  settingsPath,
} from "./settings";

export type ServiceStatusResult = {
  running: boolean;
  pid?: number;
  serviceId?: string;
  version?: number;
  socket: string;
  detail?: string;
};

export function appendServiceLog(logPath: string, message: string): void {
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(
      logPath,
      `[${new Date().toISOString()}] ${message}\n`,
      "utf8",
    );
  } catch {
    // logging must never crash the service
  }
}

/** Probes whether the background service is alive via socket hello/welcome (falling back to PID check). */
export async function probeServiceStatus(
  paths: ServicePaths = servicePaths(),
  options?: { timeoutMs?: number },
): Promise<ServiceStatusResult> {
  const info = readServiceInfo(paths.infoPath);
  const timeoutMs = options?.timeoutMs ?? 400;
  try {
    const link = await connectSocketClient(paths.socketPath, { timeoutMs });
    const welcome = await new Promise<{
      pid: number;
      serviceId: string;
      version: number;
    }>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for welcome")),
        timeoutMs,
      );
      const off = link.onFrame((frame) => {
        if (frame.type === "welcome") {
          clearTimeout(timer);
          off();
          resolve({
            pid: frame.pid,
            serviceId: frame.serviceId,
            version: frame.v,
          });
        }
      });
      link.send({
        v: PROTOCOL_VERSION,
        type: "hello",
        clientId: `probe-${crypto.randomUUID()}`,
      });
    });
    link.close();
    return {
      running: true,
      pid: welcome.pid,
      serviceId: welcome.serviceId,
      version: welcome.version,
      socket: paths.socketPath,
    };
  } catch {
    if (info && isPidAlive(info.pid)) {
      return {
        running: true,
        pid: info.pid,
        serviceId: info.serviceId,
        version: info.version,
        socket: paths.socketPath,
        detail: "process alive, socket not answering",
      };
    }
    return {
      running: false,
      socket: paths.socketPath,
      detail: info ? "stopped (stale info file)" : "not running",
    };
  }
}

/**
 * Builds the argv to spawn the detached background service safely from any launch mode:
 * - compiled Bun single-file executable (`/$bunfs/`): `[execPath, "--service", ...]`
 * - `bun link` symlink or `bun src/index.tsx`: `[execPath, realpath(entryScript), "--service", ...]`
 */
export function resolveServiceSpawnArgs(options: {
  serviceName: string;
  execPath?: string;
  entryScript?: string;
  resolveRealPath?: (p: string) => string;
}): string[] {
  const execPath = options.execPath ?? process.execPath;
  const entryScript = options.entryScript ?? process.argv[1] ?? "";
  const resolveRealPath =
    options.resolveRealPath ?? ((p: string) => realpathSync(p));
  const flags = ["--service", "--service-name", options.serviceName];

  if (!entryScript || entryScript.startsWith("/$bunfs/")) {
    return [execPath, ...flags];
  }

  let resolved = entryScript;
  try {
    resolved = resolveRealPath(entryScript);
  } catch {
    // keep entryScript if realpath fails (e.g. virtual test path)
  }
  return [execPath, resolved, ...flags];
}

/** Spawns a detached `habi --service` child whose stdout/stderr append to `paths.logPath`. */
export function spawnDetachedService(options: {
  paths: ServicePaths;
  entryScript?: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
}): void {
  const { paths, entryScript, cwd, env } = options;
  mkdirSync(dirname(paths.logPath), { recursive: true });
  const logFd = openSync(paths.logPath, "a");
  const cmd = resolveServiceSpawnArgs({ serviceName: paths.name, entryScript });
  const proc = Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, ...env } as Record<string, string>,
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  proc.unref();
}

/** Stops a running habi service gracefully with SIGTERM, waiting until exit and cleaning stale files. */
export async function stopRunningService(
  paths: ServicePaths = servicePaths(),
  options?: { timeoutMs?: number },
): Promise<{ stopped: boolean; message: string }> {
  const timeoutMs = options?.timeoutMs ?? 4000;
  const status = await probeServiceStatus(paths);
  if (!status.running || !status.pid) {
    removeServiceInfo(paths.infoPath);
    try {
      rmSync(paths.socketPath, { force: true });
    } catch {}
    return {
      stopped: false,
      message: `habi service (${paths.name}) is not running.`,
    };
  }

  try {
    process.kill(status.pid, "SIGTERM");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ESRCH") {
      throw err;
    }
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(status.pid)) {
      removeServiceInfo(paths.infoPath);
      try {
        rmSync(paths.socketPath, { force: true });
      } catch {}
      return {
        stopped: true,
        message: `Stopped habi service (${paths.name}, pid ${status.pid}).`,
      };
    }
    await Bun.sleep(40);
  }
  return {
    stopped: false,
    message: `Timed out waiting for habi service (pid ${status.pid}) to stop.`,
  };
}

/** Executes `habi service status|stop|restart` and returns formatted CLI output + exit code. */
export async function runServiceCli(
  subcommand: string | undefined,
  options?: {
    paths?: ServicePaths;
    spawnService?: () => void | Promise<void>;
    timeoutMs?: number;
  },
): Promise<{ code: number; output: string }> {
  const paths = options?.paths ?? servicePaths();

  if (subcommand === "status") {
    const s = await probeServiceStatus(paths);
    if (s.running) {
      return {
        code: 0,
        output: `habi service (${paths.name}): running (pid ${s.pid}, v${s.version ?? PROTOCOL_VERSION}, socket ${s.socket})`,
      };
    }
    return {
      code: 0,
      output: `habi service (${paths.name}): not running (socket ${s.socket}, log ${paths.logPath})`,
    };
  }

  if (subcommand === "stop") {
    const res = await stopRunningService(paths, {
      timeoutMs: options?.timeoutMs,
    });
    return { code: 0, output: res.message };
  }

  if (subcommand === "restart") {
    await stopRunningService(paths, { timeoutMs: options?.timeoutMs });
    const spawn =
      options?.spawnService ?? (() => spawnDetachedService({ paths }));
    const link = await ensureService({
      paths,
      spawnService: spawn,
      timeoutMs: options?.timeoutMs ?? 5000,
    });
    link.close();
    const s = await probeServiceStatus(paths);
    return {
      code: 0,
      output: s.running
        ? `Restarted habi service (${paths.name}, pid ${s.pid}, socket ${s.socket}).`
        : `Started habi service (${paths.name}), but status probe failed.`,
    };
  }

  return {
    code: 1,
    output: "Usage: habi service <status|stop|restart>",
  };
}

/** Entrypoint for `habi --service`: runs the headless background service until idle exit or SIGTERM. */
export async function runServiceDaemon(options?: {
  name?: string;
  idleGraceSeconds?: number;
}): Promise<void> {
  const paths = servicePaths({ name: options?.name });
  const log = (msg: string) =>
    appendServiceLog(paths.logPath, `[${paths.name}] ${msg}`);

  await moveOldSettings();
  const settings = await loadSettings(settingsPath);
  const db = openDb();
  const initialState = loadState(db, settings, process.cwd());

  const agents: Agent[] = [];
  const tasks = startingHost(() => agents);
  agents.push(
    ...providerRegistry.map((p) => p.create({ tasks })),
    ...instances(settings).map((inst) => createAgentForInstance(inst, tasks)),
  );

  const idleGraceMs =
    (options?.idleGraceSeconds ??
      settings.serviceGraceSeconds ??
      DEFAULT_IDLE_GRACE_SECONDS) * 1000;
  let socketServer: ReturnType<typeof startSocketServer> | null = null;

  const core = createServiceCore({
    agents,
    tasks,
    initialState,
    settingsPath,
    db,
    idleGraceMs,
    onIdleShutdown: () => {
      log("Idle grace expired with no clients or active turns; exiting.");
      void socketServer?.stop().then(() => process.exit(0));
    },
  });

  socketServer = startSocketServer({
    core,
    socketPath: paths.socketPath,
    socketDir: paths.socketDir,
    lockPath: paths.lockPath,
    infoPath: paths.infoPath,
    installSignals: true,
    onLog: log,
  });

  log(
    `Started pid=${process.pid} socket=${paths.socketPath} idleGrace=${idleGraceMs}ms`,
  );
}
