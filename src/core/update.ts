// `habi update` and the "new version" notice: finds what is new on GitHub and runs its installer. An install of a
// release follows the releases; an install of main follows main.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { probeServiceStatus, stopRunningService } from "./service-cli";
import { servicePaths, type ServicePaths } from "./service-paths";
import { connectSocketClient } from "./service-server";
import { PROTOCOL_VERSION } from "./protocol";
import { habiHome } from "./settings";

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

/** The id of main's newest commit. Throws when GitHub does not answer. */
export async function latestCommit(
  get: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<string> {
  // What `git fetch` reads: always current and without an hourly limit; the API can lag by a minute.
  const res = await get(
    `https://github.com/${REPO}/info/refs?service=git-upload-pack`,
    { signal: AbortSignal.timeout(5000) },
  );
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const id = /([0-9a-f]{40}) refs\/heads\/main\n/.exec(await res.text())?.[1];
  if (!id) throw new Error("GitHub sent no commit id");
  return id;
}

const isCommit = (id: string) => /^[0-9a-f]{40}$/.test(id);

// A tag goes into a download address and a shell script's environment, so only a plain version passes.
const isVersion = (tag: string) =>
  /^v?\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag);

export const isNewer = (tag: string, version: string) =>
  Bun.semver.order(tag.replace(/^v/, ""), version) > 0;

export type Install =
  | { kind: "checkout"; dir: string } // a git clone, also through `bun add -g .`
  // install.sh; its `habi` command sets HABI_BIN_DIR. commit: installed from main, at this commit
  | { kind: "installer"; dir: string; binDir: string; commit?: string }
  | { kind: "unknown"; dir: string };

export function installOf(
  dir = resolve(import.meta.dir, "../.."),
  binDir = process.env.HABI_BIN_DIR,
): Install {
  if (existsSync(join(dir, ".git"))) return { kind: "checkout", dir };
  if (!binDir) return { kind: "unknown", dir };
  const file = join(dir, ".commit");
  const commit = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  return {
    kind: "installer",
    dir,
    binDir,
    ...(isCommit(commit) ? { commit } : {}),
  };
}

type Installed = Install & { kind: "installer" };

/** The tag or commit to update to, or null when there is none newer. */
async function newerThan(
  install: Installed,
  version: string,
  latest: () => Promise<string | null> = install.commit
    ? latestCommit
    : latestRelease,
): Promise<string | null> {
  const ref = await latest();
  if (!ref) return null;
  return (install.commit ? ref !== install.commit : isNewer(ref, version))
    ? ref
    : null;
}

/** "main@0222e7d" or "0.2.0". */
const nameOf = (ref: string) =>
  isCommit(ref) ? `main@${ref.slice(0, 7)}` : ref.replace(/^v/, "");

/** What runs here, to show the user: "0.1.0", "0.1.0 main@0222e7d" or, from a git checkout, "0.1.0 dev". */
export const versionName = (version: string, install = installOf()) =>
  install.kind === "checkout"
    ? `${version} dev`
    : install.kind === "installer" && install.commit
      ? `${version} ${nameOf(install.commit)}`
      : version;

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
              t.status === "running" ||
              t.status === "waiting" ||
              t.task?.status === "running",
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

/** Runs the installer of the new version itself, so it can change how it installs. */
async function runInstaller(ref: string, install: Installed): Promise<boolean> {
  const res = await fetch(
    `https://raw.githubusercontent.com/${REPO}/${ref}/install.sh`,
    { signal: AbortSignal.timeout(30_000) },
  );
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const proc = Bun.spawn(["bash", "-s"], {
    stdin: new Blob([await res.text()]),
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      HABI_REF: install.commit ? "main" : ref, // "main" makes it record the commit again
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
  stop?: (paths: ServicePaths) => Promise<unknown>;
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

  const current = install.commit ? nameOf(install.commit) : options.version;
  let ref: string | null;
  try {
    ref = await newerThan(install, options.version, options.latest);
  } catch (err) {
    say(`Could not check for updates: ${(err as Error).message}`);
    return 1;
  }
  if (!ref) {
    say(`habi ${current} is up to date.`);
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

  say(`Updating habi ${current} to ${nameOf(ref)}...`);
  try {
    if (!(await (options.runInstaller ?? runInstaller)(ref, install)))
      throw new Error("the installer failed");
  } catch (err) {
    say(`Update failed: ${(err as Error).message}`);
    return 1;
  }
  await (options.stop ?? stopRunningService)(paths);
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
  const install = options.install ?? installOf();
  if (install.kind !== "installer") return null;
  const cache = Bun.file(
    options.cachePath ?? join(habiHome, "update-check.json"),
  );
  const now = options.now ?? Date.now();
  const from = install.commit ?? options.version; // an answer for another install says nothing about this one
  try {
    const saved = await cache.json().catch(() => null);
    let ref: unknown = saved?.from === from ? saved.ref : null;
    if (saved?.from !== from || !(now - saved.checkedAt < HOUR)) {
      // Saved before asking, so a machine that is offline also asks only once an hour.
      await Bun.write(cache, JSON.stringify({ checkedAt: now, from, ref }));
      ref = await newerThan(install, options.version, options.latest);
      await Bun.write(cache, JSON.stringify({ checkedAt: now, from, ref }));
    }
    return typeof ref === "string" && (isCommit(ref) || isVersion(ref))
      ? nameOf(ref)
      : null;
  } catch {
    return null;
  }
}
