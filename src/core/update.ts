// `habi update` and the "new version" notice: finds the latest GitHub release and runs its installer.
// Also what a window does at its start with a service from before an update.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { probeServiceStatus, stopRunningService } from "./service-cli";
import type { ClientLink } from "./service";
import {
  readServiceInfo,
  servicePaths,
  type ServicePaths,
} from "./service-paths";
import { PROTOCOL_VERSION } from "./protocol";
import { habiHome } from "./settings";
import { threadWorks } from "../state/tasks";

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

/**
 * How many threads work or wait for the user; 0 when no service runs. Throws when a running one does not answer.
 * It speaks the service's own protocol version, so it also counts in a service from before an update.
 */
export async function busyThreads(paths: ServicePaths): Promise<number> {
  const v = readServiceInfo(paths.infoPath)?.version ?? PROTOCOL_VERSION;
  // null: nothing listens. undefined: no answer.
  const busy = await new Promise<number | null | undefined>((done) => {
    const ws = new WebSocket(`ws+unix://${paths.socketPath}`);
    let opened = false;
    const finish = (n?: number | null) => {
      clearTimeout(timer);
      try {
        ws.close();
      } catch {}
      done(n);
    };
    const timer = setTimeout(() => finish(opened ? undefined : null), 3000);
    const send = (type: string) =>
      ws.send(JSON.stringify({ v, type, clientId: "update" }));
    ws.onopen = () => ((opened = true), send("hello"));
    ws.onerror = ws.onclose = () => finish(opened ? undefined : null);
    ws.onmessage = (event) => {
      let frame;
      try {
        frame = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (frame?.type === "welcome")
        return typeof frame.busy === "number"
          ? finish(frame.busy)
          : send("subscribe"); // before v0.6.2: the threads are in its snapshot
      if (frame?.type === "snapshot" && Array.isArray(frame.state?.threads))
        finish(frame.state.threads.filter(threadWorks).length);
    };
  });
  if (typeof busy === "number") return busy;
  if (busy === undefined || (await probeServiceStatus(paths)).running)
    throw new Error("The habi service does not answer.");
  return 0;
}

/**
 * The link for a window that starts. A service from before an update is stopped and a new one started: by itself
 * when no thread works in it. When some do, one that still speaks this habi's protocol goes on serving them and this
 * window, and for one that does not, `confirm` decides. A habi older than its service never stops it.
 * A string: why this window cannot start.
 */
export async function currentService(options: {
  version: string;
  paths: ServicePaths;
  connect: () => Promise<ClientLink>;
  confirm: (question: string) => boolean;
  say?: (line: string) => void;
  busy?: typeof busyThreads;
  stop?: typeof stopRunningService;
}): Promise<ClientLink | string> {
  const { paths, connect } = options;
  let link = await connect();
  for (let replaced = false; ; replaced = true) {
    const status = await probeServiceStatus(paths);
    const { mismatch } = status;
    const theirs =
      status.version ?? Number(/service v(\d+)/.exec(mismatch ?? "")?.[1]);
    const old = mismatch
      ? theirs < PROTOCOL_VERSION
      : status.app !== undefined && isNewer(options.version, status.app);
    if (!mismatch && (!old || replaced)) return link;
    if (mismatch && (!old || replaced)) {
      link.close();
      return theirs > PROTOCOL_VERSION
        ? `This habi is older than its background service that runs (protocol v${PROTOCOL_VERSION} here, v${theirs} there). Update this habi:\n  habi update`
        : mismatch;
    }
    const busy =
      status.busy ??
      (await (options.busy ?? busyThreads)(paths).catch(() => null));
    if (busy !== 0) {
      if (!mismatch) return link; // its turns go on; a later start replaces it
      const who =
        busy === null
          ? "Agents may be working"
          : `${busy} thread${busy > 1 ? "s are" : " is"} working or waiting for you`;
      if (
        !options.confirm(
          `${who} in the habi service from before the update, and this habi cannot show them. Stop that service and cancel their turns?`,
        )
      ) {
        link.close();
        return "habi did not start: the background service from before the update still runs. When its agents are done, open habi again. To stop it and cancel their turns, run:\n  habi service restart";
      }
    }
    (options.say ?? console.error)(
      "habi was updated: starting its new background service…",
    );
    link.close();
    const stopped = await (options.stop ?? stopRunningService)(paths);
    if (!stopped.ok)
      return `The habi service from before the update still runs: ${stopped.message}\nRun: habi service restart`;
    link = await connect();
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
  paths?: ServicePaths;
  confirm: (question: string) => boolean;
  say?: (line: string) => void;
  install?: Install;
  latest?: () => Promise<string | null>;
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
  let tag: string | null;
  try {
    tag = await (options.latest ?? latestRelease)();
  } catch (err) {
    say(`Could not check for updates: ${(err as Error).message}`);
    return 1;
  }
  if (!tag || !isNewer(tag, options.version)) {
    say(`habi ${current} is the latest version.`);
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
  latest?: () => Promise<string | null>;
}): Promise<string | null> {
  if ((options.install ?? installOf()).kind !== "installer") return null;
  const cache = Bun.file(
    options.cachePath ?? join(habiHome, "update-check.json"),
  );
  const now = options.now ?? Date.now();
  try {
    const saved = await cache.json().catch(() => null);
    let tag: unknown = saved?.tag;
    if (!(now - saved?.checkedAt < HOUR)) {
      // Saved before asking, so a machine that is offline also asks only once an hour.
      await Bun.write(cache, JSON.stringify({ checkedAt: now, tag }));
      tag = await (options.latest ?? latestRelease)();
      await Bun.write(cache, JSON.stringify({ checkedAt: now, tag }));
    }
    return typeof tag === "string" &&
      isVersion(tag) &&
      isNewer(tag, options.version)
      ? nameOf(tag)
      : null;
  } catch {
    return null;
  }
}
