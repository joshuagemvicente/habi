import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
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
  latestCanary,
  latestRelease,
  runUpdate,
  type Install,
} from "../../src/core/update";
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

test("latestCanary picks the newest canary, whatever the order, and no other version", async () => {
  const from = (...tags: string[]) =>
    latestCanary(async () =>
      Response.json(tags.map((tag_name) => ({ tag_name }))),
    );
  expect(
    await from(
      "v0.2.1-canary.202612230300",
      "v0.3.1-canary.202701010300",
      "v0.4.0",
      "v0.3.1-canary.202612310300",
      "v9.0.0-canary.$(rm)",
    ),
  ).toBe("v0.3.1-canary.202701010300");
  expect(await from("v0.4.0", "v0.5.0-alpha.1")).toBeNull();
});

test("isNewer orders alphas and releases", () => {
  // A canary is between the version it was built after and the next one.
  expect(isNewer("v0.2.1-canary.202612230300", "0.2.0")).toBe(true);
  expect(isNewer("v0.2.1", "0.2.1-canary.202612230300")).toBe(true);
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
  test("follows the installed channel; --canary switches to a newer one, --stable also to an older one", async () => {
    const canary = "0.2.1-canary.202612230300";
    const latest = async (channel: string) =>
      channel === "canary" ? `v${canary}` : "v0.2.0";
    const installs = async (over: Parameters<typeof run>[0]) =>
      (await run({ latest, ...over })).log[0];
    expect(await installs({ version: "0.2.0" })).toBeUndefined();
    expect(await installs({ version: "0.2.0", channel: "canary" })).toBe(
      `install v${canary}`,
    );
    expect(await installs({ version: canary })).toBeUndefined();
    expect(await installs({ version: canary, channel: "stable" })).toBe(
      "install v0.2.0",
    );
    // None yet, or only one from before the installed version: nothing is replaced by something older.
    for (const over of [
      { latest: async () => null },
      { latest, version: "0.3.0" },
    ])
      expect(await run({ channel: "canary", ...over })).toEqual({
        ...{ code: 1, log: [] },
      });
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

test("availableUpdate does not offer a canary saved before going back to stable", async () => {
  const cachePath = join(tempDir(), "check.json");
  const check = (version: string) =>
    availableUpdate({
      version,
      install: installer,
      cachePath,
      now: 1,
      latest: async () => "v0.2.1-canary.202612230300",
    });
  await Bun.write(
    cachePath,
    JSON.stringify({ checkedAt: 1, tag: "v0.2.1-canary.202612230300" }),
  );
  expect(await check("0.2.0")).toBeNull();
  expect(await check("0.2.1-canary.202612220300")).toBe(
    "v0.2.1-canary.202612230300",
  );
});
