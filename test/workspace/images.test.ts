import { expect, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fileImages,
  imageBlock,
  pastedImagePaths,
  sweepImages,
} from "../../src/workspace/images";

test("pastedImagePaths: a dropped image file's path, quoted or with escaped spaces, one or several; anything else is text", () => {
  const dir = mkdtempSync(join(tmpdir(), "habi-paste-"));
  const a = join(dir, "a.png"),
    b = join(dir, "b c.JPG"),
    notes = join(dir, "notes.txt");
  for (const f of [a, b, notes]) writeFileSync(f, "x");
  expect(pastedImagePaths(a)).toEqual([a]);
  expect(pastedImagePaths(`  ${a}\n`)).toEqual([a]);
  expect(pastedImagePaths(`'${b}'`)).toEqual([b]);
  expect(pastedImagePaths(b.replace(" ", "\\ "))).toEqual([b]);
  expect(pastedImagePaths(`file://${a}`)).toEqual([a]);
  expect(pastedImagePaths(`${a} '${b}'`)).toEqual([a, b]);
  for (const text of [
    "hello",
    "",
    notes,
    join(dir, "gone.png"),
    `look at ${a}`,
  ])
    expect(pastedImagePaths(text)).toEqual([]);
});

test("imageBlock: base64 data and the type from the name", async () => {
  expect(
    await imageBlock({ name: "x.webp", source: Uint8Array.from([255]) }),
  ).toEqual({ type: "image", data: "/w==", mimeType: "image/webp" });
});

test("fileImages: bytes at any depth become a file named by their hash; the same bytes give one file; the rest is left as it is", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "habi-images-")), "images");
  const bytes = Uint8Array.from([1, 2, 255]);
  const call = { id: "c", images: [{ name: "image.PNG", source: bytes }] };
  const message = {
    role: "user",
    text: "look",
    images: [
      { name: "a.png", source: bytes, at: 0 },
      { name: "notes", text: "pasted" },
    ],
  };
  const action = {
    type: "agent-events",
    events: [
      { type: "tool-call", call },
      { type: "text", delta: "hi" },
    ],
  };
  const filed = fileImages({ action, message }, dir);
  const path = filed.action.events[0]!.call!.images[0]!
    .source as unknown as string;
  expect(path).toMatch(/[/]images[/][0-9a-f]{32}[.]png$/);
  expect(readFileSync(path)).toEqual(Buffer.from(bytes));
  expect(filed.message.images).toEqual([
    { name: "a.png", source: path as never, at: 0 },
    { name: "notes", text: "pasted" },
  ]);
  expect(readdirSync(dir)).toHaveLength(1);
  expect(filed.action.events[1]).toBe(action.events[1]!); // untouched parts are the same objects
  expect(fileImages(filed, dir)).toBe(filed); // nothing left to move
  expect(await imageBlock(filed.message.images[0] as never)).toMatchObject({
    data: "AQL/",
    mimeType: "image/png",
  }); // the agent still gets the bytes
  // A folder that cannot be made: the bytes stay, so nothing is lost.
  const file = join(dir, "..", "file");
  writeFileSync(file, "x");
  const kept = { name: "b.png", source: bytes };
  expect(fileImages(kept, join(file, "under"))).toBe(kept);
});

test("sweepImages: a file no image names goes once it is a day old; a named one and a new one stay", () => {
  const dir = mkdtempSync(join(tmpdir(), "habi-sweep-"));
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
  for (const name of ["named.png", "unnamed.png", "new.png"]) {
    writeFileSync(join(dir, name), "x");
    if (name !== "new.png") utimesSync(join(dir, name), old, old);
  }
  // Named under another spelling of the folder: the file name decides.
  const threads = [
    {
      messages: [
        {
          role: "image",
          image: { name: "a.png", source: "/elsewhere/named.png" },
        },
      ],
    },
  ];
  sweepImages(dir, { threads });
  expect(readdirSync(dir).sort()).toEqual(["named.png", "new.png"]);
  sweepImages(join(dir, "none"), {}); // no folder yet: nothing to do
});
