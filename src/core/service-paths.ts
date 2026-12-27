// Phase 3 Part A (Steps 5, 6, 8): Unix socket paths, 0700 directory security check,
// SQLite BEGIN EXCLUSIVE singleton lock, and service info / log file helpers.
import { Database } from "bun:sqlite";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { habiHome } from "./settings";

export type ServicePaths = {
  readonly name: string;
  readonly socketDir: string;
  readonly socketPath: string;
  readonly lockPath: string;
  readonly infoPath: string;
  readonly logPath: string;
};

export type ServiceInfo = {
  pid: number;
  serviceId: string;
  version: number;
  socket: string;
  startedAt: string;
};

export type ServiceLock = {
  release: () => void;
};

/** Resolves and validates the service name (like tmux -L; default "default"). */
export function resolveServiceName(explicit?: string): string {
  const name = (explicit ?? process.env.HABI_SERVICE ?? "default").trim();
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(name)) {
    throw new Error(
      `Invalid habi service name "${name}" (use letters, digits, _ or -).`,
    );
  }
  return name;
}

/** Computes socket, lock, info, and log paths for a named habi service. */
export function servicePaths(options?: {
  name?: string;
  home?: string;
  socketDir?: string;
}): ServicePaths {
  const name = resolveServiceName(options?.name);
  const home = options?.home ?? habiHome;
  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const defaultSocketDir = process.env.XDG_RUNTIME_DIR
    ? join(process.env.XDG_RUNTIME_DIR, "habi")
    : join("/tmp", `habi-${uid}`);
  // A home other than the default gets its own service: else its uninstall or restart stops the user's one.
  // By value, not by whether HABI_HOME is set: one home must never have two sockets, as its lock is shared.
  const ownHome = resolve(home) !== join(homedir(), ".habi");
  const socketDir =
    options?.socketDir ?? (ownHome ? join(home, "run") : defaultSocketDir);
  return {
    name,
    socketDir,
    socketPath: join(socketDir, `${name}.sock`),
    lockPath: join(home, `service-${name}.lock.sqlite`),
    infoPath: join(home, `service-${name}.json`),
    logPath: join(home, "service.log"),
  };
}

/**
 * Ensures the Unix socket directory exists with mode 0700 and is owned by the current user (the tmux rule).
 * Throws a clear error if the folder is owned by another user or accessible to group/others.
 */
export function ensureSocketDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(dir, 0o700);
    } catch {
      // best effort if umask differed
    }
  }
  const st = statSync(dir);
  if (!st.isDirectory()) {
    throw new Error(`Socket path parent "${dir}" is not a directory.`);
  }
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
    throw new Error(
      `Refusing socket directory "${dir}": owned by uid ${st.uid}, expected ${process.getuid()}.`,
    );
  }
  if ((st.mode & 0o077) !== 0) {
    throw new Error(
      `Refusing socket directory "${dir}": permissions 0${(st.mode & 0o777).toString(8)} allow group/other access (must be 0700).`,
    );
  }
}

/**
 * Acquires an OS-backed singleton lock using SQLite `BEGIN EXCLUSIVE`.
 * Returns null if another live process currently holds the lock. If the lock holder dies (even SIGKILL),
 * the OS releases the file lock automatically so the next service acquires it cleanly.
 */
// Held lock databases stay reachable until released: Bun closes a collected Database, which drops its lock,
// so a caller that keeps the returned lock in an unused variable would lose it after a garbage collection.
const heldLocks = new Set<Database>();

export function acquireServiceLock(lockPath: string): ServiceLock | null {
  mkdirSync(dirname(lockPath), { recursive: true });
  const db = new Database(lockPath, { create: true });
  try {
    db.run("PRAGMA busy_timeout = 0;");
    db.run("BEGIN EXCLUSIVE;");
  } catch {
    try {
      db.close();
    } catch {}
    return null;
  }
  let released = false;
  heldLocks.add(db);
  return {
    release() {
      if (released) return;
      released = true;
      heldLocks.delete(db);
      try {
        db.run("ROLLBACK;");
      } catch {}
      try {
        db.close();
      } catch {}
    },
  };
}

/** The exit code of a service that found another one with the lock: that one starts or runs, so it is no failure. */
export const SERVICE_BUSY_EXIT = 75;

/** The lock for a starting service. A window holds it for a moment when it checks for a service, so wait a little. */
export async function lockForStart(
  lockPath: string,
  waitMs = 1000,
): Promise<ServiceLock | null> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const lock = acquireServiceLock(lockPath);
    if (lock || Date.now() >= deadline) return lock;
    await Bun.sleep(25);
  }
}

/** Writes service metadata with mode 0600. */
export function writeServiceInfo(infoPath: string, info: ServiceInfo): void {
  mkdirSync(dirname(infoPath), { recursive: true });
  writeFileSync(infoPath, `${JSON.stringify(info, null, 2)}\n`, {
    mode: 0o600,
  });
  try {
    chmodSync(infoPath, 0o600);
  } catch {}
}

/** Reads service metadata if present and valid. */
export function readServiceInfo(infoPath: string): ServiceInfo | null {
  try {
    const raw = JSON.parse(
      readFileSync(infoPath, "utf8"),
    ) as Partial<ServiceInfo>;
    if (
      typeof raw.pid !== "number" ||
      typeof raw.socket !== "string" ||
      typeof raw.version !== "number"
    )
      return null;
    return {
      pid: raw.pid,
      serviceId: typeof raw.serviceId === "string" ? raw.serviceId : "",
      version: raw.version,
      socket: raw.socket,
      startedAt: typeof raw.startedAt === "string" ? raw.startedAt : "",
    };
  } catch {
    return null;
  }
}

export function removeServiceInfo(infoPath: string): void {
  try {
    rmSync(infoPath, { force: true });
  } catch {}
}

/** Checks whether a PID is currently alive in the OS process table. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}
