// A click on a file path in a reply shows the file in Finder; Habi never opens or runs it.
import { setRendererCapabilities } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { App } from "../src/app";
import { pathLike, revealCommand, whereTo } from "../src/hooks/useOpenUrl";
import { tempDir } from "./fixtures/repo";
import { sampleState } from "./fixtures/sample";

function folder() {
  const root = realpathSync(tempDir());
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/app.ts"), "");
  writeFileSync(join(root, "my notes.md"), "");
  return root;
}
const url = (root: string, path: string) =>
  pathToFileURL(join(root, path)).href;

test("whereTo: web links, and paths that are there, with a line or as a file: URL", () => {
  const root = folder();
  const app = url(root, "src/app.ts");
  for (const target of [
    "src/app.ts",
    "./src/app.ts",
    "src/app.ts:12",
    "src/app.ts:12:3",
    "src/app.ts:12-20",
    "src/app.ts#L12",
    "src/app.ts#L12-L20",
    join(root, "src/app.ts"),
    app,
  ])
    expect(whereTo(target, root)).toBe(app);
  expect(whereTo("my%20notes.md", root)).toBe(url(root, "my notes.md"));
  expect(whereTo("my notes.md", root)).toBe(url(root, "my notes.md"));
  expect(whereTo("src", root)).toBe(url(root, "src"));
  expect(whereTo("~/", root)).toStartWith(pathToFileURL(homedir()).href);
  expect(whereTo("https://a.b/c", root)).toBe("https://a.b/c");
  for (const target of [
    "src/gone.ts",
    "mailto:a@b.c",
    "javascript:alert(1)",
    "//host/share",
    "file://host/share",
    "100%/x",
    "",
  ])
    expect(whereTo(target, root)).toBeUndefined();
  rmSync(root, { recursive: true });
});

test("a file is shown, never opened", () => {
  expect(revealCommand("/a/run.command", "darwin")).toEqual([
    ...["open", "-R", "/a/run.command"],
  ]);
  expect(revealCommand("/a/b.ts", "linux")).toEqual(["xdg-open", "/a"]);
  // The path on its own: Explorer cannot read "/select,C:\\my notes.md" quoted as one.
  expect(revealCommand("C:\\my notes.md", "win32")).toEqual([
    ...["explorer", "/select,", "C:\\my notes.md"],
  ]);
});

test("pathLike: words that can be paths", () => {
  for (const word of ["src/a.ts", "README.md", "a.ts:3", "~/x", "/etc"])
    expect(pathLike(word)).toBe(true);
  for (const word of ["hello", "12:30", "word."])
    expect(pathLike(word)).toBe(false);
});

test("a click on a path in a reply: in code, in plain text and as a link; not on one that is not there", async () => {
  const root = folder();
  const s = sampleState();
  const text =
    "Code `src/app.ts:3` and plain src/app.ts. and [title](src/app.ts) and `src/gone.ts` end.";
  const opened: string[] = [];
  const { mockMouse, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <App
        initialState={{
          ...s,
          projects: s.projects.map((p) => ({ ...p, path: root })),
          threads: [
            {
              ...s.threads[0]!,
              messages: [{ role: "agent", text, streaming: false, at: 0 }],
            },
            ...s.threads.slice(1),
          ],
        }}
        openUrl={(u) => opened.push(u)}
        skillNames={() => new Set<string>()}
      />,
      { width: 160, height: 40 },
    );
  renderer.emit(
    "capabilities",
    setRendererCapabilities(renderer, { hyperlinks: true }),
  );
  await renderOnce();
  const lines = captureCharFrame().split("\n");
  const y = lines.findIndex((l) => l.includes("plain src/app.ts. and title"));
  expect(y).toBeGreaterThan(-1);
  const click = (word: string, into = 1) =>
    mockMouse.click(lines[y]!.indexOf(word) + into, y);
  await click("src/gone.ts");
  await click("Code");
  expect(opened).toEqual([]);
  await click("src/app.ts:3");
  await click("plain src/app.ts", 8);
  await click("title");
  expect(opened).toEqual(Array(3).fill(url(root, "src/app.ts")));
  // A press dragged out of the reply is over: a drag from elsewhere that ends on the same path opens nothing.
  const x = lines[y]!.indexOf("src/app.ts:3") + 1;
  await mockMouse.drag(x, y, 1, 39);
  await mockMouse.drag(1, 39, x, y);
  expect(opened).toHaveLength(3);
  renderer.destroy();
  rmSync(root, { recursive: true });
});
