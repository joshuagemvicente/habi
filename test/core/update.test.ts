import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServiceCore } from "../../src/core/service";
import { servicePaths } from "../../src/core/service-paths";
import { startSocketServer } from "../../src/core/service-server";
import {
  availableUpdate,
  busyThreads,
  installOf,
  isNewer,
  latestCommit,
  latestRelease,
  runUpdate,
  versionName,
  type Install,
} from "../../src/core/update";
import { sampleState } from "../fixtures/sample";

const tempDir = () => mkdtempSync(join(tmpdir(), "habi-update-"));
const installer: Install = { kind: "installer", dir: "/app", binDir: "/bin" };
const A = "a".repeat(40);
const B = "b".repeat(40);
const onMain: Install = { ...installer, commit: A };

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

test("latestCommit takes only a commit id", async () => {
  const say = (body: string, status = 200) =>
    latestCommit(async () => new Response(body, { status }));
  expect(
    await say(`003f${B} refs/heads/main-old\n003d${A} refs/heads/main\n0000`),
  ).toBe(A);
  expect(say("$(rm) refs/heads/main\n")).rejects.toThrow("no commit id");
  expect(say("rate limit", 403)).rejects.toThrow("403");
});

test("versionName tells main and a git checkout from a release", () => {
  expect(versionName("0.1.0", installer)).toBe("0.1.0");
  expect(versionName("0.1.0", onMain)).toBe("0.1.0 main@aaaaaaa");
  expect(versionName("0.1.0", { kind: "checkout", dir: "/" })).toBe(
    "0.1.0 dev",
  );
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
  writeFileSync(join(dir, ".commit"), `${A}\n`);
  expect(installOf(dir, "/bin")).toMatchObject({ commit: A });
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
      stop: async () => log.push("stop"),
      confirm: () => (log.push("asked"), yes),
      say: () => {},
      ...over,
    });
    return { code, log };
  };

  test("installs a newer release and stops the idle service without asking", async () => {
    expect(await run()).toEqual({ code: 0, log: ["install v0.2.0", "stop"] });
  });
  test("an install of main follows main's commits, not the version", async () => {
    const at = (id: string) => run({ install: onMain, latest: async () => id });
    expect(await at(A)).toEqual({ code: 0, log: [] });
    expect(await at(B)).toEqual({ code: 0, log: [`install ${B}`, "stop"] });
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
  expect(await check(2 * hour, "v0.2.0")).toBe("0.2.0");
  expect(await check(2 * hour + 1, "v0.3.0")).toBe("0.2.0"); // from the file
  expect(asked).toBe(2);
  // Another install asks again: the saved answer was not about it.
  expect(await check(2 * hour + 2, B, onMain)).toBe("main@bbbbbbb");
  expect(await check(2 * hour + 3, B, { ...installer, commit: B })).toBeNull();
  expect(asked).toBe(4);
});
