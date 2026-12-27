// Phase 3 Part A (Steps 5, 6, 7): Unix socket WebSocket server, client connector,
// protocol version check, slow-consumer protection, singleton lock, and auto-start.
import type { ServerWebSocket } from "bun";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import {
  decodeFrame,
  encodeFrame,
  MAX_CLIENT_FRAME_BYTES,
  PROTOCOL_VERSION,
  type ClientFrame,
  type ServiceFrame,
} from "./protocol";
import type { ClientLink, ServiceCore, ServicePeer } from "./service";
import {
  acquireServiceLock,
  ensureSocketDir,
  readServiceInfo,
  removeServiceInfo,
  SERVICE_BUSY_EXIT,
  writeServiceInfo,
  type ServiceLock,
  type ServicePaths,
} from "./service-paths";

const SLOW_CLIENT_MAX_BUFFER = 2 * 1024 * 1024; // 2 MiB send buffer ceiling, on top of the largest frame or snapshot sent
export const VERSION_MISMATCH_CLOSE_CODE = 4000;

type WsData = {
  peer: ServicePeer;
};

export type SocketServerOptions = {
  core: ServiceCore;
  socketPath: string;
  socketDir: string;
  lockPath?: string;
  /** The lock of lockPath, if the caller has it already. */
  lock?: ServiceLock;
  infoPath?: string;
  /** Attach SIGTERM/SIGINT handlers for graceful shutdown (true in daemon mode). */
  installSignals?: boolean;
  onLog?: (line: string) => void;
};

export type SocketServer = {
  readonly socketPath: string;
  /** last: runs when nothing can connect any more and the lock is still held, so no new service has started. */
  stop: (last?: () => void) => Promise<void>;
};

/**
 * Starts the Bun Unix-socket WebSocket server around a ServiceCore.
 * Enforces 0700 socket directory permissions, optional SQLite singleton lock,
 * protocol version check on inbound frames, slow-consumer disconnect, and clean teardown.
 */
export function startSocketServer(options: SocketServerOptions): SocketServer {
  const {
    core,
    socketPath,
    socketDir,
    lockPath,
    infoPath,
    installSignals = false,
    onLog,
  } = options;

  ensureSocketDir(socketDir);

  let lock: ServiceLock | null = options.lock ?? null;
  if (!lock && lockPath) {
    lock = acquireServiceLock(lockPath);
    if (!lock) {
      throw new Error(
        `Another habi service already holds the lock (${lockPath}).`,
      );
    }
  }

  try {
    rmSync(socketPath, { force: true });
  } catch {}

  let stopped = false;

  let server: ReturnType<typeof Bun.serve<WsData>>;
  try {
    server = Bun.serve<WsData>({
      unix: socketPath,
      fetch(req, srv) {
        if (
          srv.upgrade(req, { data: { peer: null as unknown as ServicePeer } })
        )
          return undefined;
        return new Response("habi background service\n", { status: 200 });
      },
      websocket: {
        maxPayloadLength: MAX_CLIENT_FRAME_BYTES, // over it Bun ends the connection; the client checks first
        backpressureLimit: 1024 ** 3, // Bun drops a frame over its 16 MiB default; the ceiling below is habi's own
        open(ws: ServerWebSocket<WsData>) {
          // The snapshot and its messages are the whole history. Still unsent, they must not make a client look slow:
          // it would be dropped, connect again and get the same snapshot, for ever.
          let largest = 0;
          let snapshot = 0; // the bytes of the snapshot being sent, all its frames
          const peer: ServicePeer = {
            send(frame, json) {
              try {
                if (ws.getBufferedAmount() > SLOW_CLIENT_MAX_BUFFER + largest)
                  return false;
                const data = json ?? encodeFrame(frame);
                const bytes = Buffer.byteLength(data);
                snapshot =
                  frame.type === "snapshot"
                    ? bytes
                    : frame.type === "messages"
                      ? snapshot + bytes
                      : 0;
                largest = Math.max(largest, bytes, snapshot);
                const sent = ws.send(data);
                return sent !== 0;
              } catch {
                return false;
              }
            },
            close(code, reason) {
              try {
                ws.close(code, reason);
              } catch {}
            },
          };
          ws.data = { peer };
          core.attachPeer(peer);
        },
        message(ws: ServerWebSocket<WsData>, raw: string | Buffer) {
          const text = typeof raw === "string" ? raw : raw.toString("utf8");
          const decoded = decodeFrame(text);
          if (!decoded.ok) {
            if (decoded.reason === "version-mismatch") {
              const reason = `Protocol version mismatch: client v${decoded.found}, service v${decoded.expected}. ${
                // The side with the lower version is the one still running the old habi.
                decoded.found > decoded.expected
                  ? 'Run "habi service restart".'
                  : "Close and reopen this habi window."
              }`;
              onLog?.(reason);
              ws.close(VERSION_MISMATCH_CLOSE_CODE, reason);
            } else {
              ws.close(1003, "Invalid protocol frame");
            }
            return;
          }
          const frame = decoded.frame;
          if (
            frame.type !== "hello" &&
            frame.type !== "subscribe" &&
            frame.type !== "command"
          ) {
            ws.close(1003, "Unexpected service frame from client");
            return;
          }
          core.handleFrame(ws.data.peer, frame);
        },
        close(ws: ServerWebSocket<WsData>) {
          if (ws.data?.peer) core.detachPeer(ws.data.peer);
        },
      },
    });
  } catch (err) {
    lock?.release();
    throw err;
  }

  if (infoPath) {
    writeServiceInfo(infoPath, {
      pid: process.pid,
      serviceId: core.serviceId,
      version: PROTOCOL_VERSION,
      socket: socketPath,
      startedAt: new Date().toISOString(),
    });
  }

  const onSignal = () => {
    onLog?.("Received shutdown signal; stopping service.");
    void stop();
  };
  if (installSignals) {
    process.on("SIGTERM", onSignal);
    process.on("SIGINT", onSignal);
  }

  const stop = async (last?: () => void) => {
    if (stopped) return;
    stopped = true;
    if (installSignals) {
      process.off("SIGTERM", onSignal);
      process.off("SIGINT", onSignal);
    }
    await core.stop();
    try {
      server.stop(true);
    } catch {}
    try {
      rmSync(socketPath, { force: true });
    } catch {}
    if (infoPath) removeServiceInfo(infoPath);
    try {
      last?.();
    } finally {
      lock?.release();
    }
  };

  return { socketPath, stop };
}

/**
 * Connects a WebSocket client to a Unix-socket habi service and returns a ClientLink.
 * Resolves once the socket opens; rejects if the connection fails or times out.
 */
export function connectSocketClient(
  socketPath: string,
  options?: { timeoutMs?: number },
): Promise<ClientLink> {
  const timeoutMs = options?.timeoutMs ?? 2000;
  return new Promise<ClientLink>((resolve, reject) => {
    const ws = new WebSocket(`ws+unix://${socketPath}`);
    const frameListeners = new Set<(frame: ServiceFrame) => void>();
    const closeListeners = new Set<(reason?: string) => void>();
    let opened = false;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {}
      reject(
        new Error(`Timed out connecting to habi service at ${socketPath}.`),
      );
    }, timeoutMs);

    ws.onopen = () => {
      if (settled) return;
      settled = true;
      opened = true;
      clearTimeout(timer);
      resolve({
        send(frame: ClientFrame) {
          if (ws.readyState !== WebSocket.OPEN)
            throw new Error("The habi service is not connected.");
          ws.send(encodeFrame(frame));
        },
        onFrame(listener) {
          frameListeners.add(listener);
          return () => void frameListeners.delete(listener);
        },
        onClose(listener) {
          closeListeners.add(listener);
          return () => void closeListeners.delete(listener);
        },
        close() {
          try {
            ws.close();
          } catch {}
        },
      });
    };

    ws.onmessage = (event) => {
      const text =
        typeof event.data === "string" ? event.data : String(event.data);
      const decoded = decodeFrame(text);
      if (!decoded.ok) return;
      const frame = decoded.frame;
      if (
        frame.type === "hello" ||
        frame.type === "subscribe" ||
        frame.type === "command"
      )
        return;
      for (const listener of [...frameListeners]) listener(frame);
    };

    ws.onclose = (event) => {
      const reason =
        event.reason ||
        (event.code === VERSION_MISMATCH_CLOSE_CODE
          ? "Protocol version mismatch"
          : "closed");
      if (!opened && !settled) {
        settled = true;
        clearTimeout(timer);
        reject(
          new Error(
            `Could not connect to habi service at ${socketPath}: ${reason}`,
          ),
        );
        return;
      }
      for (const listener of [...closeListeners]) listener(reason);
    };

    ws.onerror = () => {
      if (!opened && !settled) {
        settled = true;
        clearTimeout(timer);
        reject(
          new Error(`Could not connect to habi service at ${socketPath}.`),
        );
      }
    };
  });
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * True only if `pid` is a running habi daemon for this service name: its command line holds the exact
 * `--service --service-name <name>` that spawnDetachedService passes, so a stale info file plus a reused pid
 * never kills an unrelated process, even one run with its own `--service` flag.
 */
export const isHabiService = (pid: number, name: string) => {
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return false;
  const ps = Bun.spawnSync(["ps", "-ww", "-o", "command=", "-p", String(pid)]);
  if (ps.exitCode !== 0) return false;
  const args = ps.stdout.toString().trim().split(/\s+/);
  return args.some(
    (arg, i) =>
      arg === "--service" &&
      args[i + 1] === "--service-name" &&
      args[i + 2] === name,
  );
};

const signal = (pid: number, sig: NodeJS.Signals) => {
  try {
    process.kill(pid, sig);
  } catch {} // already exited
};

const waitForExit = async (pid: number, ms: number) => {
  const deadline = Date.now() + ms;
  while (isAlive(pid) && Date.now() < deadline) await Bun.sleep(25);
};

/**
 * Kills a live service whose socket file is gone (e.g. /tmp was cleaned): it still holds the lock,
 * so nothing could reach it and no new service could start. The info file is written only after the
 * socket is bound, so a live habi daemon named there with no socket can't be one still starting.
 * Returns true if an orphan was stopped.
 */
async function reclaimOrphanedService(paths: ServicePaths): Promise<boolean> {
  const info = readServiceInfo(paths.infoPath);
  if (
    !info ||
    info.socket !== paths.socketPath ||
    existsSync(paths.socketPath) ||
    !isHabiService(info.pid, paths.name)
  ) {
    return false;
  }
  signal(info.pid, "SIGTERM");
  await waitForExit(info.pid, 2000);
  if (isHabiService(info.pid, paths.name)) {
    signal(info.pid, "SIGKILL");
    await waitForExit(info.pid, 1000); // bounded: a zombie still answers kill(0); fall through to polling
  }
  // Another client may already have started a new service and written a fresh info file.
  if (readServiceInfo(paths.infoPath)?.pid === info.pid)
    removeServiceInfo(paths.infoPath);
  return true;
}

/** A started service process, as Bun.spawn gives it. */
export type SpawnedService = {
  readonly exitCode: number | null;
  readonly signalCode: string | number | null;
};

/** What the log got since `from` (bytes): its last lines, for the error of a service that stopped. */
const logSince = (logPath: string, from: number) => {
  try {
    const text = readFileSync(logPath).subarray(from).toString("utf8").trim();
    return text.split("\n").slice(-15).join("\n");
  } catch {
    return "";
  }
};

/**
 * Step 6: Connects to the running service, or starts one. A service loads the history before it listens, which can
 * take long, so this waits for as long as the service lives (at most timeoutMs) and fails at once when it stops.
 * Several windows may each spawn one: the service that gets the lock loads, the others exit with SERVICE_BUSY_EXIT.
 */
export async function ensureService(options: {
  paths: ServicePaths;
  /** Gives the process, so that its end is seen. Nothing: only the time limit ends the wait. */
  spawnService: () => SpawnedService | void | Promise<SpawnedService | void>;
  timeoutMs?: number;
  pollMs?: number;
}): Promise<ClientLink> {
  const { paths, spawnService, timeoutMs = 120_000, pollMs = 40 } = options;

  // Fast path: service is already listening.
  try {
    return await connectSocketClient(paths.socketPath, { timeoutMs: 400 });
  } catch {}

  ensureSocketDir(paths.socketDir);
  const logFrom = existsSync(paths.logPath) ? statSync(paths.logPath).size : 0;

  let child: SpawnedService | void | null = null; // null: this call has none, so another habi has the lock
  let reclaimed = false;
  let lastError: unknown;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child === null) {
      let startLock = acquireServiceLock(paths.lockPath);
      if (!startLock && !reclaimed) {
        reclaimed = true;
        if (await reclaimOrphanedService(paths))
          startLock = acquireServiceLock(paths.lockPath);
      }
      if (startLock) {
        // Re-check once after taking the lock in case another service finished starting right before.
        try {
          const existing = await connectSocketClient(paths.socketPath, {
            timeoutMs: 250,
          });
          startLock.release();
          return existing;
        } catch {}
        startLock.release();
        child = await spawnService();
      }
    }
    try {
      return await connectSocketClient(paths.socketPath, { timeoutMs: 400 });
    } catch (err) {
      lastError = err;
    }
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      if (child.exitCode !== SERVICE_BUSY_EXIT)
        throw new Error(
          `habi service stopped while it started (${child.signalCode ?? `exit code ${child.exitCode}`}). Its log: ${paths.logPath}\n${logSince(paths.logPath, logFrom)}`.trim(),
        );
      child = null;
    }
    await Bun.sleep(pollMs);
  }
  throw new Error(
    `habi service did not start within ${timeoutMs / 1000} s (${lastError instanceof Error ? lastError.message : String(lastError)}). Its log: ${paths.logPath}`,
  );
}
