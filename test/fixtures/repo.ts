import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Runs git in a test repository; throws when it fails. The user's own git config is not read. */
export function sh(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

export const tempDir = (name = "habi-ws-") =>
  realpathSync(mkdtempSync(join("/tmp", name)));

export function put(root: string, path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** A repository on main with one commit: a.txt and packages/api/b.txt; build/ is ignored. */
export function makeRepo(root = join(tempDir(), "atlas"), ...init: string[]) {
  mkdirSync(root, { recursive: true });
  sh(root, "init", "-q", "-b", "main", ...init);
  put(root, "a.txt", "one\n");
  put(root, "packages/api/b.txt", "two\n");
  put(root, ".gitignore", "build/\n");
  sh(root, "add", "-A");
  sh(root, "commit", "-qm", "first");
  return root;
}
