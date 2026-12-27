import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServiceCore } from "../../src/core/service";
import { PROTOCOL_VERSION } from "../../src/core/protocol";
import { probeServiceStatus } from "../../src/core/service-cli";
import {
  ensureSocketDir,
  servicePaths,
  writeServiceInfo,
  type ServicePaths,
} from "../../src/core/service-paths";
import {
  connectSocketClient,
  startSocketServer,
  VERSION_MISMATCH_CLOSE_CODE,
} from "../../src/core/service-server";
import {
  availableUpdate,
  busyThreads,
  currentService,
  installOf,
  isNewer,
  latestRelease,
  runUpdate,
  type Install,
} from "../../src/core/update";
import type { AppState } from "../../src/state/types";
import { sampleState } from "../fixtures/sample";

const tempDir = () => mkdtempSync(join(tmpdir(), "habi-update-"));
const installer: Install = { kind: "installer", dir: "/app", binDir: "/bin" };

test("latestRelease reads the tag from GitHub's redirect; no release, or an odd tag, is null", async () => {
  const at = (location: string) =>
    latestRelease(
      async () => new Response(null, { status: 302, headers: { location } }),
    );
  const page = "https://github.com/joshuagemvicente/habi/releases";
  expect(await at(`${page}/tag/v0.2.0-alpha.1`)).toBe("v0.2.0-alpha.1");
  expect(await at(page)).toBeNull();
  expect(await at(`${page}/tag/$(rm)`)).toBeNull();
  expect(
    latestRelease(async () => new Response(null, { status: 500 })),
  ).rejects.toThrow("500");
});

test("isNewer orders alphas and releases", () => {
  expect(isNewer("v0.1.0-alpha.10", "0.1.0-alpha.9")).toBe(true);
  expect(isNewer("v0.1.0", "0.1.0-alpha.9")).toBe(true);
  expect(isNewer("v0.1.0", "0.1.0")).toBe(false);
  expect(isNewer("v0.1.0", "0.2.0")).toBe(false);
});

test("installOf tells a git checkout from install.sh", () => {
  const dir = tempDir();
  expect(installOf(dir, "/bin").kind).toBe("installer");
  expect(installOf(dir, "").kind).toBe("unknown");
  mkdirSync(join(dir, ".git"));
  expect(installOf(dir, "/bin").kind).toBe("checkout");
});

describe("runUpdate", () => {
  const run = async (
    over: Partial<Parameters<typeof runUpdate>[0]> = {},
    yes = false,
  ) => {
    const log: string[] = [];
    const code = await runUpdate({
      version: "0.1.0",
      install: installer,
      latest: async () => "v0.2.0",
      runInstaller: async (tag) => (log.push(`install ${tag}`), true),
      busy: async () => 0,
      stop: async () => (
        log.push("stop"),
        { ok: true, stopped: true, message: "" }
      ),
      confirm: () => (log.push("asked"), yes),
      say: () => {},
      ...over,
    });
    return { code, log };
  };

  test("installs a newer release and stops the idle service without asking", async () => {
    expect(await run()).toEqual({ code: 0, log: ["install v0.2.0", "stop"] });
  });
  test("asks before it installs over working agents; a no changes nothing", async () => {
    const busy = async () => 2;
    expect(await run({ busy })).toEqual({ code: 1, log: ["asked"] });
    expect(await run({ busy }, true)).toEqual({
      code: 0,
      log: ["asked", "install v0.2.0", "stop"],
    });
  });
  test("asks when the service does not say whether agents work", async () => {
    const busy = () => Promise.reject(new Error("no answer"));
    expect(await run({ busy })).toEqual({ code: 1, log: ["asked"] });
  });
  test("changes nothing when up to date, unreleased, or in a git checkout", async () => {
    for (const over of [
      { latest: async () => "v0.1.0" },
      { latest: async () => null },
      { install: { kind: "checkout", dir: "/repo" } as const },
    ])
      expect(await run(over)).toEqual({ code: 0, log: [] });
  });
  test("an old service that does not stop is an error the user sees", async () => {
    const said: string[] = [];
    const { code } = await run({
      stop: async () => ({ ok: false, stopped: false, message: "Timed out." }),
      say: (line) => said.push(line),
    });
    expect(code).toBe(1);
    expect(said.at(-1)).toContain("Timed out.");
    expect(said.at(-1)).toContain("habi service restart");
  });
  test("a failed check or install fails, and leaves the service alone", async () => {
    const offline = () => Promise.reject(new Error("offline"));
    expect(await run({ latest: offline })).toEqual({ code: 1, log: [] });
    expect(await run({ runInstaller: async () => false })).toEqual({
      code: 1,
      log: [],
    });
  });
});

test("busyThreads counts working and waiting threads of a live service; 0 without one", async () => {
  const paths = servicePaths({
    name: "busy",
    home: mkdtempSync("/tmp/habi-u-"),
  });
  expect(await busyThreads(paths)).toBe(0);
  const state = sampleState();
  const srv = startSocketServer({
    core: createServiceCore({ agents: [], initialState: state }),
    socketPath: paths.socketPath,
    socketDir: paths.socketDir,
    lockPath: paths.lockPath,
    infoPath: paths.infoPath,
    installSignals: false,
  });
  expect(await busyThreads(paths)).toBe(2); // one running, one waiting
  await srv.stop();
});

/** A service of this habi's protocol, of the habi version `app`. */
const real = (paths: ServicePaths, app: string, state = idle()) =>
  startSocketServer({
    core: createServiceCore({
      agents: [],
      initialState: state,
      appVersion: app,
    }),
    socketPath: paths.socketPath,
    socketDir: paths.socketDir,
    installSignals: false,
  });
const idle = (): AppState => {
  const state = sampleState();
  return {
    ...state,
    threads: state.threads.map((t) => ({
      ...t,
      status: "idle" as const,
      approval: null,
    })),
  };
};
/** A service that speaks protocol `v` only, as a habi from before or after this one. */
function other(paths: ServicePaths, v: number, threads: object[] = []) {
  ensureSocketDir(paths.socketDir);
  const server = Bun.serve({
    unix: paths.socketPath,
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("")),
    websocket: {
      message(ws, raw) {
        const frame = JSON.parse(String(raw));
        const answer = (more: object) =>
          ws.send(JSON.stringify({ v, ...more }));
        if (frame.v !== v)
          return ws.close(
            VERSION_MISMATCH_CLOSE_CODE,
            `Protocol version mismatch: client v${frame.v}, service v${v}.`,
          );
        if (frame.type === "hello")
          answer({ type: "welcome", serviceId: "other", pid: 1 });
        if (frame.type === "subscribe")
          answer({ type: "snapshot", seq: 0, state: { threads } });
      },
    },
  });
  writeServiceInfo(paths.infoPath, {
    pid: process.pid,
    serviceId: "other",
    version: v,
    socket: paths.socketPath,
    startedAt: "",
  });
  return { stop: () => server.stop(true) };
}

test("busyThreads also counts in a service of another protocol version", async () => {
  const paths = servicePaths({ name: "old", home: tempDir() });
  const old = other(paths, PROTOCOL_VERSION - 1, [
    { status: "idle" },
    { status: "running" },
    { status: "idle", task: { status: "queued" } },
  ]);
  expect(await busyThreads(paths)).toBe(2);
  await old.stop();
});

describe("a window starts with a service from before an update", () => {
  /** Starts a window of habi 0.6.2 against the service `before` makes; a stopped service is followed by a new one. */
  async function start(
    before: (paths: ServicePaths) => { stop: () => unknown },
    confirm = false,
  ) {
    const paths = servicePaths({ name: "upd", home: tempDir() });
    let running = before(paths);
    const log: string[] = [];
    let stops = 0;
    const link = await currentService({
      version: "0.6.2",
      paths,
      connect: () => connectSocketClient(paths.socketPath),
      confirm: (question) => (log.push(question), confirm),
      say: (line) => log.push(line),
      stop: async () => {
        stops++;
        await running.stop();
        running = real(paths, "0.6.2");
        return { ok: true, stopped: true, message: "" };
      },
    });
    const now = await probeServiceStatus(paths);
    if (typeof link !== "string") link.close();
    await running.stop();
    return { link, log, stops, app: now.app };
  }
  const older = PROTOCOL_VERSION - 1;

  test("the same version: it is used as it is", async () => {
    const { link, log, stops } = await start((p) => real(p, "0.6.2"));
    expect([typeof link, log, stops]).toEqual(["object", [], 0]);
  });

  test("an older habi with this protocol: replaced when idle, kept while a thread works", async () => {
    const idleOne = await start((p) => real(p, "0.6.1"));
    expect(idleOne).toMatchObject({ stops: 1, app: "0.6.2" });
    expect(idleOne.log).toEqual([
      "habi was updated: starting its new background service…",
    ]);
    const busy = await start((p) => real(p, "0.6.1", sampleState()));
    expect(busy).toMatchObject({ stops: 0, app: "0.6.1", log: [] });
    expect(typeof busy.link).toBe("object");
  });

  test("an older protocol, idle: replaced without a question", async () => {
    const { link, log, stops, app } = await start((p) => other(p, older));
    expect([typeof link, stops, app]).toEqual(["object", 1, "0.6.2"]);
    expect(log).toHaveLength(1);
  });

  test("an older protocol with threads at work: the user decides, and no is no", async () => {
    const working = [{ status: "running" }, { status: "waiting" }];
    const no = await start((p) => other(p, older, working));
    expect(no.stops).toBe(0);
    expect(no.log[0]).toStartWith("2 threads are working or waiting for you");
    expect(no.link).toContain("habi did not start");
    expect(no.link).toContain("habi service restart");
    const yes = await start((p) => other(p, older, working), true);
    expect([typeof yes.link, yes.stops, yes.app]).toEqual([
      "object",
      1,
      "0.6.2",
    ]);
  });

  test("a newer service is never stopped by an older habi, also when it is idle", async () => {
    const newerProtocol = await start((p) => other(p, PROTOCOL_VERSION + 1));
    expect(newerProtocol.stops).toBe(0);
    expect(newerProtocol.link).toContain("This habi is older");
    const newerApp = await start((p) => real(p, "0.7.0"));
    expect(newerApp).toMatchObject({ stops: 0, app: "0.7.0", log: [] });
  });
});

test("availableUpdate asks once an hour, also when offline, and only for install.sh installs", async () => {
  const cachePath = join(tempDir(), "check.json");
  let asked = 0;
  const check = (
    now: number,
    tag: string | null | Error,
    install: Install = installer,
  ) =>
    availableUpdate({
      version: "0.1.0",
      install,
      cachePath,
      now,
      latest: async () => {
        asked++;
        if (tag instanceof Error) throw tag;
        return tag;
      },
    });
  const hour = 60 * 60 * 1000;
  expect(await check(hour, null, { kind: "checkout", dir: "/" })).toBeNull();
  expect(asked).toBe(0);
  expect(await check(hour, new Error("offline"))).toBeNull();
  expect(await check(hour + 1, "v0.2.0")).toBeNull();
  expect(asked).toBe(1);
  expect(await check(2 * hour, "v0.2.0")).toBe("v0.2.0");
  expect(await check(2 * hour + 1, "v0.3.0")).toBe("v0.2.0"); // from the file
  expect(asked).toBe(2);
});
