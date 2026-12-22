// The @ popup's list (SPEC-phase2 step 17): the project's files, as T3 Code. No React.
import { $ } from "bun";

const LIMIT = 5000; // shortcut: a bigger project shows its first 5000 files; add a server-side search if that is too few

/** Paths relative to cwd: git's tracked and new files (not ignored ones); outside git, a walk without node_modules and .git. */
export async function projectFiles(cwd: string): Promise<string[]> {
  const git = await $`git ls-files --cached --others --exclude-standard`
    .cwd(cwd)
    .quiet()
    .nothrow();
  if (git.exitCode === 0)
    return git.stdout.toString().split("\n").filter(Boolean).slice(0, LIMIT);
  const files: string[] = [];
  for await (const path of new Bun.Glob("**/*").scan({ cwd, dot: true })) {
    if (/(^|\/)(node_modules|\.git)\//.test(path)) continue;
    if (files.push(path) >= LIMIT) break;
  }
  return files;
}

/** The files whose name starts with the query first, then those whose path holds it; case ignored. */
export function matchFiles(files: string[], query: string): string[] {
  const q = query.toLowerCase();
  const name = (f: string) => f.slice(f.lastIndexOf("/") + 1).toLowerCase();
  return [
    ...files.filter((f) => name(f).startsWith(q)),
    ...files.filter(
      (f) => !name(f).startsWith(q) && f.toLowerCase().includes(q),
    ),
  ];
}
