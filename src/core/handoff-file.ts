// The private files that tell the next agent of a thread what came before (docs/specs/3-handoff-file.md).
import {
  constants,
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { join } from "node:path";
import { inside } from "../workspace/context";

export type HandoffFiles = ReturnType<typeof handoffFiles>;

/** One file per thread in dir. Writes and removals run one after another, so a removal is never undone by a write. */
export function handoffFiles(dir: string) {
  let last: Promise<unknown> = Promise.resolve();
  const next = <T>(work: () => Promise<T>): Promise<T> => {
    const done = last.then(work);
    last = done.catch(() => {});
    return done;
  };
  const pathOf = (threadId: string) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(threadId))
      throw new Error("The thread's id cannot be a file name.");
    return join(dir, `${threadId}.md`);
  };
  /** A link, or a folder others can open, is not used. */
  const checkDir = async () => {
    const at = await lstat(dir);
    if (
      !at.isDirectory() ||
      at.uid !== process.getuid?.() ||
      (at.mode & 0o777) !== 0o700
    )
      throw new Error("The handoff folder is not private.");
  };

  return {
    /** Replaces the thread's file as a whole; its absolute path. root: the checkout, which must stay clean. */
    save: (threadId: string, text: string, root: string): Promise<string> =>
      next(async () => {
        const path = pathOf(threadId);
        const inCheckout = new Error("The handoff folder is in the checkout.");
        if (inside(root, dir)) throw inCheckout;
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await checkDir();
        if (inside(await realpath(root), await realpath(dir))) throw inCheckout;
        const draft = `${path}.tmp`;
        await rm(draft, { force: true }); // a crash can leave one
        try {
          const file = await open(
            draft,
            constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
            0o600,
          );
          try {
            await file.writeFile(text);
            await file.sync();
          } finally {
            await file.close();
          }
          await rename(draft, path);
        } catch (error) {
          await rm(draft, { force: true }).catch(() => {});
          throw error;
        }
        return path;
      }),
    remove: (threadId: string): Promise<void> =>
      next(async () => {
        const path = pathOf(threadId);
        try {
          await checkDir();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
          throw error;
        }
        await rm(path, { force: true });
        await rm(`${path}.tmp`, { force: true });
      }),
    /** Resolves when nothing is being written or removed. */
    idle: () => next(async () => {}),
  };
}
