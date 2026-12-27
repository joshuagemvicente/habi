// Phase 3 Part A (Steps 6, 7, 8): detached background service daemon (`habi --service`),
// lifecycle CLI (`habi service status|stop|restart`), and `~/.habi/service.log`.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createAgentForInstance, providerRegistry } from "../agents/catalog";
import { startingHost } from "../agents/mcp/habi-server";
import type { Agent } from "../agents/types";
import { sweepImages } from "../workspace/images";
import { attachThreads, compactDb, loadState, openDb } from "./db";
import { DEFAULT_IDLE_GRACE_SECONDS, PROTOCOL_VERSION } from "./protocol";
import { createServiceCore, type ClientLink } from "./service";
import {
  acquireServiceLock,
  isPidAlive,
  lockForStart,
  readServiceInfo,
  removeServiceInfo,
  SERVICE_BUSY_EXIT,
  servicePaths,
  type ServicePaths,
} from "./service-paths";
import {
  connectSocketClient,
  ensureService,
  isHabiService,
  startSocketServer,
  type SpawnedService,
} from "./service-server";
import {
  habiHome,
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
  /** Set when it runs with another protocol version than this habi. */
  mismatch?: string;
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

type Greeting = {
  /** Still open: while it is, the pid it named is this service and no other process. */
  link: ClientLink;
  isOpen: () => boolean;
  welcome?: { pid: number; serviceId: string; version: number };
  /** The service speaks another protocol version: why it closed the link. */
  mismatch?: string;
};

/** Says hello on the service's socket. Null when nothing there answers as a habi service. */
async function greet(
  paths: ServicePaths,
  timeoutMs: number,
): Promise<Greeting | null> {
  const link = await connectSocketClient(paths.socketPath, {
    timeoutMs,
  }).catch(() => null);
  if (!link) return null;
  let open = true;
  const answer = await new Promise<Partial<Greeting> | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    const done = (value: Partial<Greeting> | null) => (
      clearTimeout(timer),
      resolve(value)
    );
    link.onClose?.((reason) => {
      open = false;
      done(reason?.includes("version mismatch") ? { mismatch: reason } : null);
    });
    link.onFrame((frame) => {
      if (frame.type === "welcome")
        done({
          welcome: {
            pid: frame.pid,
            serviceId: frame.serviceId,
            version: frame.v,
          },
        });
    });
    try {
      link.send({
        v: PROTOCOL_VERSION,
        type: "hello",
        clientId: `probe-${crypto.randomUUID()}`,
      });
    } catch {
      done(null);
    }
  });
  if (!answer) {
    link.close();
    return null;
  }
  return { link, isOpen: () => open, ...answer };
}

/** The info file's service, only if that process is proven (by its command line) to be this service. */
function namedService(paths: ServicePaths) {
  const info = readServiceInfo(paths.infoPath);
  return info &&
    info.socket === paths.socketPath &&
    isHabiService(info.pid, paths.name)
    ? info
    : null;
}

/** Probes whether the background service is alive via socket hello/welcome (falling back to a verified PID). */
export async function probeServiceStatus(
  paths: ServicePaths = servicePaths(),
  options?: { timeoutMs?: number },
): Promise<ServiceStatusResult> {
  const greeting = await greet(paths, options?.timeoutMs ?? 400);
  greeting?.link.close();
  const socket = paths.socketPath;
  if (greeting?.welcome) return { running: true, ...greeting.welcome, socket };
  const info = namedService(paths);
  if (info || greeting?.mismatch)
    return {
      running: true,
      pid: info?.pid,
      serviceId: info?.serviceId,
      version: info?.version,
      socket,
      mismatch: greeting?.mismatch,
      detail: greeting?.mismatch ?? "process alive, socket not answering",
    };
  return {
    running: false,
    socket,
    detail: readServiceInfo(paths.infoPath)
      ? "stopped (stale info file)"
      : "not running",
  };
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
}): SpawnedService {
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
  return proc;
}

/**
 * Removes the files a stopped service left. Only under the service lock: a service holds it for as long as it owns
 * the socket and info file, so those of a new service are never removed. False: a live process holds the lock.
 */
function removeStaleFiles(paths: ServicePaths): boolean {
  if (
    !existsSync(paths.infoPath) &&
    !existsSync(paths.socketPath) &&
    !existsSync(paths.lockPath)
  )
    return true;
  const lock = acquireServiceLock(paths.lockPath);
  if (!lock) return false;
  removeServiceInfo(paths.infoPath);
  try {
    rmSync(paths.socketPath, { force: true });
  } catch {}
  lock.release();
  return true;
}

/**
 * Stops the running service with SIGTERM and waits until it exits. The signal goes only to a process proven to be
 * this service: the one that answers on its socket, else one whose command line names it.
 * ok: no such service runs any more (also when none did). stopped: this call stopped one.
 */
export async function stopRunningService(
  paths: ServicePaths = servicePaths(),
  options?: { timeoutMs?: number },
): Promise<{ ok: boolean; stopped: boolean; message: string }> {
  const timeoutMs = options?.timeoutMs ?? 4000;
  const failed = (message: string) => ({ ok: false, stopped: false, message });
  const greeting = await greet(paths, 400);
  const pid = greeting?.welcome
    ? greeting.isOpen()
      ? greeting.welcome.pid
      : undefined
    : namedService(paths)?.pid;
  if (!pid) {
    greeting?.link.close();
    return !greeting && removeStaleFiles(paths)
      ? {
          ok: true,
          stopped: false,
          message: `habi service (${paths.name}) is not running.`,
        }
      : failed(
          `habi service (${paths.name}) was not stopped: its process could not be verified. If a habi window is starting, try again; else end the process that holds ${paths.lockPath}.`,
        );
  }

  try {
    process.kill(pid, "SIGTERM");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ESRCH")
      return failed(
        `Could not stop habi service (${paths.name}, pid ${pid}): ${(err as Error).message}`,
      );
  } finally {
    greeting?.link.close();
  }

  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid)) {
    if (Date.now() >= deadline)
      return failed(
        `Timed out waiting for habi service (${paths.name}, pid ${pid}) to stop.`,
      );
    await Bun.sleep(40);
  }
  removeStaleFiles(paths); // false: a new service already runs, and the files are its own
  return {
    ok: true,
    stopped: true,
    message: `Stopped habi service (${paths.name}, pid ${pid}).`,
  };
}

/** Executes `habi service status|stop|restart` and returns formatted CLI output + exit code. */
export async function runServiceCli(
  subcommand: string | undefined,
  options?: {
    paths?: ServicePaths;
    spawnService?: Parameters<typeof ensureService>[0]["spawnService"];
    timeoutMs?: number;
  },
): Promise<{ code: number; output: string }> {
  const paths = options?.paths ?? servicePaths();

  if (subcommand === "status") {
    const s = await probeServiceStatus(paths);
    if (s.running) {
      return {
        code: 0,
        output: `habi service (${paths.name}): running (pid ${s.pid ?? "unknown"}, v${s.version ?? "?"}, socket ${s.socket})${s.mismatch ? `\n${s.mismatch}` : ""}`,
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
    return { code: res.ok ? 0 : 1, output: res.message };
  }

  if (subcommand === "restart") {
    const res = await stopRunningService(paths, {
      timeoutMs: options?.timeoutMs,
    });
    if (!res.ok) return { code: 1, output: res.message };
    const spawn =
      options?.spawnService ?? (() => spawnDetachedService({ paths }));
    const link = await ensureService({
      paths,
      spawnService: spawn,
      timeoutMs: options?.timeoutMs,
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

  // Before anything is loaded: of several services started at once, one does the work and the others leave.
  const lock = await lockForStart(paths.lockPath);
  if (!lock) process.exit(SERVICE_BUSY_EXIT);

  await moveOldSettings();
  const settings = await loadSettings(settingsPath);
  const db = openDb();
  const imageDir = join(habiHome, "images");
  let initialState = loadState(db, settings, process.cwd(), imageDir);
  try {
    initialState = attachThreads(db, initialState);
  } catch (error) {
    log(
      `Could not save the threads' workspaces; the next start tries again. ${(error as Error).message}`,
    );
  }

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
    createAgent: (instance) => createAgentForInstance(instance, tasks),
    initialState,
    settingsPath,
    handoffDir: join(habiHome, "handoffs"),
    imageDir,
    db,
    idleGraceMs,
    onIdleShutdown: () => {
      log("Idle grace expired with no clients or active turns; exiting.");
      try {
        compactDb(); // now, as it blocks the service and no window waits for it
      } catch (error) {
        log(`Could not make habi.db smaller. ${(error as Error).message}`); // nothing is lost
      }
      void socketServer?.stop().then(() => process.exit(0));
    },
  });

  socketServer = startSocketServer({
    core,
    socketPath: paths.socketPath,
    socketDir: paths.socketDir,
    lock,
    infoPath: paths.infoPath,
    installSignals: true,
    onLog: log,
  });
  // Only now: the lock is held, so no other service is saving an image that the state here does not name.
  try {
    const { threads, queues } = core.engine.getState();
    sweepImages(imageDir, { threads, queues });
  } catch (error) {
    log(`Could not remove unused images. ${(error as Error).message}`);
  }

  log(
    `Started pid=${process.pid} socket=${paths.socketPath} idleGrace=${idleGraceMs}ms`,
  );
}
