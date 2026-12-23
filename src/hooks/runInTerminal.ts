import type { CliRenderer } from "@opentui/core";
import type { RunInTerminal } from "../agents/auth";

/** Puts habi's screen away, gives the terminal to a command, and comes back when it ends. */
export const runInTerminal =
  (renderer: Pick<CliRenderer, "suspend" | "resume">): RunInTerminal =>
  async (command, env) => {
    const ignore = () => {}; // Ctrl+C reaches the whole foreground group: it must stop the command, not habi
    process.on("SIGINT", ignore);
    try {
      await renderer.suspend();
      try {
        return await Bun.spawn(command, {
          env: { ...process.env, ...env },
          stdio: ["inherit", "inherit", "inherit"],
        }).exited;
      } finally {
        await renderer.resume();
      }
    } finally {
      process.off("SIGINT", ignore);
    }
  };
