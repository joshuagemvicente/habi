// `habi service stop|restart`: signals only a process proven to be this service, and reports a stop that failed.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runServiceCli, stopRunningService } from "../../src/core/service-cli";
import {
  acquireServiceLock,
  isPidAlive,
  readServiceInfo,
  servicePaths,
  writeServiceInfo,
  type ServicePaths,
} from "../../src/core/service-paths";

const src = (file: string) =>
  JSON.stringify(join(import.meta.dir, "../../src", file));
const dirs: string[] = [];
const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0))
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const setup = (name = "stop") => {
  const home = mkdtempSync("/tmp/habi-s-");
  dirs.push(home);
  return servicePaths({ name, home });
};

/** A controlled child of this test, never a process of the user. */
async function child(paths: ServicePaths, body: string, args: string[] = []) {
  const script = join(paths.lockPath, "..", `${crypto.randomUUID()}.ts`);
  const ready = `${script}.ready`;
  writeFileSync(
    script,
    `import { writeFileSync } from "node:fs";
${body}
writeFileSync(${JSON.stringify(ready)}, "");
setInterval(() => {}, 1000);`,
  );
  const proc = Bun.spawn([process.execPath, script, ...args], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  pids.push(proc.pid);
  for (let i = 0; i < 200 && !existsSync(ready); i++) await Bun.sleep(20);
  expect(existsSync(ready)).toBe(true);
  return proc;
}
const flags = (name: string) => ["--service", "--service-name", name];
const service = (paths: ServicePaths, onTerm: string) => `
import { createServiceCore } from ${src("core/service.ts")};
import { startSocketServer } from ${src("core/service-server.ts")};
import { defaultSettings } from ${src("core/settings.ts")};
import { emptyState } from ${src("app.tsx")};
const paths = ${JSON.stringify(paths)};
const start = () => startSocketServer({ core: createServiceCore({ agents: [], initialState: emptyState(defaultSettings) }), ...paths });
const srv = start();
process.on("SIGTERM", ${onTerm});`;
const names = (paths: ServicePaths, pid: number, socket = paths.socketPath) =>
  writeServiceInfo(paths.infoPath, {
    pid,
    serviceId: "old",
    version: 1,
    socket,
    startedAt: "",
  });
const holdLock = (paths: ServicePaths) => `
import { acquireServiceLock, ensureSocketDir } from ${src("core/service-paths.ts")};
acquireServiceLock(${JSON.stringify(paths.lockPath)});`;

describe("habi service stop", () => {
  test("a stale info file that names an unrelated live process: no signal, files cleaned, and it counts as stopped", async () => {
    const paths = setup();
    const other = await child(paths, "", ["--service"]);
    names(paths, other.pid);
    const res = await runServiceCli("stop", { paths, timeoutMs: 300 });
    expect(isPidAlive(other.pid)).toBe(true);
    expect(res).toEqual({
      code: 0,
      output: "habi service (stop) is not running.",
    });
    expect(existsSync(paths.infoPath)).toBe(false);
  });

  test.each([
    ["runs another service name", "other", undefined],
    ["was started for another socket", "stop", "/tmp/habi-elsewhere.sock"],
  ])(
    "a held lock with a process that %s: no signal, the files stay, exit code 1",
    async (_, name, socket) => {
      const paths = setup();
      const other = await child(paths, holdLock(paths), flags(name));
      names(paths, other.pid, socket);
      const res = await runServiceCli("stop", { paths, timeoutMs: 300 });
      expect(isPidAlive(other.pid)).toBe(true);
      expect(res.code).toBe(1);
      expect(res.output).toContain("could not be verified");
      expect(readServiceInfo(paths.infoPath)?.pid).toBe(other.pid);
    },
  );

  test("a service whose socket does not answer is verified by its command line, then stopped", async () => {
    const paths = setup();
    const hung = await child(paths, holdLock(paths), flags(paths.name));
    names(paths, hung.pid);
    const res = await runServiceCli("stop", { paths });
    expect(res.code).toBe(0);
    expect(res.output).toContain(`Stopped habi service (stop, pid`);
    expect(isPidAlive(hung.pid)).toBe(false);
    expect(existsSync(paths.infoPath)).toBe(false);
  });

  test("a service that ignores the stop: exit code 1, and restart starts no second one", async () => {
    const paths = setup();
    const stuck = await child(paths, service(paths, "() => {}"));
    const stop = await runServiceCli("stop", { paths, timeoutMs: 200 });
    expect(stop.code).toBe(1);
    expect(stop.output).toContain("Timed out");
    let spawns = 0;
    const restart = await runServiceCli("restart", {
      paths,
      timeoutMs: 200,
      spawnService: () => void spawns++,
    });
    expect(restart.code).toBe(1);
    expect(restart.output).toContain("Timed out");
    expect(spawns).toBe(0);
    expect(isPidAlive(stuck.pid)).toBe(true);
    expect(existsSync(paths.socketPath)).toBe(true);
  });

  /** A service of protocol 1 with these threads, as a habi from before an update left it. */
  const before = (paths: ServicePaths, threads: object[]) =>
    child(
      paths,
      `${holdLock(paths)}
ensureSocketDir(${JSON.stringify(paths.socketDir)});
Bun.serve({
  unix: ${JSON.stringify(paths.socketPath)},
  fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("")),
  websocket: {
    message(ws, raw) {
      const frame = JSON.parse(String(raw));
      if (frame.v !== 1) return ws.close(4000, "Protocol version mismatch: client v" + frame.v + ", service v1.");
      if (frame.type === "hello") ws.send(JSON.stringify({ v: 1, type: "welcome", serviceId: "old", pid: process.pid }));
      if (frame.type === "subscribe") ws.send(JSON.stringify({ v: 1, type: "snapshot", seq: 0, state: { threads: ${JSON.stringify(threads)} } }));
    },
  },
});`,
      flags(paths.name),
    );
  const window = (paths: ServicePaths) =>
    Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "../../src/index.tsx"),
        "--service-name",
        paths.name,
      ],
      {
        env: { ...process.env, HABI_HOME: dirs.at(-1) },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );

  test("a service from before an update with a thread at work: the window says so and leaves it; stop still works", async () => {
    const paths = setup();
    const old = await before(paths, [{ status: "running" }]);
    names(paths, old.pid);
    const habi = window(paths);
    expect(await habi.exited).toBe(1);
    const said = await new Response(habi.stderr).text();
    expect(said).toContain("habi did not start");
    expect(said).toContain("habi service restart");
    expect(isPidAlive(old.pid)).toBe(true);
    const res = await runServiceCli("stop", { paths });
    expect(res.code).toBe(0);
    expect(isPidAlive(old.pid)).toBe(false);
  }, 20_000);

  test("an idle service from before an update: the window stops it and starts its own", async () => {
    const paths = setup();
    const old = await before(paths, [{ status: "idle" }]);
    names(paths, old.pid);
    const habi = window(paths);
    pids.push(habi.pid);
    const current = () => readServiceInfo(paths.infoPath);
    for (let i = 0; i < 400 && !(current() && current()!.pid !== old.pid); i++)
      await Bun.sleep(25);
    expect(isPidAlive(old.pid)).toBe(false);
    expect(current()!.version).toBeGreaterThan(1);
    habi.kill();
    expect((await runServiceCli("stop", { paths })).code).toBe(0);
  }, 30_000);

  test("already stopped is a success, twice", async () => {
    const paths = setup();
    for (let i = 0; i < 2; i++)
      expect((await runServiceCli("stop", { paths })).code).toBe(0);
  });

  test("a replacement that starts as the old one stops keeps its socket and info file", async () => {
    const paths = setup();
    const old = await child(
      paths,
      service(paths, "() => void srv.stop().then(() => process.exit(0))"),
    );
    const waiting = child(
      paths,
      `${service(paths, "() => {}").replace(
        "const srv = start();",
        `for (;;) { try { start(); break; } catch { await Bun.sleep(1); } }`,
      )}`,
    );
    await Bun.sleep(300); // it polls for the lock now
    const res = await stopRunningService(paths);
    expect(res.ok).toBe(true);
    expect(isPidAlive(old.pid)).toBe(false);
    const replacement = await waiting;
    await Bun.sleep(50);
    expect(readServiceInfo(paths.infoPath)?.pid).toBe(replacement.pid);
    expect(existsSync(paths.socketPath)).toBe(true);
    // The running replacement still holds the lock.
    expect(acquireServiceLock(paths.lockPath)).toBeNull();
  });
});
