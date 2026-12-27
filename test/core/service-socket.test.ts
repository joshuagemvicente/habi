import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServiceCore, type ClientLink } from "../../src/core/service";
import { createServiceClient } from "../../src/core/service-client";
import {
  runServiceCli,
  spawnDetachedService,
} from "../../src/core/service-cli";
import {
  acquireServiceLock,
  ensureSocketDir,
  servicePaths,
} from "../../src/core/service-paths";
import {
  connectSocketClient,
  ensureService,
  startSocketServer,
  VERSION_MISMATCH_CLOSE_CODE,
  type SocketServer,
} from "../../src/core/service-server";
import { createFakeAgent } from "../fixtures/fake-agent";
import { sampleState } from "../fixtures/sample";

const dirs: string[] = [];
const servers: SocketServer[] = [];
const childPids: number[] = [];

const tempDir = () => {
  const dir = mkdtempSync("/tmp/habi-t-");
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const pid of childPids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  await Promise.all(servers.splice(0).map((s) => s.stop()));
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

describe("servicePaths", () => {
  // In a process of its own: settings.ts reads HABI_HOME once, when it loads.
  const socketPath = (HABI_HOME?: string) =>
    Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `import { servicePaths } from "./src/core/service-paths"; console.log(servicePaths().socketPath);`,
      ],
      {
        cwd: join(import.meta.dir, "../.."),
        env: { ...process.env, HOME: "/tmp/habi-user", HABI_HOME },
      },
    )
      .stdout.toString()
      .trim();

  test("HABI_HOME set to the default folder keeps the default service; another folder gets its own", () => {
    const standard = socketPath();
    expect(standard).toEndWith(".sock");
    expect(socketPath("/tmp/habi-user/.habi")).toBe(standard);
    expect(socketPath("/tmp/habi-user/.habi/")).toBe(standard);
    expect(socketPath("/tmp/habi-other")).toStartWith("/tmp/habi-other/run/");
  });
});

describe("Phase 3 Part A, Step 5: Unix socket server, 0700 check, and version check", () => {
  test("refuses a socket directory whose permissions allow group/other access", () => {
    const dir = tempDir();
    const badDir = join(dir, "bad-sock-dir");
    mkdirSync(badDir, { mode: 0o755 });
    chmodSync(badDir, 0o755);
    expect(() => ensureSocketDir(badDir)).toThrow(/0700/);
  });

  // 3 MB is over the slow-client ceiling, 20 MB over Bun's own send limit.
  test.each([3, 20])(
    "a history of %d MB does not get the client dropped, and its commands work",
    async (mb) => {
      const paths = servicePaths({ name: "big", home: tempDir() });
      const initialState = sampleState();
      initialState.threads[0]!.messages = [
        {
          role: "agent",
          text: "x".repeat(mb * 1024 * 1024),
          streaming: false,
          at: 0,
        },
      ];
      const core = createServiceCore({ agents: [], initialState });
      servers.push(startSocketServer({ core, ...paths }));
      const link = await connectSocketClient(paths.socketPath);
      let closed: string | undefined;
      link.onClose?.((reason) => (closed = reason ?? "closed"));
      const client = createServiceClient({ link, agents: [], initialState });
      const deadline = Date.now() + 4000;
      const until = async (ok: () => boolean) => {
        while (!ok() && !closed && Date.now() < deadline) await Bun.sleep(5);
        expect(closed).toBeUndefined();
        expect(ok()).toBe(true);
      };
      await until(client.isSynced);
      // What Ctrl+B sends.
      client.changeSettings({ ...initialState.settings, sidebarOpen: false });
      await until(() => !client.getState().settings.sidebarOpen);
      client.detach();
      link.close();
    },
  );

  test("two WebSocket clients over Unix socket sync live events, and wrong protocol version gets closed with clear message", async () => {
    const home = tempDir();
    const paths = servicePaths({ name: "test", home });
    const initialState = sampleState();
    const core = createServiceCore({
      agents: [createFakeAgent({ id: "fake", label: "Fake", tickMs: 5 })],
      initialState,
    });
    const server = startSocketServer({
      core,
      socketPath: paths.socketPath,
      socketDir: paths.socketDir,
      lockPath: paths.lockPath,
      infoPath: paths.infoPath,
    });
    servers.push(server);

    const linkA = await connectSocketClient(paths.socketPath);
    const linkB = await connectSocketClient(paths.socketPath);
    const clientA = createServiceClient({
      link: linkA,
      initialState,
      clientId: "ws-A",
    });
    const clientB = createServiceClient({
      link: linkB,
      initialState,
      clientId: "ws-B",
    });
    await Bun.sleep(40);

    const ack = await clientA.sendCommand({
      type: "group-create",
      id: "g-ws",
      name: "OverSocket",
    });
    expect(ack.ok).toBe(true);
    await Bun.sleep(40);
    expect(
      clientB
        .getState()
        .groups.some((g) => g.id === "g-ws" && g.name === "OverSocket"),
    ).toBe(true);

    // Another protocol version receives close code 4000 and what to do about the older side
    for (const [v, hint] of [
      [99, "habi service restart"],
      [1, "Close and reopen this habi window."],
    ] as const) {
      const closed = await new Promise<{ code: number; reason: string }>(
        (resolve, reject) => {
          const ws = new WebSocket(`ws+unix://${paths.socketPath}`);
          ws.onopen = () =>
            ws.send(JSON.stringify({ v, type: "hello", clientId: "other" }));
          ws.onclose = (ev) => resolve({ code: ev.code, reason: ev.reason });
          ws.onerror = () => reject(new Error("unexpected ws error"));
        },
      );
      expect(closed.code).toBe(VERSION_MISMATCH_CLOSE_CODE);
      expect(closed.reason).toContain("Protocol version mismatch");
      expect(closed.reason).toContain(hint);
    }

    clientA.detach();
    clientB.detach();
    linkA.close();
    linkB.close();
  });
});

describe("reconnect after the service goes away", () => {
  // A fake link: records what is sent, and lets the test close it as a dying service would.
  const fakeLink = () => {
    const sent: unknown[] = [];
    let closeListener: ((reason?: string) => void) | undefined;
    let closed = false;
    const link: ClientLink = {
      send: (frame) => void sent.push(frame),
      onFrame: () => () => {},
      onClose: (listener) => (
        (closeListener = listener),
        () => (closeListener = undefined)
      ),
      close: () => void (closed = true),
    };
    return {
      link,
      sent,
      drop: (reason = "closed") => closeListener?.(reason),
      isClosed: () => closed,
    };
  };

  test("a client whose service stops reconnects to the next one, takes its snapshot, and its commands work again", async () => {
    const paths = servicePaths({ name: "test", home: tempDir() });
    const initialState = sampleState();
    const start = (state = initialState) =>
      startSocketServer({
        core: createServiceCore({
          agents: [createFakeAgent({ id: "fake", label: "Fake", tickMs: 5 })],
          initialState: state,
        }),
        socketPath: paths.socketPath,
        socketDir: paths.socketDir,
        lockPath: paths.lockPath,
        infoPath: paths.infoPath,
      });
    const first = start();
    const notes: string[] = [];
    const client = createServiceClient({
      link: await connectSocketClient(paths.socketPath),
      initialState,
      onNotify: (m) => notes.push(m),
      reconnect: () =>
        connectSocketClient(paths.socketPath, { timeoutMs: 200 }),
    });
    await Bun.sleep(40);
    // A command the dying service never acks must fail, not hang the caller.
    const lost = client.sendCommand({
      type: "group-create",
      id: "g-lost",
      name: "Lost",
    });
    await first.stop();
    expect((await lost).ok).toBe(false);
    expect(notes.some((m) => m.includes("reconnecting"))).toBe(true);

    servers.push(
      start({
        ...initialState,
        groups: [
          ...initialState.groups,
          { id: "g-new", name: "FromNewService" },
        ] as typeof initialState.groups,
      }),
    );
    for (let i = 0; i < 100 && !client.isSynced(); i++) await Bun.sleep(25);
    expect(client.isSynced()).toBe(true);
    expect(client.getState().groups.some((g) => g.id === "g-new")).toBe(true);
    expect(
      (
        await client.sendCommand({
          type: "group-create",
          id: "g-after",
          name: "After",
        })
      ).ok,
    ).toBe(true);
    await client.quit();
  });

  test("a command sent while reconnecting fails at once; after the new link is attached, commands go out again", async () => {
    const first = fakeLink();
    const next = fakeLink();
    let resolveReconnect!: (link: ClientLink) => void;
    const client = createServiceClient({
      link: first.link,
      initialState: sampleState(),
      reconnect: () =>
        new Promise<ClientLink>((resolve) => (resolveReconnect = resolve)),
    });
    first.drop();
    const during = await Promise.race([
      client.sendCommand({ type: "group-create", id: "g1", name: "G" }),
      Bun.sleep(100).then(() => "hung"),
    ]);
    expect(during).toMatchObject({ ok: false });
    resolveReconnect(next.link);
    await Bun.sleep(10);
    void client.sendCommand({ type: "group-create", id: "g2", name: "G2" });
    expect(
      next.sent.some((f) => (f as { type: string }).type === "command"),
    ).toBe(true);
    client.detach();
  });

  test("links that all end before the history is there: after 5 the client stops and says why", async () => {
    const first = fakeLink();
    let tries = 0;
    const client = createServiceClient({
      link: first.link,
      initialState: sampleState(),
      reconnect: async () => {
        const next = fakeLink();
        tries++;
        setTimeout(() => next.drop(""), 1); // Bun 1.5 gives no reason for a message over 128 MiB
        return next.link;
      },
    });
    first.drop();
    for (
      let i = 0;
      i < 200 && !client.getConnection().includes("tries failed");
      i++
    )
      await Bun.sleep(20);
    expect(client.getConnection()).toContain("5 tries failed");
    expect(tries).toBe(4); // and the first link
    await Bun.sleep(50);
    expect(tries).toBe(4);
    client.detach();
  });

  test("a service that cannot start: the client stops after 5 tries and says why", async () => {
    const first = fakeLink();
    let tries = 0;
    const client = createServiceClient({
      link: first.link,
      initialState: sampleState(),
      reconnect: async () => {
        tries++;
        throw new Error("no service\nits log");
      },
    });
    first.drop();
    for (
      let i = 0;
      i < 200 && !client.getConnection().includes("tries failed");
      i++
    )
      await Bun.sleep(20);
    expect(client.getConnection()).toContain("5 tries failed (no service)");
    expect(tries).toBe(4);
    client.detach();
  });

  test("detach() during a reconnect: the next link is closed and never used", async () => {
    const first = fakeLink();
    const next = fakeLink();
    let resolveReconnect!: (link: ClientLink) => void;
    const client = createServiceClient({
      link: first.link,
      initialState: sampleState(),
      reconnect: () =>
        new Promise<ClientLink>((resolve) => (resolveReconnect = resolve)),
    });
    first.drop(); // the service went away: the reconnect loop starts and waits
    client.detach(); // the app unmounts meanwhile
    resolveReconnect(next.link);
    await Bun.sleep(10);
    expect(next.isClosed()).toBe(true);
    expect(next.sent).toEqual([]); // no hello or subscribe for a torn-down client
  });
});

describe("Phase 3 Part A, Step 6: singleton SQLite lock, kill -9 recovery, and concurrent start", () => {
  test("second lock fails while held; after SIGKILL of lock owner, the next process acquires it immediately", async () => {
    const dir = tempDir();
    const lockPath = join(dir, "lock.sqlite");
    const readyFile = join(dir, "ready");
    const holderScript = join(dir, "hold-lock.ts");
    writeFileSync(
      holderScript,
      `
import { writeFileSync } from "node:fs";
import { acquireServiceLock } from ${JSON.stringify(join(import.meta.dir, "../../src/core/service-paths.ts"))};
const lock = acquireServiceLock(${JSON.stringify(lockPath)});
if (!lock) process.exit(2);
writeFileSync(${JSON.stringify(readyFile)}, "locked");
setInterval(() => {}, 1000);
`,
    );

    const proc = Bun.spawn([process.execPath, holderScript], {
      stdio: ["ignore", "ignore", "ignore"],
    });
    childPids.push(proc.pid);
    const deadline = Date.now() + 2000;
    while (!existsSync(readyFile) && Date.now() < deadline) await Bun.sleep(20);
    expect(existsSync(readyFile)).toBe(true);

    // Lock is held by child process
    expect(acquireServiceLock(lockPath)).toBeNull();

    // SIGKILL the lock owner; OS frees the SQLite lock so we acquire it right away
    process.kill(proc.pid, "SIGKILL");
    await proc.exited;

    const acquired = acquireServiceLock(lockPath);
    expect(acquired).not.toBeNull();
    acquired!.release();
  });

  test("the last work of a service that leaves: no window can connect, and no new service can start yet", async () => {
    const paths = servicePaths({ name: "leaves", home: tempDir() });
    const core = createServiceCore({
      agents: [],
      initialState: sampleState(),
    });
    const server = startSocketServer({ core, ...paths });
    let seen: unknown;
    await server.stop(() => {
      seen = [
        existsSync(paths.socketPath),
        acquireServiceLock(paths.lockPath),
        existsSync(paths.infoPath), // else a waiting window would take it for an orphan and kill it
      ];
    });
    expect(seen).toEqual([false, null, false]);
    const free = acquireServiceLock(paths.lockPath);
    expect(free).not.toBeNull();
    free!.release();
  });

  test("ensureService kills a live service whose socket file was deleted, then starts a new one", async () => {
    const home = tempDir();
    const paths = servicePaths({ name: "orphan", home });
    const orphanScript = join(home, "orphan.ts");
    writeFileSync(
      orphanScript,
      `
import { createServiceCore } from ${JSON.stringify(join(import.meta.dir, "../../src/core/service.ts"))};
import { startSocketServer } from ${JSON.stringify(join(import.meta.dir, "../../src/core/service-server.ts"))};
import { defaultSettings } from ${JSON.stringify(join(import.meta.dir, "../../src/core/settings.ts"))};
import { emptyState } from ${JSON.stringify(join(import.meta.dir, "../../src/app.tsx"))};
startSocketServer({
  core: createServiceCore({ agents: [], initialState: emptyState(defaultSettings) }),
  socketPath: ${JSON.stringify(paths.socketPath)},
  socketDir: ${JSON.stringify(paths.socketDir)},
  lockPath: ${JSON.stringify(paths.lockPath)},
  infoPath: ${JSON.stringify(paths.infoPath)},
});
`,
    );
    // The arguments spawnDetachedService passes: the reclaim check matches them exactly.
    const proc = Bun.spawn(
      [
        process.execPath,
        orphanScript,
        "--service",
        "--service-name",
        paths.name,
      ],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    childPids.push(proc.pid);
    const deadline = Date.now() + 5000;
    while (!existsSync(paths.infoPath) && Date.now() < deadline)
      await Bun.sleep(20);
    expect(existsSync(paths.infoPath)).toBe(true);

    rmSync(paths.socketPath); // simulate /tmp cleanup: process alive, lock held, socket gone
    let spawns = 0;
    const link = await ensureService({
      paths,
      spawnService: () => {
        spawns++;
        servers.push(
          startSocketServer({
            core: createServiceCore({
              agents: [],
              initialState: sampleState(),
            }),
            socketPath: paths.socketPath,
            socketDir: paths.socketDir,
            lockPath: paths.lockPath,
            infoPath: paths.infoPath,
          }),
        );
      },
    });
    expect(spawns).toBe(1);
    expect(proc.exitCode !== null || proc.signalCode !== null).toBe(true);
    link.close();
  });

  test("ensureService never kills a non-habi process named by a stale info file, even one run with --service", async () => {
    const home = tempDir();
    const paths = servicePaths({ name: "stale", home });
    const script = join(home, "bystander.ts");
    writeFileSync(script, "setInterval(() => {}, 1000);");
    const bystander = Bun.spawn([process.execPath, script, "--service"]); // its own --service flag, not habi's
    childPids.push(bystander.pid);
    writeFileSync(
      paths.infoPath,
      JSON.stringify({
        pid: bystander.pid,
        serviceId: "x",
        version: 1,
        socket: paths.socketPath,
        startedAt: "",
      }),
    );
    const lock = acquireServiceLock(paths.lockPath); // held lock + missing socket, as in the orphan case
    expect(lock).not.toBeNull();
    await expect(
      ensureService({ paths, spawnService: () => {}, timeoutMs: 200 }),
    ).rejects.toThrow();
    lock!.release();
    const outcome = await Promise.race([
      bystander.exited.then(() => "killed"),
      Bun.sleep(300).then(() => "alive"),
    ]);
    expect(outcome).toBe("alive");
  });

  test("two concurrent ensureService calls spawn only one service", async () => {
    const home = tempDir();
    const paths = servicePaths({ name: "race", home });
    let spawns = 0;

    const spawnService = () => {
      spawns++;
      const core = createServiceCore({
        agents: [createFakeAgent({ id: "fake", label: "Fake", tickMs: 5 })],
        initialState: sampleState(),
      });
      const srv = startSocketServer({
        core,
        socketPath: paths.socketPath,
        socketDir: paths.socketDir,
        lockPath: paths.lockPath,
        infoPath: paths.infoPath,
      });
      servers.push(srv);
    };

    const [link1, link2] = await Promise.all([
      ensureService({ paths, spawnService }),
      ensureService({ paths, spawnService }),
    ]);

    expect(spawns).toBe(1);
    link1.close();
    link2.close();
  });
});

describe("a service that loads for a long time, or stops while it starts", () => {
  const src = (file: string) =>
    JSON.stringify(join(import.meta.dir, "../../src", file));
  const spawnScript = (
    paths: ReturnType<typeof servicePaths>,
    code: string,
  ) => {
    const script = join(dirname(paths.infoPath), "slow.ts");
    writeFileSync(script, code);
    return () => {
      const log = openSync(paths.logPath, "a");
      const proc = Bun.spawn([process.execPath, script], {
        stdio: ["ignore", log, log],
      });
      childPids.push(proc.pid);
      return proc;
    };
  };

  test("three windows at once: one service loads, and all three get it", async () => {
    const home = tempDir();
    const paths = servicePaths({ name: "slow", home });
    const loads = join(home, "loads");
    const spawnService = spawnScript(
      paths,
      `
import { appendFileSync } from "node:fs";
import { createServiceCore } from ${src("core/service.ts")};
import { lockForStart, SERVICE_BUSY_EXIT } from ${src("core/service-paths.ts")};
import { startSocketServer } from ${src("core/service-server.ts")};
import { defaultSettings } from ${src("core/settings.ts")};
import { emptyState } from ${src("app.tsx")};
const paths = ${JSON.stringify(paths)};
const lock = await lockForStart(paths.lockPath, 200);
if (!lock) process.exit(SERVICE_BUSY_EXIT);
appendFileSync(${JSON.stringify(loads)}, "x");
Bun.sleepSync(1500); // as bun:sqlite does while it reads the history
startSocketServer({ core: createServiceCore({ agents: [], initialState: emptyState(defaultSettings) }), ...paths, lock });
`,
    );
    const links = await Promise.all(
      [1, 2, 3].map(() => ensureService({ paths, spawnService })),
    );
    expect(readFileSync(loads, "utf8")).toBe("x");
    for (const link of links) link.close();
  }, 20_000);

  test("a service that stops while it starts fails the wait at once, with the end of its log", async () => {
    const paths = servicePaths({ name: "broken", home: tempDir() });
    writeFileSync(paths.logPath, "an older line\n");
    const spawnService = spawnScript(
      paths,
      `console.error("the database is from a newer habi"); process.exit(3);`,
    );
    const error = await ensureService({ paths, spawnService }).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(error).toContain("exit code 3");
    expect(error).toContain("the database is from a newer habi");
    expect(error).toContain(paths.logPath);
    expect(error).not.toContain("an older line");
  });
});

describe("Phase 3 Part A, Step 8: service status, stop, restart CLI & service.log", () => {
  test("status, stop (SIGTERM), and restart manage a real detached service process and write service.log", async () => {
    const home = tempDir();
    const paths = servicePaths({ name: "cli", home });
    const daemonScript = join(home, "mini-daemon.ts");
    writeFileSync(
      daemonScript,
      `
import { createServiceCore } from ${JSON.stringify(join(import.meta.dir, "../../src/core/service.ts"))};
import { appendServiceLog } from ${JSON.stringify(join(import.meta.dir, "../../src/core/service-cli.ts"))};
import { startSocketServer } from ${JSON.stringify(join(import.meta.dir, "../../src/core/service-server.ts"))};
import { defaultSettings } from ${JSON.stringify(join(import.meta.dir, "../../src/core/settings.ts"))};
import { emptyState } from ${JSON.stringify(join(import.meta.dir, "../../src/app.tsx"))};

const paths = ${JSON.stringify(paths)};
const log = (m: string) => appendServiceLog(paths.logPath, m);
const core = createServiceCore({ agents: [], initialState: emptyState(defaultSettings) });
const srv = startSocketServer({
  core,
  socketPath: paths.socketPath,
  socketDir: paths.socketDir,
  lockPath: paths.lockPath,
  infoPath: paths.infoPath,
  installSignals: false,
  onLog: log,
});
log("mini-daemon started pid=" + process.pid);
process.on("SIGTERM", () => {
  log("mini-daemon SIGTERM");
  void srv.stop().then(() => process.exit(0));
});
`,
    );

    const spawnMini = () => {
      const p = Bun.spawn([process.execPath, daemonScript], {
        detached: true,
        stdio: ["ignore", "ignore", "ignore"],
      });
      childPids.push(p.pid);
      p.unref();
    };

    // Initially not running
    const s0 = await runServiceCli("status", { paths });
    expect(s0.code).toBe(0);
    expect(s0.output).toContain("not running");

    // Restart starts a fresh daemon
    const r1 = await runServiceCli("restart", {
      paths,
      spawnService: spawnMini,
    });
    expect(r1.code).toBe(0);
    expect(r1.output).toContain("Restarted habi service");

    // Status reports running with PID and socket
    const s1 = await runServiceCli("status", { paths });
    expect(s1.code).toBe(0);
    expect(s1.output).toContain("running (pid");
    expect(s1.output).toContain(paths.socketPath);

    // Stop sends SIGTERM and cleans up the socket
    const stopRes = await runServiceCli("stop", { paths });
    expect(stopRes.code).toBe(0);
    expect(stopRes.output).toContain("Stopped habi service");
    expect(existsSync(paths.socketPath)).toBe(false);

    // Log file recorded startup and shutdown
    const logText = readFileSync(paths.logPath, "utf8");
    expect(logText).toContain("mini-daemon started");
    expect(logText).toContain("mini-daemon SIGTERM");
  });

  test("Step 33: spawnDetachedService launches cleanly through a symlink from another working directory", async () => {
    const home = tempDir();
    const otherCwd = tempDir();
    const paths = servicePaths({ name: "sym", home });
    const daemonScript = join(home, "symlink-daemon.ts");
    const symlinkPath = join(otherCwd, "habi-link");
    writeFileSync(
      daemonScript,
      `
import { createServiceCore } from ${JSON.stringify(join(import.meta.dir, "../../src/core/service.ts"))};
import { startSocketServer } from ${JSON.stringify(join(import.meta.dir, "../../src/core/service-server.ts"))};
import { defaultSettings } from ${JSON.stringify(join(import.meta.dir, "../../src/core/settings.ts"))};
import { emptyState } from ${JSON.stringify(join(import.meta.dir, "../../src/app.tsx"))};

const paths = ${JSON.stringify(paths)};
const core = createServiceCore({ agents: [], initialState: emptyState(defaultSettings) });
const srv = startSocketServer({
  core,
  socketPath: paths.socketPath,
  socketDir: paths.socketDir,
  lockPath: paths.lockPath,
  infoPath: paths.infoPath,
  installSignals: false,
});
process.on("SIGTERM", () => void srv.stop().then(() => process.exit(0)));
`,
    );
    symlinkSync(daemonScript, symlinkPath);

    const link = await ensureService({
      paths,
      spawnService: () =>
        spawnDetachedService({
          paths,
          entryScript: symlinkPath,
          cwd: otherCwd,
        }),
    });
    link.close();

    const status = await runServiceCli("status", { paths });
    expect(status.code).toBe(0);
    expect(status.output).toContain("running (pid");

    const stopped = await runServiceCli("stop", { paths });
    expect(stopped.code).toBe(0);
    expect(stopped.output).toContain("Stopped habi service");
  });
});
