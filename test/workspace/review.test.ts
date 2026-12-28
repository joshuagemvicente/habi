// Accept and reject, block by block, in real repositories. The user's index, refs and objects stay as they are.
import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blocksOf, createReviews } from "../../src/workspace/review";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true })));

function repo(files: Record<string, string> = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "habi-review-")));
  dirs.push(top);
  const root = join(top, "my repo");
  mkdirSync(root);
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-C", root, ...args]);
    if (run.exitCode) throw new Error(run.stderr.toString());
    return run.stdout.toString();
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  git("config", "commit.gpgsign", "false");
  const write = (path: string, text: string | Uint8Array) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) write(path, text);
  git("add", "-A");
  git("commit", "-qm", "start", "--allow-empty");
  const home = join(top, "reviews");
  let reviews = createReviews(home);
  const pending = () => reviews.pending("w", root);
  const file = async (path: string) => {
    const found = (await pending()).files.find((f) => f.path === path);
    if (!found) throw new Error(`${path} is not to be reviewed`);
    return found;
  };
  return {
    ...{ root, git, write, home, pending, file },
    read: (path: string) => readFileSync(join(root, path), "utf8"),
    restart: () => (reviews = createReviews(home)),
    begin: (thread = "t") => reviews.begin("w", root, thread),
    end: (thread = "t") => reviews.end("w", thread),
    turn: async (work: () => void) => {
      await reviews.begin("w", root, "t");
      work();
      await reviews.end("w", "t");
    },
    paths: async () => (await pending()).files.map((f) => f.path).sort(),
    accept: async (path: string, n?: number) =>
      reviews.decide("w", root, await file(path), "accept", n),
    reject: async (path: string, n?: number) =>
      reviews.decide("w", root, await file(path), "reject", n),
    decide: (
      ...a: Parameters<typeof reviews.decide> extends [any, any, ...infer R]
        ? R
        : never
    ) => reviews.decide("w", root, ...a),
    undo: () => reviews.undo("w", root),
    reviews: () => reviews,
  };
}

/** A text with only block n of the change from a to b. */
const mixes: Record<string, [string, string, string, string]> = {
  "blocks apart": [
    "1\n2\n3\n4\n5\n6\n",
    "1\nTWO\n3\n4\nFIVE\n6\n",
    "1\nTWO\n3\n4\n5\n6\n",
    "1\n2\n3\n4\nFIVE\n6\n",
  ],
  "one line between": [
    "1\n2\n3\n",
    "ONE\n2\nTHREE\n",
    "ONE\n2\n3\n",
    "1\n2\nTHREE\n",
  ],
  "added and removed": [
    "1\n2\n3\n4\n",
    "0\n1\n2\n4\n",
    "0\n1\n2\n3\n4\n",
    "1\n2\n4\n",
  ],
  "Windows lines": [
    "1\r\n2\r\n3\r\n",
    "ONE\r\n2\r\nTHREE\r\n",
    "ONE\r\n2\r\n3\r\n",
    "1\r\n2\r\nTHREE\r\n",
  ],
  "no newline at the end": [
    "1\n2\n3",
    "ONE\n2\nTHREE",
    "ONE\n2\n3",
    "1\n2\nTHREE",
  ],
  "a newline added at the end": [
    "1\n2\n3",
    "ONE\n2\n3\n",
    "ONE\n2\n3",
    "1\n2\n3\n",
  ],
};
const PATH = 'src/a "b" é.txt'; // a name that git and patches quote

for (const [name, [before, after, first, second]] of Object.entries(mixes))
  describe(name, () => {
    for (const [n, only, rest] of [
      [0, first, second],
      [1, second, first],
    ] as const) {
      test(`reject block ${n}, and undo`, async () => {
        const r = repo({ [PATH]: before });
        await r.turn(() => r.write(PATH, after));
        expect(blocksOf((await r.file(PATH)).diff)).toHaveLength(2);
        const done = await r.reject(PATH, n);
        expect(r.read(PATH)).toBe(rest);
        expect(done.line).toContain(`I rejected your change at ${PATH}:`);
        expect(blocksOf((await r.file(PATH)).diff)).toHaveLength(1);
        await r.undo();
        expect(r.read(PATH)).toBe(after);
        expect(blocksOf((await r.file(PATH)).diff)).toHaveLength(2);
      });
      test(`accept block ${n}, then reject the other; undo both`, async () => {
        const r = repo({ [PATH]: before });
        await r.turn(() => r.write(PATH, after));
        await r.accept(PATH, n);
        expect(r.read(PATH)).toBe(after); // accept changes no file
        expect(blocksOf((await r.file(PATH)).diff)).toHaveLength(1);
        await r.reject(PATH, 0);
        expect(r.read(PATH)).toBe(only);
        expect(await r.paths()).toEqual([]);
        await r.undo();
        await r.undo();
        expect(r.read(PATH)).toBe(after);
        expect(blocksOf((await r.file(PATH)).diff)).toHaveLength(2);
        expect(await r.undo()).toBeNull();
      });
    }
  });

test("git's own index, HEAD and objects stay as they are", async () => {
  const r = repo({ "a.txt": "1\n2\n3\n", "b.txt": "b\n" });
  r.write("b.txt", "staged\n");
  r.git("add", "b.txt");
  r.write("b.txt", "staged and more\n");
  const seen = () => [
    r.git("ls-files", "--stage"),
    r.git("rev-parse", "HEAD"),
    r.git("count-objects", "-v"),
    r.git("diff", "--cached"),
  ];
  const before = seen();
  await r.turn(
    () => (r.write("a.txt", "ONE\n2\nTHREE\n"), r.write("new.txt", "new\n")),
  );
  await r.accept("a.txt", 0);
  await r.accept("new.txt");
  await r.reject("a.txt", 0);
  expect(seen()).toEqual(before);
  expect(r.read("b.txt")).toBe("staged and more\n");
});

test("only what a turn changed is shown: not what was there before, nor the user's edits between turns", async () => {
  const r = repo({ "agent.txt": "1\n", "mine.txt": "1\n", "later.txt": "1\n" });
  expect((await r.pending()).note).toContain("starts with the next turn");
  r.write("mine.txt", "my own\n");
  r.write("untracked.txt", "my own\n");
  await r.turn(() => r.write("agent.txt", "2\n"));
  expect(await r.paths()).toEqual(["agent.txt"]);
  r.write("later.txt", "my own too\n");
  expect(await r.paths()).toEqual(["agent.txt"]);
  await r.turn(() => r.write("second.txt", "x\n"));
  expect(await r.paths()).toEqual(["agent.txt", "second.txt"]); // the first turn's change still waits
  await r.accept("agent.txt");
  await r.accept("second.txt");
  await r.turn(() => {});
  expect(await r.paths()).toEqual([]);
});

test("it works while the turn runs, survives a restart, and a commit changes nothing", async () => {
  const r = repo({ "a.txt": "1\n2\n3\n" });
  await r.begin();
  r.write("a.txt", "ONE\n2\nTHREE\n");
  await r.reject("a.txt", 0);
  expect(r.read("a.txt")).toBe("1\n2\nTHREE\n");
  r.write("b.txt", "more\n");
  r.git("add", "-A");
  r.git("commit", "-qm", "by the agent");
  r.restart(); // the service was killed: no end
  expect(await r.paths()).toEqual(["a.txt", "b.txt"]);
  await r.turn(() => {});
  expect(await r.paths()).toEqual(["a.txt", "b.txt"]);
  await r.undo();
  expect(r.read("a.txt")).toBe("ONE\n2\nTHREE\n");
});

test("two threads in a checkout: the review begins with the first turn and ends with the last", async () => {
  const r = repo({ "a.txt": "1\n", "b.txt": "1\n" });
  await r.begin("one");
  r.write("a.txt", "2\n");
  await r.begin("two");
  r.write("b.txt", "2\n");
  await r.end("one");
  expect(await r.paths()).toEqual(["a.txt", "b.txt"]);
  await r.end("two");
  await r.end("two");
  expect(await r.paths()).toEqual(["a.txt", "b.txt"]);
});

test("a file that changed after it was read is not touched", async () => {
  const r = repo({ "a.txt": "1\n2\n3\n" });
  await r.turn(() => r.write("a.txt", "ONE\n2\nTHREE\n"));
  const shown = await r.file("a.txt");
  r.write("a.txt", "ONE\n2\nTHREE\nagent\n");
  for (const decision of ["accept", "reject"] as const)
    expect(r.decide(shown, decision, 0)).rejects.toThrow("has changed since");
  await Bun.sleep(100);
  expect(r.read("a.txt")).toBe("ONE\n2\nTHREE\nagent\n");
  await r.reject("a.txt", 0);
  r.write("a.txt", "someone else\n");
  expect(r.undo()).rejects.toThrow("has changed since");
  await Bun.sleep(100);
  expect(r.read("a.txt")).toBe("someone else\n");
});

test("new, deleted, binary and executable files as a whole, and undo", async () => {
  const bytes = new Uint8Array([0, 1, 2, 255]);
  const r = repo({ "gone.txt": "keep me\n", "bin.dat": "\0old" });
  await r.turn(() => {
    r.write("dir/run.sh", "#!/bin/sh\n");
    chmodSync(join(r.root, "dir/run.sh"), 0o755);
    rmSync(join(r.root, "gone.txt"));
    r.write("bin.dat", bytes);
  });
  expect(await r.paths()).toEqual(["bin.dat", "dir/run.sh", "gone.txt"]);
  await r.reject("dir/run.sh", 0);
  expect(existsSync(join(r.root, "dir/run.sh"))).toBe(false);
  await r.undo();
  expect(statSync(join(r.root, "dir/run.sh")).mode & 0o777).toBe(0o755);
  await r.reject("gone.txt", 0);
  expect(r.read("gone.txt")).toBe("keep me\n");
  await r.undo();
  expect(existsSync(join(r.root, "gone.txt"))).toBe(false);
  await r.reject("bin.dat");
  expect(r.read("bin.dat")).toBe("\0old");
  await r.undo();
  expect(new Uint8Array(readFileSync(join(r.root, "bin.dat")))).toEqual(bytes);
  await r.accept("gone.txt", 0);
  await r.accept("bin.dat");
  await r.accept("dir/run.sh");
  expect(await r.paths()).toEqual([]);
});

test("text that is not UTF-8 is never rewritten: only the whole file", async () => {
  const latin = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));
  const r = repo();
  r.write("l.txt", latin("caf\xe9\n2\n3\n"));
  await r.turn(() => r.write("l.txt", latin("th\xe9\n2\nTHREE\n")));
  expect(r.reject("l.txt", 1)).rejects.toThrow("not UTF-8");
  await Bun.sleep(100);
  await r.reject("l.txt");
  expect(readFileSync(join(r.root, "l.txt"))).toEqual(
    Buffer.from("caf\xe9\n2\n3\n", "latin1"),
  );
});

test("another branch checked out by the user ends the review; a link is left to git", async () => {
  const r = repo({ "a.txt": "1\n" });
  await r.turn(() => symlinkSync("a.txt", join(r.root, "link")));
  expect(r.reject("link")).rejects.toThrow("Use Git");
  await Bun.sleep(100);
  r.git("switch", "-qc", "other");
  expect((await r.pending()).note).toContain("Another branch");
  await r.turn(() => r.write("a.txt", "2\n"));
  expect(await r.paths()).toEqual(["a.txt"]);
});

test("a repository without a commit, and prune", async () => {
  const r = repo();
  r.git("update-ref", "-d", "HEAD");
  await r.turn(() => r.write("a.txt", "1\n"));
  await r.accept("a.txt");
  expect(await r.paths()).toEqual([]);
  await r.reviews().prune(new Set(["w"]));
  expect(existsSync(join(r.home, "w"))).toBe(true);
  await r.reviews().prune(new Set());
  expect(existsSync(join(r.home, "w"))).toBe(false);
});

test("a window and the service share the folder: a decision during the start of a turn is not lost", async () => {
  const r = repo({ "a.ts": "1\n2\n3\n", "b.ts": "1\n" });
  await r.turn(() => {
    r.write("a.ts", "one\n2\nthree\n");
    r.write("b.ts", "one\n");
  });
  const window = createReviews(r.home); // as in another process: it knows nothing of the first one's queue
  for (const path of ["a.ts", "b.ts"]) {
    const shown = await r.file(path);
    await Promise.all([
      r.begin("t"),
      window.decide("w", r.root, shown, "accept", 0),
      r.end("t"),
    ]);
  }
  expect((await r.pending()).files.map((f) => f.path)).toEqual(["a.ts"]);
  expect((await r.file("a.ts")).stat).toBe("+1 −1");
  await window.undo("w", r.root);
  expect((await r.pending()).files.map((f) => f.path)).toEqual([
    "a.ts",
    "b.ts",
  ]);
}, 20_000);

for (const decision of ["accept", "reject"] as const)
  test(`undo after the turn ended: what was ${decision}ed during it is to be reviewed again`, async () => {
    const r = repo({ "a.ts": "1\n" });
    await r.begin();
    r.write("a.ts", "one\n");
    const window = createReviews(r.home);
    await window.decide("w", r.root, await r.file("a.ts"), decision, 0);
    await r.end();
    expect((await r.pending()).files).toEqual([]);
    await window.undo("w", r.root);
    expect((await r.file("a.ts")).stat).toBe("+1 −1");
  });
