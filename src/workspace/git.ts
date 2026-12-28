// Runs git for habi: argument arrays only, no prompts, no hooks, bounded time and output. No React.
import { stopProcessGroup } from "../agents/transports/process";

export type GitResult = {
  code: number; // -1: it did not run to its end (see stopped)
  out: string;
  err: string;
  stopped?: "timeout" | "cancelled" | "too-much" | "no-git";
};

export type GitOptions = {
  timeoutMs?: number;
  maxBytes?: number; // of stdout; more ends the command
  signal?: AbortSignal;
  /** May contact a remote for missing objects (partial clones). Only an explicit fetch may. */
  network?: boolean;
  /** Variables on top of habi's own, such as another index (review.ts). */
  env?: Record<string, string>;
  stdin?: string;
};

const MAX_BYTES = 8 * 1024 * 1024;

const config: [string, string][] = [
  ["core.hooksPath", "/dev/null"], // no repository code runs because habi looked at or made a checkout
  ["core.fsmonitor", "false"],
  ["core.quotePath", "false"],
  ["submodule.recurse", "false"],
  ["fetch.recurseSubmodules", "false"],
  ["fetch.prune", "false"],
  ["fetch.pruneTags", "false"],
  ["core.bigFileThreshold", "1m"], // diffs call a larger file binary, so one file cannot fill the memory
];

function gitEnv(network = false, hooks: string[] = []) {
  // GIT_DIR and its like point git at another repository than the folder habi names.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|CONFIG_COUNT|CONFIG_PARAMETERS|CONFIG_(KEY|VALUE)_\d+|EXTERNAL_DIFF)$/.test(
          key,
        ),
    ),
  );
  const pairs = [
    ...config,
    ...hooks.map((name): [string, string] => [`hook.${name}.enabled`, "false"]),
  ];
  pairs.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return {
    ...env,
    GIT_CONFIG_COUNT: String(pairs.length),
    LC_ALL: "C", // habi reads git's words
    GIT_OPTIONAL_LOCKS: "0",
    GIT_LITERAL_PATHSPECS: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "true", // an empty answer, not a window
    SSH_ASKPASS_REQUIRE: "never",
    ...(network ? {} : { GIT_NO_LAZY_FETCH: "1" }),
  };
}

/** Git's words without the credentials a remote URL can hold, cut to a few lines. */
export const cleanError = (text: string) =>
  text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^(hint:|Preparing worktree|HEAD is now at)/.test(l))
    .slice(0, 4)
    .join(" ")
    .slice(0, 400);

/** Blocks the event loop: only for short reads outside the turns, such as the first look at a folder. */
export function gitSync(cwd: string, args: string[]): GitResult {
  try {
    const run = Bun.spawnSync(["git", ...args], {
      cwd,
      env: gitEnv(),
      stdin: "ignore",
      timeout: 5000,
      maxBuffer: MAX_BYTES,
    });
    return {
      code: run.exitedDueToTimeout ? -1 : (run.exitCode ?? -1),
      out: run.stdout.toString(),
      err: run.exitedDueToTimeout
        ? "git did not answer in time."
        : run.stderr.toString(),
      ...(run.exitedDueToTimeout ? { stopped: "timeout" as const } : {}),
    };
  } catch (error) {
    return {
      code: -1,
      out: "",
      err: String((error as Error).message),
      stopped: "no-git",
    };
  }
}

/** The names of hooks set in the git config (Git 2.54): core.hooksPath does not turn those off. */
async function configHooks(cwd: string): Promise<string[]> {
  const { out } = await run(cwd, [
    "config",
    "-z",
    "--name-only",
    "--get-regexp",
    "^hook\\..*\\.command$",
  ]);
  return out
    .split("\0")
    .filter(Boolean)
    .map((key) => key.slice("hook.".length, -".command".length));
}

/** For what changes a checkout or a ref: also without hooks from the config. */
export const gitWrite = async (
  cwd: string,
  args: string[],
  options?: GitOptions,
) => run(cwd, args, options, await configHooks(cwd));

export const git = (cwd: string, args: string[], options?: GitOptions) =>
  run(cwd, args, options);

async function run(
  cwd: string,
  args: string[],
  options: GitOptions = {},
  hooks: string[] = [],
): Promise<GitResult> {
  const {
    timeoutMs = 10_000,
    maxBytes = MAX_BYTES,
    signal,
    network,
    env,
    stdin,
  } = options;
  if (signal?.aborted)
    return { code: -1, out: "", err: "Cancelled.", stopped: "cancelled" };
  let child;
  try {
    child = Bun.spawn(["git", ...args], {
      cwd,
      env: { ...gitEnv(network, hooks), ...env },
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
      stdout: "pipe",
      stderr: "pipe",
      detached: true, // its own group: a stop ends the children git started too, and nothing else
    });
  } catch (error) {
    return {
      code: -1,
      out: "",
      err: String((error as Error).message),
      stopped: "no-git",
    };
  }
  let stopped: GitResult["stopped"];
  let ending: Promise<void> | undefined;
  const stop = (why: NonNullable<GitResult["stopped"]>) => {
    if (stopped) return;
    stopped = why;
    ending = stopProcessGroup(child.pid);
  };
  const cancelled = () => stop("cancelled");
  signal?.addEventListener("abort", cancelled);
  const timer = setTimeout(() => stop("timeout"), timeoutMs);
  const read = async (stream: ReadableStream<Uint8Array>, max: number) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of stream) {
      if (size < max) chunks.push(chunk);
      size += chunk.byteLength;
      if (size >= max && stream === child.stdout) stop("too-much");
    }
    return Buffer.concat(chunks).subarray(0, max).toString();
  };
  try {
    const [out, err, code] = await Promise.all([
      read(child.stdout, maxBytes),
      read(child.stderr, 64 * 1024),
      child.exited,
    ]);
    await ending;
    return {
      code: stopped ? -1 : code,
      out,
      err: stopped === "timeout" ? "git did not finish in time." : err,
      ...(stopped ? { stopped } : {}),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancelled);
  }
}

/** [major, minor], or null when git does not answer. */
export async function gitVersion(): Promise<[number, number] | null> {
  const { code, out } = await git("/", ["--version"]);
  const found = code === 0 && /(\d+)\.(\d+)/.exec(out);
  return found ? [Number(found[1]), Number(found[2])] : null;
}
