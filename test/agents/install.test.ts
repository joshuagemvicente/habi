import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ACP_REGISTRY_URL,
  allInstallSpecs,
  availableInstallMethods,
  checkInstall,
  findInstalledBinary,
  findInstallSpec,
  installSpecs,
  which,
  runInstall,
} from "../../src/agents/install";
import { agentCatalog, installSpecFor } from "../../src/agents/catalog";

describe("install catalog", () => {
  test("includes Claude Code, Codex, Antigravity, OpenCode, Pi, Gemini CLI, and additional ACP harnesses with valid URLs", () => {
    const required = [
      "claude",
      "codex",
      "antigravity",
      "opencode",
      "pi",
      "gemini",
      "copilot",
      "cursor",
      "goose",
      "qwen",
      "kimi",
      "vibe",
      "droid",
    ];
    for (const id of required) {
      const spec = findInstallSpec(id);
      expect(spec).toBeDefined();
      expect(spec!.binary.length).toBeGreaterThan(0);
      expect(spec!.acpCommand.length).toBeGreaterThan(0);
      expect(spec!.docsUrl.startsWith("https://")).toBe(true);
      expect(spec!.installUrl.startsWith("https://")).toBe(true);
      if (spec!.acpDocsUrl)
        expect(spec!.acpDocsUrl.startsWith("https://")).toBe(true);
      expect(spec!.methods.length).toBeGreaterThan(0);
    }
    expect(allInstallSpecs.length).toBeGreaterThanOrEqual(required.length);
    expect(ACP_REGISTRY_URL.startsWith("https://")).toBe(true);
  });

  test("every agentCatalog entry resolves an install spec, and instances inherit their provider's spec", () => {
    for (const entry of agentCatalog) {
      expect(entry.install).toBeDefined();
      expect(installSpecFor(entry.id)).toEqual(entry.install);
    }
    expect(installSpecFor("claude_work", "claude")?.id).toBe("claude");
    expect(installSpecFor("codex_personal", "codex")?.id).toBe("codex");
  });
});

describe("availableInstallMethods", () => {
  test("filters by platform and available prerequisite binary", () => {
    const macWithNpmOnly = availableInstallMethods(
      installSpecs.claude!,
      "darwin",
      (bin) => (bin === "npm" ? "/usr/local/bin/npm" : null),
    );
    expect(macWithNpmOnly.map((m) => m.id)).toEqual(["claude-npm"]);

    const winMethods = availableInstallMethods(
      installSpecs.claude!,
      "win32",
      () => null,
    );
    expect(winMethods.map((m) => m.id)).toEqual(["claude-win-ps"]);

    const linuxWithCurlAndBrew = availableInstallMethods(
      installSpecs.opencode!,
      "linux",
      (bin) => (bin === "curl" || bin === "brew" ? `/usr/bin/${bin}` : null),
    );
    expect(linuxWithCurlAndBrew.map((m) => m.id)).toEqual([
      "opencode-script",
      "opencode-brew",
    ]);
  });

  test("falls back to all platform-compatible methods when no prerequisite binary is on PATH", () => {
    const fallback = availableInstallMethods(
      installSpecs.codex!,
      "linux",
      () => null,
    );
    expect(fallback.map((m) => m.id)).toEqual(["codex-npm", "codex-script"]);
  });
});

describe("Pi needs both pi and its adapter pi-acp", () => {
  const has =
    (...bins: string[]) =>
    (bin: string) =>
      bins.includes(bin) ? `/bin/${bin}` : null;
  const none = () => false;
  const ids = (platform: NodeJS.Platform, ...bins: string[]) =>
    availableInstallMethods(installSpecs.pi!, platform, has(...bins), none).map(
      (m) => m.id,
    );

  test("npm, which installs both, comes first; the pi-only installer is for machines without npm", () => {
    expect(ids("darwin", "npm", "curl")).toEqual(["pi-npm", "pi-script"]);
    expect(ids("linux", "curl")).toEqual(["pi-script"]);
    expect(ids("win32", "npm")).toEqual(["pi-npm", "pi-win-ps"]);
    expect(ids("win32")).toEqual(["pi-win-ps"]);
  });

  test("with pi installed only the adapter is offered, also when npm is missing", () => {
    expect(ids("darwin", "pi", "npm", "curl")).toEqual(["pi-adapter-npm"]);
    expect(ids("darwin", "pi", "curl")).toEqual(["pi-adapter-npm"]);
  });

  test("the shown command is the one that runs, and says what it leaves out", () => {
    for (const m of installSpecs.pi!.methods)
      if (m.args[0] === "npm") expect(m.args.join(" ")).toBe(m.command);
      else expect(m.args.at(-1)).toBe(m.command);
    const label = (id: string) =>
      installSpecs.pi!.methods.find((m) => m.id === id)!.label;
    expect(label("pi-npm")).toContain("Recommended");
    expect(label("pi-script")).toContain("pi only");
    expect(label("pi-win-ps")).toContain("pi only");
  });

  test("checkInstall: ready only with both", () => {
    const check = (...bins: string[]) =>
      checkInstall(installSpecs.pi!, {
        which: has(...bins),
        exists: none,
        mutatePath: false,
      });
    expect(check()).toEqual({ installed: false });
    expect(check("pi-acp")).toEqual({ installed: false });
    expect(check("pi")).toEqual({
      installed: false,
      path: "/bin/pi",
      missing: "pi-acp",
    });
    expect(check("pi", "pi-acp")).toEqual({ installed: true, path: "/bin/pi" });
  });
});

describe("findInstalledBinary", () => {
  test("returns direct PATH match without modifying PATH", () => {
    const found = findInstalledBinary("claude", [], {
      which: () => "/usr/local/bin/claude",
      mutatePath: false,
    });
    expect(found).toEqual({ installed: true, path: "/usr/local/bin/claude" });
  });

  test("finds binary in hint directory when missing from PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "habi-bin-"));
    const binPath = join(dir, "agy");
    writeFileSync(binPath, "#!/bin/sh\n");
    const found = findInstalledBinary("agy", [dir], {
      which: () => null,
      mutatePath: false,
    });
    expect(found).toEqual({ installed: true, path: binPath, addedToPath: dir });
  });

  test("a hint folder that joins PATH goes last, so nothing in it replaces a program PATH already has", () => {
    const { PATH } = process.env;
    const [first, hint] = ["a", "b"].map(() =>
      mkdtempSync(join(tmpdir(), "habi-order-")),
    ) as [string, string];
    const add = (dir: string, name: string) =>
      writeFileSync(join(dir, name), "#!/bin/sh\n", { mode: 0o755 });
    add(first, "pi-acp");
    add(hint, "pi-acp");
    add(hint, "pi");
    try {
      process.env.PATH = first;
      expect(findInstalledBinary("pi", [hint]).path).toBe(join(hint, "pi"));
      expect(which("pi")).toBe(join(hint, "pi"));
      expect(which("pi-acp")).toBe(join(first, "pi-acp"));
    } finally {
      process.env.PATH = PATH;
    }
  });

  test("returns installed: false when binary is nowhere", () => {
    const found = findInstalledBinary(
      "nonexistent-agent-cli",
      ["/definitely/missing/dir"],
      {
        which: () => null,
        exists: () => false,
        mutatePath: false,
      },
    );
    expect(found).toEqual({ installed: false });
  });
});

describe("runInstall", () => {
  test("streams stdout and stderr lines and reports exit code", async () => {
    const seen: string[] = [];
    const ok = await runInstall(
      {
        id: "test-ok",
        label: "Test",
        command: "bun -e ...",
        args: [
          process.execPath,
          "-e",
          'console.log("step 1"); console.error("step 2");',
        ],
      },
      { onOutput: (line) => seen.push(line) },
    );
    expect(ok.ok).toBe(true);
    expect(ok.code).toBe(0);
    expect(seen).toContain("step 1");
    expect(seen).toContain("step 2");

    const fail = await runInstall({
      id: "test-fail",
      label: "Fail",
      command: "bun -e ...",
      args: [process.execPath, "-e", 'console.error("boom"); process.exit(2);'],
    });
    expect(fail.ok).toBe(false);
    expect(fail.code).toBe(2);
    expect(fail.output).toContain("boom");
  });

  test("cancels a running install when aborted", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 30);
    const res = await runInstall(
      {
        id: "test-abort",
        label: "Slow",
        command: "bun -e ...",
        args: [process.execPath, "-e", "setTimeout(() => {}, 5000)"],
      },
      { signal: stop.signal },
    );
    expect(res.ok).toBe(false);
    expect(res.aborted).toBe(true);
  });
});
