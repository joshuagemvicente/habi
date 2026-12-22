import { testRender } from "@opentui/react/test-utils";
import { describe, expect, test } from "bun:test";
import {
  installSpecs,
  type InstallMethod,
  type InstallRunner,
} from "../../src/agents/install";
import {
  InstallAgentDialog,
  type InstallAgentDialogProps,
} from "../../src/dialogs/InstallAgentDialog";

const testMethods: readonly InstallMethod[] = [
  {
    id: "m1",
    label: "Official installer (Recommended)",
    command: "curl -fsSL https://claude.ai/install.sh | bash",
    args: ["echo", "one"],
  },
  {
    id: "m2",
    label: "npm",
    command: "npm install -g @anthropic-ai/claude-code",
    args: ["echo", "two"],
  },
];

async function open(extra: Partial<InstallAgentDialogProps> = {}) {
  const log: string[] = [];
  const props: InstallAgentDialogProps = {
    spec: installSpecs.claude!,
    methods: testMethods,
    run: async (m, opts) => {
      log.push(`run ${m.id}`);
      opts?.onOutput?.("Downloading...");
      opts?.onOutput?.("Installed!");
      return { ok: true, code: 0, output: "Downloading...\nInstalled!" };
    },
    checkBinary: () => ({ installed: true, path: "/usr/local/bin/claude" }),
    openUrl: (url) => log.push(`open ${url}`),
    onInstalled: async () => void log.push("installed"),
    onContinue: () => log.push("continue"),
    onClose: () => log.push("close"),
    width: 100,
    ...extra,
  };
  const ui = await testRender(<InstallAgentDialog {...props} />, {
    width: 100,
    height: 30,
  });
  const frame = async () => (
    await Bun.sleep(30),
    await ui.renderOnce(),
    ui.captureCharFrame()
  );
  return { ...ui, frame, log };
}

describe("InstallAgentDialog", () => {
  test("shows command preview and docs URL before running; ↑↓ switches method; d opens docs; Enter confirms", async () => {
    const ui = await open();
    let frame = await ui.frame();
    expect(frame).toContain("Install Claude Code");
    expect(frame).toContain("curl -fsSL https://claude.ai/install.sh | bash");
    expect(frame).toContain("https://code.claude.com/docs");
    expect(ui.log).toEqual([]); // never runs without confirmation

    ui.mockInput.pressKey("d");
    await ui.frame();
    expect(ui.log).toEqual(["open https://code.claude.com/docs"]);

    ui.mockInput.pressArrow("down");
    frame = await ui.frame();
    expect(frame).toContain("npm install -g @anthropic-ai/claude-code");

    ui.mockInput.pressEnter();
    frame = await ui.frame();
    expect(frame).toContain("Claude Code installed (/usr/local/bin/claude)");
    expect(ui.log).toEqual([
      "open https://code.claude.com/docs",
      "run m2",
      "installed",
    ]);

    ui.mockInput.pressEnter();
    await ui.frame();
    expect(ui.log).toContain("continue");
    ui.renderer.destroy();
  });

  test("shows PATH hint when newly installed binary was found outside PATH", async () => {
    const ui = await open({
      checkBinary: () => ({
        installed: true,
        path: "/Users/me/.local/bin/claude",
        addedToPath: "/Users/me/.local/bin",
      }),
    });
    await ui.frame();
    ui.mockInput.pressEnter();
    const frame = await ui.frame();
    expect(frame).toContain(
      "Added /Users/me/.local/bin to PATH for this session",
    );
    ui.renderer.destroy();
  });

  test("Pi without its adapter is not done: Enter goes to the adapter's own command, which also asks first", async () => {
    let checks = 0;
    const adapter: InstallMethod = {
      id: "adapter",
      label: "npm: pi-acp adapter",
      command: "npm install -g pi-acp",
      args: ["true"],
    };
    const ui = await open({
      spec: installSpecs.pi!,
      methods: undefined,
      availableMethods: () => (checks ? [adapter] : [testMethods[0]!]),
      checkBinary: () =>
        checks++
          ? { installed: true, path: "/bin/pi" }
          : { installed: false, path: "/bin/pi", missing: "pi-acp" },
    });
    await ui.frame();
    ui.mockInput.pressEnter();
    let frame = await ui.frame();
    expect(frame).toContain("Pi is installed, but it also needs pi-acp.");
    expect(frame).toContain("Enter next step");
    expect(ui.log).toEqual(["run m1"]); // not reported as installed

    ui.mockInput.pressEnter();
    frame = await ui.frame();
    expect(frame).toContain("npm install -g pi-acp");
    expect(ui.log).toEqual(["run m1"]);

    ui.mockInput.pressEnter();
    frame = await ui.frame();
    expect(frame).toContain("Pi installed (/bin/pi)");
    expect(ui.log).toEqual(["run m1", "run adapter", "installed"]);
    ui.renderer.destroy();
  });

  test("a method whose package manager is missing says so before it runs", async () => {
    const ui = await open({
      methods: [{ ...testMethods[1]!, requires: "no-such-npm" }],
    });
    expect(await ui.frame()).toContain("no-such-npm was not found on PATH");
    ui.renderer.destroy();
  });

  test("Esc during install cancels it and keeps dialog open", async () => {
    const runner: InstallRunner = async (_m, opts) =>
      new Promise((resolve) => {
        opts?.onOutput?.("Working...");
        opts?.signal?.addEventListener("abort", () =>
          resolve({ ok: false, code: -1, output: "", aborted: true }),
        );
      });
    const ui = await open({ run: runner });
    await ui.frame();
    ui.mockInput.pressEnter();
    let frame = await ui.frame();
    expect(frame).toContain("Installing Claude Code");
    expect(frame).toContain("Working...");

    ui.mockInput.pressEscape();
    frame = await ui.frame();
    expect(frame).toContain("Install cancelled.");
    expect(ui.log).not.toContain("close");
    ui.renderer.destroy();
  });

  test("failed install displays exit code and retries on Enter", async () => {
    let attempt = 0;
    const ui = await open({
      run: async (_m, opts) => {
        attempt++;
        if (attempt === 1) {
          opts?.onOutput?.("network error");
          return { ok: false, code: 1, output: "network error" };
        }
        return { ok: true, code: 0, output: "ok" };
      },
    });
    await ui.frame();
    ui.mockInput.pressEnter();
    let frame = await ui.frame();
    expect(frame).toContain("Install failed (exit 1).");
    expect(frame).toContain("network error");

    ui.mockInput.pressEnter();
    frame = await ui.frame();
    expect(frame).toContain("Claude Code installed");
    expect(attempt).toBe(2);
    ui.renderer.destroy();
  });

  test("planned harness shows upcoming release banner with ACP info", async () => {
    const ui = await open({
      spec: installSpecs.antigravity!,
      planned: true,
      methods: installSpecs.antigravity!.methods.slice(0, 1),
    });
    const frame = await ui.frame();
    expect(frame).toContain("Install Antigravity");
    expect(frame).toContain("agy acp");
    expect(frame).toContain("planned for an upcoming habi release");
    expect(frame).toContain("https://antigravity.google/docs/cli/overview");
    ui.renderer.destroy();
  });
});
