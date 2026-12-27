// Phase 3 Part G (Step 32): pure CLI argument parser and usage/version formatters.
// No terminal, socket, or filesystem mutation here so every flag and path is unit-testable offline.
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { expandHome } from "../agents/instance";
import type { Channel } from "./update";

export type CliCommand =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "doctor"; serviceName?: string }
  | { kind: "update"; channel?: Channel; serviceName?: string }
  | { kind: "service"; subcommand?: string; serviceName?: string }
  | { kind: "daemon"; serviceName?: string }
  | { kind: "tui"; cwd: string; serviceName?: string }
  | { kind: "error"; message: string };

export type ParseCliOptions = {
  /** Returns whether `path` exists and is a directory (injectable for offline tests). */
  isDirectory?: (path: string) => boolean;
};

const defaultIsDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Parses process.argv.slice(2) into a typed CLI command without performing side effects. */
export function parseCliArgs(
  argv: readonly string[],
  cwd: string = process.cwd(),
  options?: ParseCliOptions,
): CliCommand {
  const isDirectory = options?.isDirectory ?? defaultIsDirectory;
  let serviceName: string | undefined;
  let daemon = false;
  let channel: Channel | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") return { kind: "help" };
    if (arg === "-v" || arg === "--version") return { kind: "version" };
    if (arg === "--canary" || arg === "--stable") {
      channel = arg === "--canary" ? "canary" : "stable";
      continue;
    }
    if (arg === "--service") {
      daemon = true;
      continue;
    }
    if (arg === "--service-name") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        return { kind: "error", message: "Missing value for --service-name." };
      }
      serviceName = next;
      i++;
      continue;
    }
    if (arg.startsWith("--service-name=")) {
      const value = arg.slice("--service-name=".length).trim();
      if (!value)
        return { kind: "error", message: "Missing value for --service-name." };
      serviceName = value;
      continue;
    }
    if (arg.startsWith("-")) {
      return {
        kind: "error",
        message: `Unknown option "${arg}". Run "habi --help" for usage.`,
      };
    }
    positional.push(arg);
  }

  if (channel && (daemon || positional[0] !== "update"))
    return {
      kind: "error",
      message: `--${channel} is for "habi update --${channel}".`,
    };

  if (daemon) {
    if (positional.length > 0) {
      return {
        kind: "error",
        message: `Unexpected argument "${positional[0]}" with --service.`,
      };
    }
    return { kind: "daemon", serviceName };
  }

  const [first, second, ...rest] = positional;

  if (first === "doctor" || first === "update") {
    if (second !== undefined) {
      return {
        kind: "error",
        message: `Unexpected argument "${second}" for "habi ${first}".`,
      };
    }
    return first === "update"
      ? { kind: first, channel, serviceName }
      : { kind: first, serviceName };
  }

  if (first === "service") {
    if (rest.length > 0) {
      return {
        kind: "error",
        message: `Unexpected argument "${rest[0]}" for "habi service".`,
      };
    }
    return { kind: "service", subcommand: second, serviceName };
  }

  if (second !== undefined) {
    return {
      kind: "error",
      message: `Unexpected argument "${second}". Run "habi --help" for usage.`,
    };
  }

  if (first !== undefined) {
    const expanded = expandHome(first);
    const target = resolve(cwd, expanded);
    if (!isDirectory(target)) {
      return {
        kind: "error",
        message: `Directory not found: "${first}" (${target}).`,
      };
    }
    return { kind: "tui", cwd: target, serviceName };
  }

  return { kind: "tui", cwd, serviceName };
}

export function formatVersion(version: string): string {
  return `habi v${version}`;
}

export function formatHelp(version: string): string {
  return [
    `${formatVersion(version)} — terminal orchestrator for coding agents`,
    "",
    "Usage:",
    "  habi [path] [--service-name <name>]       Start habi in the current or given directory",
    "  habi doctor [--service-name <name>]       Print terminal, agent, and service checks",
    "  habi update                               Install the newest version",
    "  habi update --canary|--stable             Switch to the nightly preview, or back",
    "  habi service status|stop|restart          Show, stop, or restart the background service",
    "  habi --service [--service-name <name>]    Run the detached background service",
    "  habi --version, -v                        Print the habi version",
    "  habi --help, -h                           Print this usage summary",
  ].join("\n");
}
