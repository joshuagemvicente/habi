import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { formatHelp, formatVersion, parseCliArgs } from "../../src/core/cli";
import { resolveServiceSpawnArgs } from "../../src/core/service-cli";

const alwaysDir = () => true;
const neverDir = () => false;

describe("parseCliArgs (Phase 3 Part G, Step 32)", () => {
  test("parses default TUI launch with no arguments", () => {
    expect(parseCliArgs([], "/work/app", { isDirectory: alwaysDir })).toEqual({
      kind: "tui",
      cwd: "/work/app",
      serviceName: undefined,
    });
  });

  test("parses help and version flags", () => {
    expect(parseCliArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["-h"])).toEqual({ kind: "help" });
    expect(parseCliArgs(["--version"])).toEqual({ kind: "version" });
    expect(parseCliArgs(["-v"])).toEqual({ kind: "version" });
  });

  test("parses doctor, service subcommands, and --service daemon with --service-name", () => {
    expect(parseCliArgs(["doctor"])).toEqual({
      kind: "doctor",
      serviceName: undefined,
    });
    expect(parseCliArgs(["doctor", "--service-name", "work"])).toEqual({
      kind: "doctor",
      serviceName: "work",
    });
    expect(parseCliArgs(["update"])).toEqual({
      kind: "update",
      serviceName: undefined,
    });
    expect(parseCliArgs(["update", "now"])).toMatchObject({ kind: "error" });
    expect(parseCliArgs(["update", "--canary"])).toMatchObject({
      kind: "update",
      channel: "canary",
    });
    expect(parseCliArgs(["--canary"])).toMatchObject({ kind: "error" });
    expect(parseCliArgs(["service", "status"])).toEqual({
      kind: "service",
      subcommand: "status",
      serviceName: undefined,
    });
    expect(parseCliArgs(["service", "stop", "--service-name=dev"])).toEqual({
      kind: "service",
      subcommand: "stop",
      serviceName: "dev",
    });
    expect(parseCliArgs(["service", "restart"])).toEqual({
      kind: "service",
      subcommand: "restart",
      serviceName: undefined,
    });
    expect(parseCliArgs(["--service", "--service-name", "bg"])).toEqual({
      kind: "daemon",
      serviceName: "bg",
    });
  });

  test("resolves relative and ~ target directories for TUI launch", () => {
    expect(
      parseCliArgs(["./sub"], "/work/app", { isDirectory: alwaysDir }),
    ).toEqual({
      kind: "tui",
      cwd: "/work/app/sub",
      serviceName: undefined,
    });
    expect(
      parseCliArgs(["~/proj", "--service-name", "s1"], "/work/app", {
        isDirectory: alwaysDir,
      }),
    ).toEqual({
      kind: "tui",
      cwd: join(homedir(), "proj"),
      serviceName: "s1",
    });
  });

  test("returns clear errors for missing directories, unknown options, and bad flag usage", () => {
    const missing = parseCliArgs(["./nope"], "/work/app", {
      isDirectory: neverDir,
    });
    expect(missing.kind).toBe("error");
    if (missing.kind === "error")
      expect(missing.message).toContain("Directory not found");

    const unknown = parseCliArgs(["--wat"]);
    expect(unknown.kind).toBe("error");
    if (unknown.kind === "error")
      expect(unknown.message).toContain('Unknown option "--wat"');

    const missingVal = parseCliArgs(["--service-name"]);
    expect(missingVal.kind).toBe("error");

    const extraArg = parseCliArgs(["doctor", "extra"]);
    expect(extraArg.kind).toBe("error");

    const extraPositional = parseCliArgs(["dir1", "dir2"], "/work", {
      isDirectory: alwaysDir,
    });
    expect(extraPositional.kind).toBe("error");
  });

  test("formatVersion and formatHelp include the version and all subcommands", () => {
    expect(formatVersion("0.1.0")).toBe("habi v0.1.0");
    const help = formatHelp("0.1.0");
    for (const token of [
      "habi [path]",
      "habi doctor",
      "habi service status|stop|restart",
      "--version",
      "--help",
    ]) {
      expect(help).toContain(token);
    }
  });
});

describe("resolveServiceSpawnArgs (Phase 3 Part G, Step 33)", () => {
  test("resolves symlinked entryScript via realpathSync", () => {
    const args = resolveServiceSpawnArgs({
      serviceName: "default",
      execPath: "/opt/bun/bin/bun",
      entryScript: "/Users/me/.bun/bin/habi",
      resolveRealPath: () => "/Users/me/projects/habi/src/index.tsx",
    });
    expect(args).toEqual([
      "/opt/bun/bin/bun",
      "/Users/me/projects/habi/src/index.tsx",
      "--service",
      "--service-name",
      "default",
    ]);
  });

  test("omits script argument when running as a compiled Bun binary (/$bunfs/)", () => {
    const args = resolveServiceSpawnArgs({
      serviceName: "work",
      execPath: "/usr/local/bin/habi",
      entryScript: "/$bunfs/root/habi",
    });
    expect(args).toEqual([
      "/usr/local/bin/habi",
      "--service",
      "--service-name",
      "work",
    ]);
  });
});
