import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

// Runs the real entry in its own process: this one has already loaded React's development build.
test.each([undefined, "development"])(
  "habi runs production React, and NODE_ENV stays %p for the agents",
  (NODE_ENV) => {
    const script = `
      process.on("exit", () => {
        const react = Object.keys(require.cache).filter((f) => /[\\\\/]react(-reconciler)?[\\\\/]cjs[\\\\/]/.test(f));
        console.log(JSON.stringify({
          production: react.some((f) => f.endsWith("react-reconciler.production.js")),
          development: react.filter((f) => f.includes("development")),
          env: process.env.NODE_ENV ?? null,
        }));
      });
      process.argv = [process.argv[0], "habi", "--version"];
      await import("./src/index.tsx");`;
    const { stdout } = Bun.spawnSync([process.execPath, "-e", script], {
      cwd: join(import.meta.dir, ".."),
      env: { ...process.env, NODE_ENV },
      timeout: 10_000,
    });
    const lines = stdout.toString().trim().split("\n");
    expect(lines[0]).toStartWith("habi ");
    expect(JSON.parse(lines.at(-1)!)).toEqual({
      production: true,
      development: [],
      env: NODE_ENV ?? null,
    });
  },
  20_000,
);

test("the screen renders when habi starts outside its own folder", async () => {
  const home = mkdtempSync("/tmp/habi-tui-");
  const env = {
    ...process.env,
    NODE_ENV: undefined, // bun test sets it to "test"
    HOME: home,
    HABI_HOME: join(home, ".habi"),
    HABI_SERVICE: `tui-${process.pid}`, // never the user's own service
    TERM: "xterm-256color",
  };
  const habi = [process.execPath, join(import.meta.dir, "../src/index.tsx")];
  let screen = "";
  const decoder = new TextDecoder();
  const proc = Bun.spawn(habi, {
    cwd: home,
    env,
    terminal: {
      cols: 120,
      rows: 40,
      data: (_, data) =>
        void (screen += decoder.decode(data, { stream: true })),
    },
  });
  try {
    const deadline = Date.now() + 10_000;
    while (!/Run coding agents|jsxDEV/.test(screen) && Date.now() < deadline)
      await Bun.sleep(50);
    expect(screen).not.toContain("jsxDEV");
    expect(screen).toContain("Run coding agents");
  } finally {
    proc.kill("SIGKILL"); // the screen stays open on SIGTERM
    await proc.exited;
    proc.terminal?.close();
    Bun.spawnSync([...habi, "service", "stop"], { cwd: home, env });
    rmSync(home, { recursive: true, force: true });
  }
}, 20_000);
