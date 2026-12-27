// Images pasted into the prompt: a dropped or pasted file path, or (macOS) the clipboard's image; and their ACP block.
import { $ } from "bun";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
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

/** value with fn applied to each image in it, at any depth. value itself when fn changed none. */
function mapImages<T>(value: T, fn: (image: AgentImage) => AgentImage): T {
  if (Array.isArray(value)) {
    const next = value.map((v) => mapImages(v, fn));
    return next.some((v, i) => v !== value[i]) ? (next as T) : value;
  }
  if (!value || typeof value !== "object" || value instanceof Uint8Array)
    return value;
  const { name, source } = value as Partial<AgentImage>;
  if (
    typeof name === "string" &&
    (typeof source === "string" || source instanceof Uint8Array)
  )
    return fn(value as unknown as AgentImage) as T;
  let next = value;
  for (const [key, v] of Object.entries(value)) {
    const mapped = mapImages(v, fn);
    if (mapped !== v) next = { ...next, [key]: mapped };
  }
  return next;
}

/**
 * Image bytes anywhere in value go to a file in dir, named by their hash, and the image names that file. So what
 * habi keeps (the state, the database, the snapshot each terminal gets) holds a path, not megabytes. Returns value
 * itself when it has no bytes; bytes that cannot be written stay where they are.
 */
export function fileImages<T>(value: T, dir: string): T {
  return mapImages(value, (image) => {
    if (typeof image.source === "string") return image;
    try {
      const hash = new Bun.CryptoHasher("sha256")
        .update(image.source)
        .digest("hex")
        .slice(0, 32);
      const path = join(dir, hash + extname(image.name).toLowerCase());
      if (!existsSync(path)) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        // A crash, or a second habi, must not leave half an image under its name; and it is on the disk before
        // the row that held its bytes is written without them.
        const draft = `${path}.${process.pid}.tmp`;
        const fd = openSync(draft, "w", 0o600);
        try {
          writeFileSync(fd, image.source);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        renameSync(draft, path);
      }
      return { ...image, source: path };
    } catch {
      return image;
    }
  });
}

/** Dates the files in dir that value's images name as of now: value was let go, and sweepImages counts its day from here. */
export function touchImages(value: unknown, dir: string) {
  const now = new Date();
  mapImages(value, (image) => {
    if (typeof image.source === "string")
      try {
        utimesSync(join(dir, basename(image.source)), now, now);
      } catch {} // not a file of dir
    return image;
  });
}

/**
 * Removes the files in dir that no image in kept names: their thread was deleted. A file made or let go
 * (touchImages) in the last day stays: a prompt still in a composer, or a deleted thread the user can still put
 * back, may name it.
 */
export function sweepImages(dir: string, kept: unknown) {
  if (!existsSync(dir)) return;
  const named = new Set<string>(); // by file name: the hash, however the folder is spelled
  mapImages(kept, (image) => {
    if (typeof image.source === "string") named.add(basename(image.source));
    return image;
  });
  const old = Date.now() - 24 * 60 * 60 * 1000;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (!named.has(name) && statSync(path).mtimeMs < old)
      rmSync(path, { force: true });
  }
}
