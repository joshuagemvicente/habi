// Images pasted into the prompt: a dropped or pasted file path, or (macOS) the clipboard's image; and their ACP block.
import { $ } from "bun";
import { existsSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentImage } from "../agents/types";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
const MAX_BYTES = 20 * 1024 * 1024; // a larger file stays text: a prompt is no place for it

/**
 * The image files a paste names, or none when it is anything else. Terminals paste a dropped file as its path,
 * quoted ('a b.png') or with escaped spaces (a\ b.png); several files come one per line or space-separated.
 */
export function pastedImagePaths(pasted: string): string[] {
  const words = pasted.trim().match(/'[^']+'|"[^"]+"|(?:\\ |\S)+/g) ?? [];
  const paths = words.map((w) =>
    (/^['"]/.test(w) ? w.slice(1, -1) : w.replace(/\\ /g, " ")).replace(
      /^file:\/\//,
      "",
    ),
  );
  const images = paths.every(
    (p) =>
      MIME[extname(p).toLowerCase()] &&
      existsSync(p) &&
      statSync(p).isFile() &&
      statSync(p).size <= MAX_BYTES,
  );
  return paths.length && images ? paths : [];
}

export async function readImage(path: string): Promise<AgentImage> {
  return { name: basename(path), source: await Bun.file(path).bytes() };
}

/**
 * macOS: the clipboard's image. A file copied in Finder keeps its own name; a screenshot (only image data) is
 * read as PNG. Undefined when the clipboard holds no image, and on other systems.
 */
export async function clipboardImage(): Promise<AgentImage | undefined> {
  if (process.platform !== "darwin") return undefined; // NOTE: Linux (wl-paste, xclip) and Windows are not done yet
  const copied =
    await $`osascript -e ${"POSIX path of (the clipboard as «class furl»)"}`
      .quiet()
      .nothrow();
  const path =
    copied.exitCode === 0
      ? pastedImagePaths(copied.stdout.toString())[0]
      : undefined;
  if (path) return readImage(path);
  const file = join(tmpdir(), `habi-paste-${process.pid}.png`);
  const script = `set f to open for access POSIX file "${file}" with write permission
set eof f to 0
write (the clipboard as «class PNGf») to f
close access f`;
  const run = await $`osascript -e ${script}`.quiet().nothrow();
  if (run.exitCode !== 0) return undefined; // no image in the clipboard
  const source = await Bun.file(file).bytes();
  await Bun.file(file).delete();
  return { name: "pasted.png", source };
}

/** The ACP block of an image (the adapter sends it to Claude as base64 with its type). */
export async function imageBlock(image: AgentImage) {
  const bytes =
    typeof image.source === "string"
      ? await Bun.file(image.source).bytes()
      : image.source;
  return {
    type: "image" as const,
    data: Buffer.from(bytes).toString("base64"),
    mimeType: MIME[extname(image.name).toLowerCase()] ?? "image/png",
  };
}
