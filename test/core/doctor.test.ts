// Step 20 tests: `habi doctor` report formatting with fake capabilities, agents, and service state.
import { describe, expect, test } from "bun:test";
import { createTerminalCapabilities } from "@opentui/core/testing";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatDoctorReport,
  runDoctor,
  type DoctorAgentStatus,
} from "../../src/core/doctor";
import { createServiceCore } from "../../src/core/service";
import { servicePaths } from "../../src/core/service-paths";
import { startSocketServer } from "../../src/core/service-server";
import { sampleState } from "../fixtures/sample";

describe("habi doctor (Step 20)", () => {
  test("prints full terminal, features, agents, and service state for a capable terminal", () => {
    const capabilities = createTerminalCapabilities({
      kitty_keyboard: true,
      kitty_graphics: true,
      sixel: false,
      rgb: true,
      ansi256: true,
      hyperlinks: true,
      osc52: true,
      notifications: true,
      sync: true,
      multiplexer: "none",
      terminal: { name: "Ghostty", version: "1.1.0", from_xtversion: true },
    });
    const agents: DoctorAgentStatus[] = [
      {
        id: "claude",
        label: "Claude Code",
        binary: "claude",
        installed: true,
        signedIn: true,
        detail: "signed in",
      },
      {
        id: "codex",
        label: "Codex",
        binary: "codex",
        installed: true,
        signedIn: false,
        detail: "not signed in",
      },
      {
        id: "gemini",
        label: "Gemini CLI",
        binary: "gemini",
        installed: false,
        detail: "not installed",
      },
    ];

    const out = formatDoctorReport({
      capabilities,
      agents,
      service: { running: false },
    });

    expect(out).toContain("habi doctor");
    expect(out).toContain("Ghostty 1.1.0");
    expect(out).toContain("Kitty keyboard");
    expect(out).toContain("supported");
    expect(out).toContain("truecolor");
    expect(out).toContain("Claude Code");
    expect(out).toContain("signed in");
    expect(out).toContain("Codex");
    expect(out).toContain("not signed in");
    expect(out).toContain("Gemini CLI");
    expect(out).toContain("not installed");
    expect(out).toContain("not running");
    expect(out).not.toContain("Warnings");
    expect(out).toContain(
      "In a thread, use Ctrl+L or /model to switch agents.",
    );
    const remapped = formatDoctorReport({
      capabilities,
      agents: [{ ...agents[2]!, detail: "pi-acp is missing" }],
      keybindings: { model: "ctrl+y" },
    });
    expect(remapped).toContain("use Ctrl+Y or /model to switch agents.");
    expect(remapped).toContain("pi-acp is missing");
  });

  test("lists fallback behaviour and multiplexer warnings when features are missing", () => {
    const capabilities = createTerminalCapabilities({
      kitty_keyboard: false,
      kitty_graphics: false,
      sixel: false,
      rgb: false,
      ansi256: true,
      hyperlinks: false,
      osc52: false,
      notifications: false,
      sync: false,
      multiplexer: "tmux",
      terminal: {
        name: "macOS Terminal",
        version: "453",
        from_xtversion: false,
      },
    });

    const out = formatDoctorReport({
      capabilities,
      agents: [],
      service: { running: true, pid: 4242, socket: "/tmp/habi-501/sock" },
    });

    expect(out).toContain("macOS Terminal 453");
    expect(out).toContain("tmux");
    expect(out).toContain("Ctrl+X");
    expect(out).toContain("URLs shown as text");
    expect(out).toContain("ansi256");
    expect(out).toContain("open on o");
    expect(out).toContain("OSC 52");
    expect(out).toContain("Warnings");
    expect(out).toContain("Ctrl+B");
    expect(out).toContain("running (pid 4242, /tmp/habi-501/sock)");
  });

  test("runDoctor uses injected env and agent checker without touching real PATH", async () => {
    const out = await runDoctor({
      env: {
        TERM: "xterm-ghostty",
        TERM_PROGRAM: "ghostty",
        TERM_PROGRAM_VERSION: "1.2.0",
        COLORTERM: "truecolor",
      },
      checkAgents: async () => [
        {
          id: "claude",
          label: "Claude Code",
          binary: "claude",
          installed: true,
          signedIn: true,
          detail: "signed in",
        },
      ],
    });
    expect(out).toContain("Ghostty 1.2.0");
    expect(out).toContain("Claude Code");
    expect(out).toContain("signed in");
  });

  test("habi doctor --service-name reports that service, not the default one", async () => {
    const home = mkdtempSync("/tmp/habi-d-");
    const paths = servicePaths({ name: "work", home });
    mkdirSync(join(home, "bin"));
    writeFileSync(join(home, "bin/pi"), "#!/bin/sh\necho 1.11.0\n", {
      mode: 0o755,
    });
    const server = startSocketServer({
      core: createServiceCore({ agents: [], initialState: sampleState() }),
      ...paths,
    });
    try {
      const run = async (...args: string[]) => {
        const proc = Bun.spawn(
          [
            process.execPath,
            join(import.meta.dir, "../../src/index.tsx"),
            "doctor",
            ...args,
          ],
          {
            // No agent CLIs on PATH: only the service line matters.
            env: {
              PATH: `${home}/bin:/usr/bin:/bin`,
              HOME: home,
              HABI_HOME: home,
            },
            stdout: "pipe",
            stderr: "pipe",
          },
        );
        const out = await new Response(proc.stdout).text();
        expect(await proc.exited).toBe(0);
        return out;
      };
      const [work, standard] = await Promise.all([
        run("--service-name", "work"),
        run(),
      ]);
      expect(work).toContain(
        `✓ running (pid ${process.pid}, ${paths.socketPath})`,
      );
      expect(standard).toContain("○ not running");
      // pi without its adapter cannot run in habi.
      expect(work).toMatch(/✗ Pi \(pi\) +pi-acp not found on PATH/);
    } finally {
      await server.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
