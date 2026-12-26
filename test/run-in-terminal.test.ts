import { expect, test } from "bun:test";
import { join } from "node:path";

// In a process of its own: the command gets the terminal, here pipes and an empty stdin.
const run = async (command: string[]) => {
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `import { runInTerminal } from ${JSON.stringify(join(import.meta.dir, "../src/hooks/runInTerminal.ts"))};
       const say = (text) => async () => console.log(text);
       await runInTerminal({ suspend: say("suspend"), resume: say("resume") })(${JSON.stringify(command)})
         .then((code) => console.log("code", code), () => console.log("could not start"));`,
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "inherit" },
  );
  return (await new Response(child.stdout).text())
    .split(/\s*\n/)
    .filter(Boolean);
};

test("habi's screen comes back after every end; only a failure waits for Enter, so its reason can be read", async () => {
  expect(await run(["sh", "-c", "echo hi"])).toEqual([
    "suspend",
    "hi",
    "resume",
    "code 0",
  ]);
  expect(await run(["sh", "-c", "echo why; exit 1"])).toEqual([
    "suspend",
    "why",
    "Press Enter to return to habi. resume",
    "code 1",
  ]);
  expect(await run(["sh", "-c", "exit 130"])).toEqual([
    "suspend",
    "resume",
    "code 130",
  ]);
  expect(await run(["habi-no-such-command"])).toEqual([
    "suspend",
    "resume",
    "could not start",
  ]);
});
