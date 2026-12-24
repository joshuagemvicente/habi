// The files a thread's edit tool calls named. Shell commands name none: git has those (workspace/changed.ts). No React.
import { isAbsolute, join, relative } from "node:path";
import { inside } from "../workspace/context";
import { patchesOf, toolCalls } from "./transcript";
import type { Thread } from "./types";

/**
 * Paths relative to the checkout at root; those outside it are left out.
 * cwd: the agent's folder as the agent writes it, which can be another spelling (a symlink) of root/subdir.
 */
export function editedPaths(
  thread: Thread,
  root: string,
  cwd = join(root, thread.subdir ?? ""),
): Set<string> {
  const subdir = thread.subdir ?? "";
  const inRoot = (header: string | undefined): string[] => {
    const path = header?.replace(/^[ab]\//, "");
    if (!path || path === "/dev/null") return [];
    const full = !isAbsolute(path)
      ? join(root, subdir, path)
      : !inside(root, path) && inside(cwd, path)
        ? join(root, subdir, relative(cwd, path))
        : join(path);
    return full !== root && inside(root, full) ? [relative(root, full)] : [];
  };
  return new Set(
    editsOf(thread).flatMap((call) =>
      patchesOf(call.diff!).flatMap((p) => [
        ...inRoot(p.oldFileName),
        ...inRoot(p.newFileName),
      ]),
    ),
  );
}

/** The edit calls that went through or are going on, with a diff. */
export const editsOf = (thread: Pick<Thread, "messages">) =>
  toolCalls(thread.messages).filter(
    (c) =>
      c.kind === "edit" &&
      c.diff &&
      (c.status === "done" || c.status === "running"),
  );
