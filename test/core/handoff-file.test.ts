import { afterEach, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { handoffFiles } from "../../src/core/handoff-file";
import { tempDir } from "../fixtures/repo";

const roots: string[] = [];
afterEach(() =>
  roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })),
);
const setup = () => {
  const root = tempDir();
  roots.push(root);
  const dir = join(root, "home/handoffs");
  const checkout = join(root, "repo");
  mkdirSync(checkout);
  return { root, dir, checkout, files: handoffFiles(dir) };
};
const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

test("a private file in a private folder, replaced as a whole, then removed", async () => {
  const { dir, checkout, files } = setup();
  const path = await files.save("t-1", "one", checkout);
  expect(path).toBe(join(dir, "t-1.md"));
  expect([mode(dir), mode(path)]).toEqual(["700", "600"]);
  writeFileSync(`${path}.tmp`, "left by a crash");
  await files.save("t-1", "two", checkout);
  expect(readFileSync(path, "utf8")).toBe("two");
  expect(readdirSync(dir)).toEqual(["t-1.md"]);
  await files.remove("t-1");
  expect(readdirSync(dir)).toEqual([]);
  await files.remove("t-1"); // gone already
});

test("a failed save leaves the earlier file and no draft", async () => {
  const { dir, checkout, files } = setup();
  mkdirSync(join(dir, "t.md"), { recursive: true, mode: 0o700 }); // a folder cannot be replaced by a file
  chmodSync(dir, 0o700);
  await expect(files.save("t", "text", checkout)).rejects.toThrow();
  expect(readdirSync(dir)).toEqual(["t.md"]);
});

test("a removal asked for during a save comes after it", async () => {
  const { dir, checkout, files } = setup();
  const saved = files.save("t", "text", checkout);
  void files.remove("t");
  await saved;
  await files.idle();
  expect(readdirSync(dir)).toEqual([]);
});

test("not used: an id that is a path, a link, an open folder, a folder in the checkout", async () => {
  const { root, dir, checkout, files } = setup();
  for (const id of ["../t", "a/b", "", "."]) {
    await expect(files.save(id, "x", checkout)).rejects.toThrow("file name");
    await expect(files.remove(id)).rejects.toThrow("file name");
  }
  await files.remove("t"); // no folder yet
  expect(existsSync(dir)).toBe(false);

  const other = join(root, "other");
  mkdirSync(other, { mode: 0o700 });
  writeFileSync(join(other, "t.md"), "keep");
  mkdirSync(join(root, "home"));
  symlinkSync(other, dir);
  await expect(files.save("t", "x", checkout)).rejects.toThrow("not private");
  await expect(files.remove("t")).rejects.toThrow("not private");
  expect(readFileSync(join(other, "t.md"), "utf8")).toBe("keep");
  rmSync(dir);
  mkdirSync(dir);
  chmodSync(dir, 0o755);
  await expect(files.save("t", "x", checkout)).rejects.toThrow("not private");

  const within = join(checkout, "handoffs");
  await expect(handoffFiles(within).save("t", "x", checkout)).rejects.toThrow(
    "in the checkout",
  );
  expect(existsSync(within)).toBe(false);
});
