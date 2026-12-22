import { expect, test } from "bun:test";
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
