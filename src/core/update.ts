// `habi update` and the "new version" notice: finds the latest GitHub release and runs its installer.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { probeServiceStatus, stopRunningService } from "./service-cli";
import { servicePaths, type ServicePaths } from "./service-paths";
import { connectSocketClient } from "./service-server";
import { PROTOCOL_VERSION } from "./protocol";
import { habiHome } from "./settings";
import { taskActive } from "../state/tasks";

const REPO = "joshuagemvicente/habi";
const HOUR = 60 * 60 * 1000;

/** The tag of the latest release ("v0.2.0"); null when there is none yet. Throws when GitHub does not answer. */
export async function latestRelease(
  get: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<string | null> {
  // The page redirects to the latest tag; unlike the API it has no hourly limit.
  const res = await get(`https://github.com/${REPO}/releases/latest`, {
    method: "HEAD",
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  if (res.status !== 302) throw new Error(`GitHub answered ${res.status}`);
  const tag = /\/releases\/tag\/([^/]+)$/.exec(
    res.headers.get("location") ?? "",
  )?.[1];
  return tag && isVersion(tag) ? tag : null;
}

/** The tag of the newest canary (a pre-release built from main); null when there is none. */
export async function latestCanary(
  get: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<string | null> {
  // The API: /releases/latest leaves pre-releases out. Its hourly limit is far over what habi asks.
  const res = await get(
    `https://api.github.com/repos/${REPO}/releases?per_page=100`,
    { signal: AbortSignal.timeout(5000) },
  );
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const tags = ((await res.json()) as { tag_name: string }[])
    .map((release) => release.tag_name)
    .filter((tag) => isVersion(tag) && channelOf(tag) === "canary");
  return tags.sort(Bun.semver.order).at(-1) ?? null;
}

export type Channel = "stable" | "canary";

/** The installed version says which channel it follows, so there is no setting to keep in step. */
const channelOf = (version: string): Channel =>
  version.includes("-canary.") ? "canary" : "stable";

const latestOf = (channel: Channel) =>
  channel === "canary" ? latestCanary() : latestRelease();

// A tag goes into a download address and a shell script's environment, so only a plain version passes.
const isVersion = (tag: string) =>
  /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag);

export const isNewer = (tag: string, version: string) =>
  Bun.semver.order(tag.replace(/^v/, ""), version) > 0;

export type Install =
  | { kind: "checkout"; dir: string } // a git clone, also through `bun add -g .`
  | { kind: "installer"; dir: string; binDir: string } // install.sh; its `habi` command sets HABI_BIN_DIR
  | { kind: "unknown"; dir: string };

export function installOf(
  dir = resolve(import.meta.dir, "../.."),
  binDir = process.env.HABI_BIN_DIR,
): Install {
  if (existsSync(join(dir, ".git"))) return { kind: "checkout", dir };
  return binDir ? { kind: "installer", dir, binDir } : { kind: "unknown", dir };
}

/** "v0.2.0", also for a version without the v. */
const nameOf = (version: string) => `v${version.replace(/^v/, "")}`;

/** How many threads work or wait for the user; 0 when no service runs. Throws when a running one does not answer. */
export async function busyThreads(paths: ServicePaths): Promise<number> {
  const link = await connectSocketClient(paths.socketPath, {
    timeoutMs: 1000,
  }).catch(() => null);
  if (!link) {
    if ((await probeServiceStatus(paths)).running)
      throw new Error("The habi service does not answer.");
    return 0;
  }
  try {
    return await new Promise<number>((done, fail) => {
      const timer = setTimeout(
        () => fail(new Error("The habi service does not answer.")),
        3000,
      );
      link.onFrame((frame) => {
        if (frame.type !== "snapshot") return;
        clearTimeout(timer);
        done(
          frame.state.threads.filter(
            (t) =>
              t.status === "running" || t.status === "waiting" || taskActive(t),
          ).length,
        );
      });
      link.send({ v: PROTOCOL_VERSION, type: "hello", clientId: "update" });
      link.send({ v: PROTOCOL_VERSION, type: "subscribe" });
    });
  } finally {
    link.close();
  }
}

/** Runs the installer of the release itself, so a new version can change how it installs. */
async function runInstaller(
  tag: string,
  install: Install & { kind: "installer" },
): Promise<boolean> {
  const res = await fetch(
    `https://raw.githubusercontent.com/${REPO}/${tag}/install.sh`,
    { signal: AbortSignal.timeout(30_000) },
  );
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const proc = Bun.spawn(["bash", "-s"], {
    stdin: new Blob([await res.text()]),
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      HABI_REF: tag,
      HABI_INSTALL_DIR: install.dir,
      HABI_BIN_DIR: install.binDir,
    },
  });
  return (await proc.exited) === 0;
}

/** `habi update`. The deps are for tests. */
export async function runUpdate(options: {
  version: string;
  channel?: Channel; // --canary or --stable; none = the installed version's own
  paths?: ServicePaths;
  confirm: (question: string) => boolean;
  say?: (line: string) => void;
  install?: Install;
  latest?: (channel: Channel) => Promise<string | null>;
  runInstaller?: typeof runInstaller;
  busy?: (paths: ServicePaths) => Promise<number>;
  stop?: typeof stopRunningService;
}): Promise<number> {
  const say = options.say ?? console.log;
  const install = options.install ?? installOf();
  const paths = options.paths ?? servicePaths();
  if (install.kind === "checkout") {
    say(
      `habi runs from a git checkout. Update it with:\n  cd ${install.dir} && git pull && bun install\n  habi service restart`,
    );
    return 0;
  }
  if (install.kind === "unknown") {
    say(
      "habi cannot tell how it was installed. Run the installer again:\n  curl -fsSL https://habicli.cc/install.sh | bash",
    );
    return 1;
  }

  const current = nameOf(options.version);
  const channel = options.channel ?? channelOf(options.version);
  let tag: string | null;
  try {
    tag = await (options.latest ?? latestOf)(channel);
  } catch (err) {
    say(`Could not check for updates: ${(err as Error).message}`);
    return 1;
  }
  // Going back to stable installs an older version; going to the canary never does.
  const newer = tag !== null && isNewer(tag, options.version);
  const switching = channel !== channelOf(options.version);
  if (switching && (!tag || (channel === "canary" && !newer))) {
    say(`There is no ${channel} version newer than ${current} yet.`);
    return 1;
  }
  if (!tag || (!switching && !newer)) {
    say(`habi ${current} is the latest ${channel} version.`);
    return 0;
  }

  // Asked before installing: the running service uses the files the installer replaces, and stopping it cancels its turns.
  const busy = await (options.busy ?? busyThreads)(paths).catch(() => null);
  if (
    busy !== 0 &&
    !options.confirm(
      `${busy === null ? "Agents may be working" : `${busy} thread${busy > 1 ? "s are" : " is"} working or waiting for you`}. Updating stops the background service and cancels their turns. Continue?`,
    )
  ) {
    say("habi was not updated. When the agents are done, run:\n  habi update");
    return 1;
  }

  say(`Updating habi ${current} to ${nameOf(tag)}...`);
  try {
    if (!(await (options.runInstaller ?? runInstaller)(tag, install)))
      throw new Error("the installer failed");
  } catch (err) {
    say(`Update failed: ${(err as Error).message}`);
    return 1;
  }
  const stopped = await (options.stop ?? stopRunningService)(paths);
  if (!stopped.ok) {
    say(
      `habi ${nameOf(tag)} is installed, but the old background service still runs: ${stopped.message}\nRun: habi service restart`,
    );
    return 1;
  }
  say("Done. Close and reopen any habi window to use the new version.");
  return 0;
}

/** The newer version to tell the user about, or null. Asks GitHub at most once an hour; never throws. */
export async function availableUpdate(options: {
  version: string;
  install?: Install;
  cachePath?: string;
  now?: number;
  latest?: (channel: Channel) => Promise<string | null>;
}): Promise<string | null> {
  if ((options.install ?? installOf()).kind !== "installer") return null;
  const cache = Bun.file(
    options.cachePath ?? join(habiHome, "update-check.json"),
  );
  const now = options.now ?? Date.now();
  const channel = channelOf(options.version);
  try {
    const saved = await cache.json().catch(() => null);
    let tag: unknown = saved?.tag;
    if (!(now - saved?.checkedAt < HOUR)) {
      // Saved before asking, so a machine that is offline also asks only once an hour.
      await Bun.write(cache, JSON.stringify({ checkedAt: now, tag }));
      tag = await (options.latest ?? latestOf)(channel);
      await Bun.write(cache, JSON.stringify({ checkedAt: now, tag }));
    }
    return typeof tag === "string" &&
      isVersion(tag) &&
      channelOf(tag) === channel && // the file can be from before a switch
      isNewer(tag, options.version)
      ? nameOf(tag)
      : null;
  } catch {
    return null;
  }
}
