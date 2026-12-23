import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  antigravityAuth,
  antigravitySignInUrl,
  cliOnlyAuth,
} from "../../../src/agents/auth";
import { findProvider, providerRegistry } from "../../../src/agents/catalog";
import { which } from "../../../src/agents/install";
import { startingHost } from "../../../src/agents/mcp/habi-server";
import { createAntigravityAgent } from "../../../src/agents/providers/antigravity";
import { createGeminiAgent } from "../../../src/agents/providers/gemini";
import { createOpencodeAgent } from "../../../src/agents/providers/opencode";
import { createPiAgent } from "../../../src/agents/providers/pi";
import {
  antigravityModes,
  geminiModes,
  opencodeModes,
} from "../../../src/agents/transports/acp/map";
import type { Agent, AgentEvent } from "../../../src/agents/types";
import { createFakeAgent } from "../../fixtures/fake-agent";

const fakeAcp = `${import.meta.dir}/../../fixtures/fake-acp-agent.ts`;
const agents: Agent[] = [];
afterEach(async () => {
  await Promise.all(agents.splice(0).map((a) => a.dispose()));
});

const runTurn = async (
  agent: Agent,
  text: string,
  opts: Partial<Parameters<Agent["prompt"]>[0]> = {},
) => {
  const events: AgentEvent[] = [];
  await agent.prompt(
    {
      threadId: "t1",
      cwd: process.cwd(),
      text,
      permission: "supervised",
      plan: false,
      ...opts,
    },
    (e) => events.push(e),
  );
  return events;
};
const said = (events: AgentEvent[]) =>
  events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");

describe("Phase 3 provider registry entries", () => {
  test("registers Antigravity, Pi, and Gemini CLI alongside Claude Code and Codex", () => {
    expect(providerRegistry.map((p) => p.id)).toEqual([
      "claude",
      "codex",
      "antigravity",
      "pi",
      "gemini",
      "opencode",
    ]);
    expect(findProvider("antigravity")).toMatchObject({
      binary: "agy",
      phase: 3,
      supportsInstances: false,
    });
    expect(findProvider("pi")).toMatchObject({
      binary: "pi",
      phase: 3,
      supportsInstances: false,
    });
    expect(findProvider("gemini")).toMatchObject({
      binary: "gemini",
      phase: 3,
      supportsInstances: false,
    });
  });
});

describe("Antigravity provider (SPEC-phase3 step 14)", () => {
  test("antigravitySignInUrl filters to Google / Antigravity HTTPS links", () => {
    expect(
      antigravitySignInUrl(
        "Open https://accounts.google.com/o/oauth2/auth?x=1.",
      ),
    ).toBe("https://accounts.google.com/o/oauth2/auth?x=1");
    expect(antigravitySignInUrl("https://antigravity.google/auth")).toBe(
      "https://antigravity.google/auth",
    );
    expect(
      antigravitySignInUrl("https://evil.example.com/auth"),
    ).toBeUndefined();
  });

  test("antigravityAuth checks `agy --version` and `agy login --status` exit code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "habi-agy-auth-"));
    const flag = join(dir, "signed-in");
    const script = join(dir, "fake-agy.ts");
    writeFileSync(
      script,
      `
import { existsSync, writeFileSync, rmSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("agy 1.5.32"); process.exit(0); }
if (args[0] === "login" && args[1] === "--status") { process.exit(existsSync(${JSON.stringify(flag)}) ? 0 : 1); }
if (args[0] === "login") { console.log("Visit https://accounts.google.com/signin"); writeFileSync(${JSON.stringify(flag)}, "1"); process.exit(0); }
if (args[0] === "logout") { rmSync(${JSON.stringify(flag)}, { force: true }); process.exit(0); }
`,
    );
    const auth = antigravityAuth({ command: [process.execPath, script] });
    expect(await auth.status()).toEqual({
      installed: true,
      version: "agy 1.5.32",
      signedIn: false,
      method: undefined,
    });

    const links: string[] = [];
    await auth.signIn("browser", { link: (u) => links.push(u) });
    expect(links).toEqual(["https://accounts.google.com/signin"]);
    expect(await auth.status()).toEqual({
      installed: true,
      version: "agy 1.5.32",
      signedIn: true,
      method: "Google account",
    });

    await auth.signOut();
    expect((await auth.status()).signedIn).toBe(false);
  });

  test("uses Antigravity modes and local HTTP MCP for delegate_task", async () => {
    const host = startingHost(() => [
      createFakeAgent({ id: "claude", label: "Claude Code" }),
    ]);
    const agent = createAntigravityAgent(host, {
      command: [process.execPath, fakeAcp],
      env: {
        FAKE_MODES: [...Object.values(antigravityModes), "plan"].join(","),
      },
    });
    agents.push(agent);
    expect(agent.permissions).toEqual(["supervised", "auto-edits", "auto"]);
    expect(agent.planMode).toBe(true);
    expect(
      said(
        await runTurn(agent, "mode?", {
          permission: "auto-edits",
          tools: true,
        }),
      ),
    ).toBe("accept-edits");
    expect(
      said(await runTurn(agent, "mode?", { plan: true, tools: true })),
    ).toBe("plan");
    expect(
      said(await runTurn(agent, "http-tools?", { tools: true })),
    ).toContain("Claude Code");
  });
});

describe("Pi provider (SPEC-phase3 step 15, decisions D2 & D3)", () => {
  test("has empty permissions, no planMode, never calls session/set_mode, and declares no MCP servers", async () => {
    const agent = createPiAgent({
      command: [process.execPath, fakeAcp],
      env: { FAKE_NO_MODES: "1" },
    });
    agents.push(agent);
    expect(agent.permissions).toEqual([]);
    expect(agent.planMode).toBe(false);
    expect(said(await runTurn(agent, "ping"))).toBe("pong");
    expect(said(await runTurn(agent, "http-tools?", { tools: true }))).toBe(
      "no http habi server",
    );
  });

  test("is ready only with both pi and pi-acp, and sees them arrive on PATH later", async () => {
    const path = process.env.PATH;
    const dir = mkdtempSync(join(tmpdir(), "habi-pi-path-"));
    const add = (name: string) =>
      writeFileSync(join(dir, name), "#!/bin/sh\necho 1.11.0\n", {
        mode: 0o755,
      });
    try {
      process.env.PATH = dir; // only stand-ins: no installed program can be found
      const agent = createPiAgent(); // made before either exists, as in a running service
      agents.push(agent);
      expect(await agent.auth!.status()).toMatchObject({ installed: false });
      add("pi-acp"); // the adapter alone
      expect(await agent.auth!.status()).toMatchObject({ installed: false });
      rmSync(join(dir, "pi-acp"));
      add("pi"); // pi alone
      expect(await agent.auth!.status()).toMatchObject({
        installed: false,
        error: expect.stringContaining("npm install -g pi-acp"),
      });
      add("pi-acp");
      expect(await agent.auth!.status()).toMatchObject({
        installed: true,
        version: "1.11.0",
      });
    } finally {
      process.env.PATH = path;
    }
  });

  test("cliOnlyAuth checks binary and optional extra check", async () => {
    const dir = mkdtempSync(join(tmpdir(), "habi-pi-auth-"));
    const script = join(dir, "fake-pi.ts");
    writeFileSync(script, 'console.log("pi 1.10.0");');
    const missingExtra = cliOnlyAuth({
      cli: { command: [process.execPath, script] },
      extraCheck: () => false,
      missingExtraError: "pi-acp missing",
      signInHint: "run pi",
    });
    expect(await missingExtra.status()).toMatchObject({
      installed: false,
      error: "pi-acp missing",
    });

    const ok = cliOnlyAuth({
      cli: { command: [process.execPath, script] },
      extraCheck: () => true,
      signInHint: "run pi",
    });
    expect(await ok.status()).toMatchObject({
      installed: true,
      version: "pi 1.10.0",
    });
  });
});

describe("the CLI is looked up when its process starts, not when the service made the agent", () => {
  // WARN: PATH has only stand-ins, one for each program the agent looks up, so no install folder (path hint) is searched
  // and the user's real CLI can never run. Checked before and after each turn.
  test.each([
    ["agy", () => createAntigravityAgent()],
    ["gemini", () => createGeminiAgent()],
    ["opencode", () => createOpencodeAgent()],
    ["pi-acp", () => createPiAgent()],
  ] as const)("%s, moved to another folder on PATH", async (name, create) => {
    const { PATH } = process.env;
    const home = mkdtempSync(join(tmpdir(), "habi-start-"));
    const install = (dir: string) => {
      mkdirSync(join(home, dir));
      if (name === "pi-acp")
        writeFileSync(join(home, dir, "pi"), "#!/bin/sh\nexit 1\n", {
          mode: 0o755,
        });
      writeFileSync(
        join(home, dir, name),
        `#!/bin/sh\n${name === "pi-acp" ? "export FAKE_NO_MODES=1" : `export FAKE_MODES=${Object.values(opencodeModes)},default,plan`}\nexec "${process.execPath}" "${fakeAcp}"\n`,
        { mode: 0o755 },
      );
    };
    const turn = async (agent: Agent) => {
      expect(which(name)).toStartWith(home);
      if (name === "pi-acp") expect(which("pi")).toStartWith(home);
      const reply = said(await runTurn(agent, "ping"));
      expect(process.env.PATH).toBe(`${home}/a:${home}/b`); // no hint was used
      return reply;
    };
    try {
      process.env.PATH = `${home}/a:${home}/b`;
      install("a");
      expect(which(name)).toBe(join(home, "a", name));
      const agent = create();
      agents.push(agent);
      expect(await turn(agent)).toBe("pong");
      install("b");
      rmSync(join(home, "a"), { recursive: true });
      await agent.restart!();
      expect(await turn(agent)).toBe("pong");
    } finally {
      process.env.PATH = PATH;
    }
  });
});

describe("Gemini CLI provider (SPEC-phase3 step 16, decision D7)", () => {
  test("uses Gemini modes, legacy models + session/set_model, session/load reopen fallback, and HTTP MCP", async () => {
    const host = startingHost(() => [
      createFakeAgent({ id: "codex", label: "Codex" }),
    ]);
    const agent = createGeminiAgent(host, {
      command: [process.execPath, fakeAcp],
      env: {
        FAKE_MODES: [...Object.values(geminiModes), "plan"].join(","),
        FAKE_NO_RESUME: "1",
        FAKE_LEGACY_MODELS: "1",
      },
    });
    agents.push(agent);
    expect(agent.permissions).toEqual(["supervised", "auto-edits", "full"]);
    expect(agent.planMode).toBe(true);

    // Reopens a saved session via session/load when resume is not supported
    const reopened = await runTurn(agent, "session?", {
      sessionId: "saved-gemini-1",
      tools: true,
    });
    expect(said(reopened)).toBe("saved-gemini-1");
    expect(reopened.some((e) => e.type === "notice")).toBe(false);

    // Legacy models listed and switched via session/set_model
    expect(agent.models).toEqual([
      { id: "legacy-a", name: "Legacy A" },
      { id: "legacy-b", name: "Legacy B" },
    ]);
    expect(
      said(await runTurn(agent, "model?", { model: "legacy-b", tools: true })),
    ).toBe("legacy-b");

    // Gemini mode ids mapped accurately
    expect(
      said(
        await runTurn(agent, "mode?", {
          permission: "auto-edits",
          tools: true,
        }),
      ),
    ).toBe("autoEdit");
    expect(
      said(await runTurn(agent, "mode?", { permission: "full", tools: true })),
    ).toBe("yolo");

    // HTTP MCP works with bearer auth
    expect(
      said(await runTurn(agent, "http-tools?", { tools: true })),
    ).toContain("Codex");
  });
});
