import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageBlock, pastedImagePaths } from "../../src/workspace/images";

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
