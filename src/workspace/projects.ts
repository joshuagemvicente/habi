import { readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Turns a typed path into the absolute path of an existing folder.
 * NOTE: user input, so it is checked here and never trusted: `~`, relative (from `cwd`) and absolute paths.
 */
export function resolveFolder(
  input: string,
  cwd = process.cwd(),
): { path: string } | { error: string } {
  const text = input.trim();
  if (!text) return { error: "type a folder path" };
  const path = resolve(cwd, expandHome(text));
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat?.isDirectory() ? { path } : { error: `not a folder: ${path}` };
}

const expandHome = (text: string) =>
  text === "~" || text.startsWith("~/") ? homedir() + text.slice(1) : text;

/**
 * The folders the typed path points into, for the new-thread screen's live list: the part after the
 * last `/` filters the folder before it, case-insensitive. Hidden folders show only once a `.` is typed.
 * An unreadable or missing folder gives no entries.
 */
export function listFolders(
  input: string,
  cwd = process.cwd(),
  limit = 200,
): string[] {
  const cut = input.lastIndexOf("/") + 1;
  const dir = resolve(cwd, expandHome(input.slice(0, cut) || "."));
  const prefix = input.slice(cut).toLowerCase();
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter(
        (e) =>
          e.name.toLowerCase().startsWith(prefix) &&
          (prefix.startsWith(".") || !e.name.startsWith(".")),
      )
      .filter(
        (e) =>
          e.isDirectory() ||
          (e.isSymbolicLink() &&
            statSync(join(dir, e.name), {
              throwIfNoEntry: false,
            })?.isDirectory()),
      )
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, limit);
  } catch {
    return []; // shortcut: no message for an unreadable folder; the path field's Enter still reports it
  }
}
