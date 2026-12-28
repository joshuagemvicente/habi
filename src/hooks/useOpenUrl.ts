import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createContext, useContext } from "react";
import { expandHome } from "../agents/instance";

/** Shows a file or folder selected in Finder. Never opens it: an agent's reply can name a script or an app. */
export const revealCommand = (path: string, platform = process.platform) =>
  platform === "darwin"
    ? ["open", "-R", path]
    : platform === "win32"
      ? ["explorer", `/select,${path}`]
      : ["xdg-open", dirname(path)];

/** Opens a link in the browser (sign-in pages, links in replies), and shows a file: link in Finder. Tests pass their own. */
export const openInBrowser = (url: string) =>
  void Bun.spawn(
    /^file:/i.test(url)
      ? revealCommand(fileURLToPath(url))
      : [
          process.platform === "darwin"
            ? "open"
            : process.platform === "win32"
              ? "explorer"
              : "xdg-open",
          url,
        ],
    { stdout: "ignore", stderr: "ignore" },
  );

export const OpenUrlContext =
  createContext<(url: string) => void>(openInBrowser);
export const useOpenUrl = () => useContext(OpenUrlContext);

const LINE = /(?::\d+(?:-\d+)?){1,2}$|#L\d+.*$/; // src/a.ts:12:3, src/a.ts#L12

/** Whether a word can be a path. If it is one, only the disk knows (whereTo). */
export const pathLike = (word: string) =>
  word.length < 1000 &&
  (/[\\/]/.test(word) || /\w\.\w{1,10}$/.test(word.replace(LINE, "")));

/** What a click on a link or a word opens: a web link, or the file: URL of a path that is there. A command never. */
export function whereTo(target: string, root: string): string | undefined {
  if (/^https?:/i.test(target)) return target;
  try {
    const name = /^file:/i.test(target) ? fileURLToPath(target) : target;
    if (/^[\\/]{2}/.test(name)) return undefined; // another computer
    const plain = name.replace(LINE, "");
    // The last is a Markdown link's %20; a % that means nothing ends there, after the others.
    for (const as of [() => name, () => plain, () => decodeURI(plain)]) {
      const path = as();
      const full = resolve(root, expandHome(path));
      if (path.trim() && existsSync(full)) return pathToFileURL(full).href;
    }
  } catch {} // not a URL that names a file here
  return undefined;
}
