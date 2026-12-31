import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import pkg from "../../package.json";

const dirs: string[] = [];
const repoRoot = join(import.meta.dir, "../..");

const tempDir = () => {
  const dir = mkdtempSync("/tmp/habi-inst-");
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }
});

describe("install.sh and uninstall.sh", () => {
  test("both scripts pass bash syntax validation", async () => {
    for (const file of ["install.sh", "uninstall.sh"]) {
      const proc = Bun.spawn(["bash", "-n", join(repoRoot, file)], {
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(await proc.exited).toBe(0);
    }
  });

  test("install.sh installs an executable habi shim offline, and uninstall.sh removes it while keeping user data unless --purge", async () => {
    const root = tempDir();
    const homeDir = join(root, "habi-home");
    const installDir = join(homeDir, "app");
    const binDir = join(root, "bin");
    const env = {
      ...process.env,
      HABI_HOME: homeDir,
      HABI_INSTALL_DIR: installDir,
      HABI_BIN_DIR: binDir,
      HABI_SOURCE_DIR: repoRoot,
      HABI_NO_INSTALL_BUN: "1",
    };

    const installProc = Bun.spawn(["bash", join(repoRoot, "install.sh")], {
      cwd: "/tmp",
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [installCode, installOut, installErr] = await Promise.all([
      installProc.exited,
      new Response(installProc.stdout).text(),
      new Response(installProc.stderr).text(),
    ]);
    expect(installCode, installErr).toBe(0);
    expect(installOut).toStartWith(`habi ${pkg.version}\nCopying…\n`);
    expect(installOut).toContain("\nInstalled.\n");
    expect(installOut).toMatch(/Agents found|No agents found/);
    expect(installOut).not.toContain("\x1b"); // not a terminal: plain lines
    expect(existsSync(join(homeDir, "update.log"))).toBe(false);
    expect(existsSync(join(binDir, "habi"))).toBe(true);
    // get_context's guides are imported from here.
    expect(
      existsSync(join(installDir, "skills/habi/references/tasks.md")),
    ).toBe(true);
    // habi update reinstalls to the same place.
    expect(readFileSync(join(binDir, "habi"), "utf8")).toContain(
      `export HABI_BIN_DIR="${binDir}"`,
    );

    // Run installed shim from /tmp
    const verProc = Bun.spawn([join(binDir, "habi"), "--version"], {
      cwd: "/tmp",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [verCode, verOut] = await Promise.all([
      verProc.exited,
      new Response(verProc.stdout).text(),
    ]);
    expect(verCode).toBe(0);
    expect(verOut).toBe(`habi v${pkg.version}\n`);

    const helpProc = Bun.spawn([join(binDir, "habi"), "--help"], {
      cwd: "/tmp",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [helpCode, helpOut] = await Promise.all([
      helpProc.exited,
      new Response(helpProc.stdout).text(),
    ]);
    expect(helpCode).toBe(0);
    expect(helpOut).toContain("habi doctor");

    // Its service is its own: uninstall stops that one, never the service of the user's habi.
    const statusProc = Bun.spawn([join(binDir, "habi"), "service", "status"], {
      cwd: "/tmp",
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await new Response(statusProc.stdout).text()).toContain(
      join(homeDir, "run", "default.sock"),
    );

    // Simulate user data in HABI_HOME; default uninstall keeps it
    const dbMarker = join(homeDir, "habi.db");
    writeFileSync(dbMarker, "fake-db");

    const uninstallProc = Bun.spawn(["bash", join(repoRoot, "uninstall.sh")], {
      cwd: "/tmp",
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await uninstallProc.exited).toBe(0);
    expect(existsSync(join(binDir, "habi"))).toBe(false);
    expect(existsSync(installDir)).toBe(false);
    expect(existsSync(dbMarker)).toBe(true);

    // --purge removes HABI_HOME too
    const purgeProc = Bun.spawn(
      ["bash", join(repoRoot, "uninstall.sh"), "--purge"],
      { cwd: "/tmp", env, stdout: "pipe", stderr: "pipe" },
    );
    expect(await purgeProc.exited).toBe(0);
    expect(existsSync(homeDir)).toBe(false);
  });

  test("a missing Bun is installed, without its output, and the user is told", async () => {
    const root = tempDir();
    const stubs = join(root, "stubs");
    const home = join(root, "home");
    mkdirSync(stubs);
    mkdirSync(home);
    // Stands in for bun.sh's installer: no download, "installs" a link to this Bun.
    writeFileSync(
      join(stubs, "curl"),
      `#!/bin/sh
echo 'echo "bun was installed"; mkdir -p "$HOME/.bun/bin"; ln -s "${process.execPath}" "$HOME/.bun/bin/bun"'
`,
      { mode: 0o755 },
    );
    const proc = Bun.spawn(["bash", join(repoRoot, "install.sh")], {
      cwd: "/tmp",
      env: {
        PATH: `${stubs}:/usr/bin:/bin`,
        HOME: home,
        HABI_SOURCE_DIR: repoRoot,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, out, err] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    expect(code, err).toBe(0);
    expect(out).toContain("Installing Bun, which runs Habi…");
    expect(out).toContain("Also installed Bun, in ~/.bun/bin/bun");
    expect(out + err).not.toContain("bun was installed");
    expect(out).toContain("\nInstalled.\n");
    expect(readFileSync(join(home, ".local/bin/habi"), "utf8")).toContain(
      `BUN_BIN="\${HABI_BUN_BIN:-${home}/.bun/bin/bun}"`,
    );
  });

  /** Updates habi 0.1.0 in a terminal of `cols` columns. `curl` is the shell code that stands in for it. */
  async function updateInTerminal(
    over: { cols?: number; curl?: string; env?: Record<string, string> },
    onText: (text: string, write: (keys: string) => void) => void = () => {},
  ) {
    const root = tempDir();
    const app = join(root, "home/app");
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, "package.json"), '{\n  "version": "0.1.0"\n}');
    mkdirSync(join(root, "stubs"));
    writeFileSync(
      join(root, "stubs/curl"),
      `#!/bin/sh\n${over.curl ?? "exit 1"}\n`,
      { mode: 0o755 },
    );
    let out = "";
    const decoder = new TextDecoder();
    const proc = Bun.spawn(["bash", join(repoRoot, "install.sh")], {
      cwd: "/tmp",
      env: {
        PATH: `${root}/stubs:${dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: root,
        TERM: "xterm-256color",
        LC_ALL: "en_US.UTF-8",
        HABI_HOME: join(root, "home"),
        HABI_BIN_DIR: join(root, "bin"),
        HABI_REF: "v9.9.9",
        ...over.env,
      },
      terminal: {
        cols: over.cols ?? 80,
        rows: 24,
        data(terminal, data) {
          out += decoder.decode(data, { stream: true });
          onText(out, (keys) => terminal.write(keys));
        },
      },
    });
    const code = await proc.exited;
    await Bun.sleep(50); // the last output
    proc.terminal?.close();
    const version = JSON.parse(
      readFileSync(join(app, "package.json"), "utf8"),
    ).version;
    const log = Bun.file(join(root, "home/update.log"));
    return {
      code,
      out,
      version,
      log: (await log.exists()) ? await log.text() : null,
      cursorBack: out.lastIndexOf("\x1b[?25h") > out.lastIndexOf("\x1b[?25l"),
    };
  }

  test("an update weaves the whole strip, and a small terminal gets a shorter one", async () => {
    for (const [cols, width] of [
      [80, 32],
      [24, 20],
    ] as const) {
      const run = await updateInTerminal({
        cols,
        env: { HABI_SOURCE_DIR: repoRoot },
      });
      expect(run.code, run.out).toBe(0);
      expect(run.out).toContain("0.1.0 → ");
      expect(run.out).toContain(`${"▚▞".repeat(width / 2)}\x1b`);
      expect(run.out).not.toContain("▚▞".repeat(width / 2 + 1));
      expect(run.out).toContain("Updated. Close and reopen any Habi window.");
      expect(run).toMatchObject({
        version: pkg.version,
        log: null,
        cursorBack: true,
      });
    }
  }, 20_000);

  test("a failed download, or a new habi that does not start, leaves the old one and its details in the log", async () => {
    const offline = await updateInTerminal({
      curl: 'echo "curl: no network" >&2; exit 6',
    });
    expect(offline).toMatchObject({
      code: 1,
      version: "0.1.0",
      log: "curl: no network\n",
      cursorBack: true,
    });
    expect(offline.out).toContain(
      "Could not download Habi. You still have 0.1.0.",
    );
    expect(offline.out).toContain("~/home/update.log");
    expect(offline.out).not.toContain("curl: no network");

    const source = tempDir();
    mkdirSync(join(source, "src"));
    mkdirSync(join(source, "skills"));
    mkdirSync(join(source, "node_modules"));
    writeFileSync(join(source, "package.json"), '{\n  "version": "9.9.9"\n}');
    writeFileSync(join(source, "src/index.tsx"), 'throw new Error("broken")');
    const broken = await updateInTerminal({ env: { HABI_SOURCE_DIR: source } });
    expect(broken).toMatchObject({ code: 1, version: "0.1.0" });
    expect(broken.log).toContain("broken");
  });

  test("Ctrl+C stops the installer, gives the cursor back, and leaves the old habi", async () => {
    let pressed = false;
    const run = await updateInTerminal({ curl: "sleep 20" }, (text, write) => {
      // A few frames in: bash loses a signal that comes while it is still starting the command.
      if (pressed || text.split("Downloading…").length < 6) return;
      pressed = true;
      write("\x03");
    });
    expect(run).toMatchObject({
      code: 130,
      version: "0.1.0",
      cursorBack: true,
    });
  });
});
