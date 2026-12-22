import { expect, test } from "bun:test";
import { $ } from "bun";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchFiles, projectFiles } from "../../src/workspace/files";

// SPEC-phase2 step 17: the @ popup's list.
const folder = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "habi-files-"));
  for (const [path, text] of Object.entries(files))
    (mkdirSync(join(dir, path, ".."), { recursive: true }),
      writeFileSync(join(dir, path), text));
  return dir;
};

test("in a git repo: tracked and new files, not ignored ones", async () => {
  const dir = folder({
    "src/app.tsx": "",
    "README.md": "",
    ".gitignore": "dist/\n",
    "dist/out.js": "",
    "new.ts": "",
  });
  await $`git init -q && git add src README.md .gitignore`.cwd(dir).quiet();
  expect((await projectFiles(dir)).sort()).toEqual([
    ".gitignore",
    "README.md",
    "new.ts",
    "src/app.tsx",
  ]);
});

test("outside git: a walk that skips node_modules and .git", async () => {
  const dir = folder({
    "a.ts": "",
    "lib/b.ts": "",
    "node_modules/x/index.js": "",
  });
  expect((await projectFiles(dir)).sort()).toEqual(["a.ts", "lib/b.ts"]);
});

test("matches: a name that starts with the query first, then paths that hold it", () => {
  const files = [
    "docs/app-notes.md",
    "src/app.tsx",
    "src/state/mapper.ts",
    "README.md",
  ];
  expect(matchFiles(files, "app")).toEqual([
    "docs/app-notes.md",
    "src/app.tsx",
    "src/state/mapper.ts",
  ]); // mapper.ts holds "app" in its name, not at the start
  expect(matchFiles(files, "")).toEqual(files);
});
