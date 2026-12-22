import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { listFolders, resolveFolder } from "../../src/workspace/projects";

const dir = mkdtempSync(join(tmpdir(), "habi-"));
writeFileSync(join(dir, "file.txt"), "x");

test("absolute, relative and ~ paths resolve to folders", () => {
  expect(resolveFolder(dir)).toEqual({ path: dir });
  expect(resolveFolder(".", dir)).toEqual({ path: dir });
  expect(resolveFolder("~")).toEqual({ path: homedir() });
});

test("a file, a missing path and an empty input are errors", () => {
  expect(resolveFolder(join(dir, "file.txt"))).toEqual({
    error: `not a folder: ${join(dir, "file.txt")}`,
  });
  expect(resolveFolder(join(dir, "missing"))).toHaveProperty("error");
  expect(resolveFolder("  ")).toEqual({ error: "type a folder path" });
});

test("listFolders lists folders inside the typed path, filtered by what follows the last /", () => {
  const root = mkdtempSync(join(tmpdir(), "habi-list-"));
  for (const name of ["Projects", "photos", "docs", ".config"])
    mkdirSync(join(root, name));
  writeFileSync(join(root, "plan.txt"), "x");
  symlinkSync(join(root, "docs"), join(root, "pdocs"));

  expect(listFolders(`${root}/`)).toEqual([
    "docs",
    "pdocs",
    "photos",
    "Projects",
  ]);
  expect(listFolders(`${root}/p`)).toEqual(["pdocs", "photos", "Projects"]);
  expect(listFolders(`${root}/.`)).toEqual([".config"]);
  expect(listFolders("./", root)).toEqual([
    "docs",
    "pdocs",
    "photos",
    "Projects",
  ]);
  expect(listFolders(`${root}/missing/`)).toEqual([]);
  expect(listFolders("~/").length).toBeGreaterThan(0);
});
