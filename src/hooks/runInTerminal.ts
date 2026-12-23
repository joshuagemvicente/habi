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
        const run = (cmd: string[]) =>
          Bun.spawn(cmd, {
            env: { ...process.env, ...env },
            stdio: ["inherit", "inherit", "inherit"],
          }).exited;
        const code = await run(command);
        // habi's screen would cover the reason of a failure. 130: the user stopped it.
        if (code !== 0 && code !== 130)
          await run([
            "sh",
            "-c",
            "printf '\\nPress Enter to return to habi. '; read -r _",
          ]);
        return code;
      } finally {
        await renderer.resume();
      }
    } finally {
      process.off("SIGINT", ignore);
    }
  };
