// Shared child-process lifecycle helper for stdio harnesses (ACP adapters and native RPC/CLI adapters).
// Keeps stderr out of the TUI, tracks exit status, and cleans up the entire detached process group on exit or dispose.
import { spawn, type ChildProcess } from "node:child_process";

export type ProcessExit = {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
};

export type ManagedProcess = {
  child: ChildProcess;
  exited: Promise<ProcessExit>;
  stderrTail: (lines?: number) => string;
  stop: () => Promise<void>;
  formatCrash: (fallback: unknown) => Promise<unknown>;
};

/** Stops a detached process group: SIGTERM, up to 500 ms to exit, then SIGKILL. */
export async function stopProcessGroup(pid: number): Promise<void> {
  const signal = (s: NodeJS.Signals | 0) => {
    try {
      process.kill(-pid, s);
      return true;
    } catch {
      return false; // ESRCH: no process of the group is left
    }
  };
  signal("SIGTERM");
  for (let i = 0; i < 10 && signal(0); i++) await Bun.sleep(50);
  signal("SIGKILL");
}

/** Spawns a detached child process with piped stdio and a bounded stderr ring buffer. */
export function spawnManagedProcess(
  command: string[],
  env: Record<string, string | undefined>,
): ManagedProcess {
  const [cmd, ...args] = command;
  const stderr: string[] = [];
  const child = spawn(cmd!, args, {
    detached: true, // own process group: stop() kills the adapter and any subprocesses it spawned
    stdio: ["pipe", "pipe", "pipe"], // NOTE: stderr is never inherited, it would draw over the TUI
    env,
  });
  child.stderr!.on("data", (chunk: Buffer) => {
    if (stderr.push(...chunk.toString().split("\n").filter(Boolean)) > 20)
      stderr.splice(0, stderr.length - 20);
  });
  child.stdin!.on("error", () => {}); // EPIPE when the adapter is gone; exit reports it

  const exited = new Promise<ProcessExit>((resolve) => {
    child.on("exit", (code, signal) => resolve({ code, signal }));
    child.on("error", (error) => resolve({ code: null, signal: null, error }));
  });

  const stderrTail = (lines = 5) => stderr.slice(-lines).join("\n");

  const stop = async () => {
    if (!child.pid) return;
    child.stdin!.end(); // most stdio harnesses exit cleanly on stdin EOF
    await Promise.race([exited, Bun.sleep(1000)]);
    await stopProcessGroup(child.pid);
  };

  const formatCrash = async (fallback: unknown): Promise<unknown> => {
    const exit = await Promise.race([
      exited,
      Bun.sleep(500).then(() => undefined),
    ]);
    if (!exit) return fallback;
    const joined = command.join(" ");
    if (exit.error)
      return new Error(
        `Could not start the agent (${joined}): ${exit.error.message}`,
      );
    const how =
      exit.code !== null ? `exit code ${exit.code}` : `signal ${exit.signal}`;
    const tail = stderrTail(5);
    return new Error(`The agent stopped (${how}).${tail ? `\n${tail}` : ""}`);
  };

  return { child, exited, stderrTail, stop, formatCrash };
}
