import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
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
    expect(installOut).toContain("Installed habi ");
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

  test("installing Bun prints its progress on stderr, so only the bun path is captured", async () => {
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
    expect(err).toContain("Bun not found. Installing Bun");
    expect(out).toContain(`Using Bun: ${Bun.version} (${home}/.bun/bin/bun)`);
    expect(out).toContain("Installed habi ");
    expect(readFileSync(join(home, ".local/bin/habi"), "utf8")).toContain(
      `BUN_BIN="\${HABI_BUN_BIN:-${home}/.bun/bin/bun}"`,
    );
  });
});
