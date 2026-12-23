import { afterEach, describe, expect, test } from "bun:test";
import { startingHost } from "../../../src/agents/mcp/habi-server";
import {
  createOpencodeAgent,
  opencodeProvider,
} from "../../../src/agents/providers/opencode";
import {
  opencodeAgents,
  opencodeConfig,
} from "../../../src/agents/providers/opencode/acp";
import { opencodeModes } from "../../../src/agents/transports/acp/map";
import type { Agent, AgentEvent } from "../../../src/agents/types";
import { createFakeAgent } from "../../fixtures/fake-agent";

const fakeAcp = `${import.meta.dir}/../../fixtures/fake-acp-agent.ts`;
const agents: Agent[] = [];
afterEach(async () => {
  await Promise.all(agents.splice(0).map((a) => a.dispose()));
});

const spawn = () => {
  const agent = createOpencodeAgent(
    startingHost(() => [createFakeAgent({ id: "codex", label: "Codex" })]),
    {
      command: [process.execPath, fakeAcp],
      env: {
        FAKE_MODES: [...Object.values(opencodeModes), "plan"].join(","),
        FAKE_MODEL_EFFORTS: "1",
      },
    },
  );
  agents.push(agent);
  return agent;
};
const runTurn = async (
  agent: Agent,
  text: string,
  opts: Partial<Parameters<Agent["prompt"]>[0]> = {},
  onEvent: (e: AgentEvent) => void = () => {},
) => {
  const events: AgentEvent[] = [];
  await agent.prompt(
    {
      threadId: "t1",
      cwd: process.cwd(),
      text,
      permission: "supervised",
      plan: false,
      tools: true,
      ...opts,
    },
    (e) => (events.push(e), onEvent(e)),
  );
  return events;
};
const said = (events: AgentEvent[]) =>
  events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");

/** OpenCode's rule evaluation: whole-value wildcards, the last match wins (opencode.ai/docs/permissions). */
const effect = (agent: string, action: string, resource = "x") =>
  opencodeAgents[agent]!.permissions.findLast(
    (r) =>
      new Bun.Glob(r.action).match(action) &&
      (r.resource === "*" || r.resource === resource),
  )?.effect;

describe("OpenCode provider", () => {
  test("runs `opencode acp`, with the shared install spec", () => {
    expect(opencodeProvider).toMatchObject({
      binary: "opencode",
      supportsInstances: false,
      install: { id: "opencode", acpCommand: "opencode acp" },
    });
  });

  test("each habi mode is an OpenCode agent; plan mode wins", async () => {
    const agent = spawn();
    expect(agent.permissions).toEqual(["supervised", "auto-edits", "full"]);
    expect(agent.planMode).toBe(true);
    const mode = async (opts: Parameters<typeof runTurn>[2]) =>
      said(await runTurn(agent, "mode?", opts));
    expect(await mode({})).toBe("habi-supervised");
    expect(await mode({ permission: "auto-edits" })).toBe("habi-auto-edits");
    expect(await mode({ permission: "full" })).toBe("build");
    expect(await mode({ permission: "full", plan: true })).toBe("plan");
  });

  test("the agents' rules match what the modes promise", () => {
    for (const id of ["habi-supervised", "habi-auto-edits", "plan"]) {
      for (const action of [
        "shell",
        "webfetch",
        "external_directory",
        "habi_delegate_task",
      ])
        expect([id, action, effect(id, action)]).toEqual([id, action, "ask"]);
      // Each of these would run work under another agent's rules, or unasked.
      for (const action of [
        "subagent",
        "execute",
        "automation_create",
        "opencode_session_create",
        "opencode_worktree_create",
      ])
        expect([id, action, effect(id, action)]).toEqual([id, action, "deny"]);
      expect(effect(id, "read")).toBeUndefined(); // OpenCode's and the user's own rules
    }
    expect(effect("habi-supervised", "edit")).toBe("ask");
    expect(effect("habi-auto-edits", "edit")).toBeUndefined();
    expect(effect("plan", "edit")).toBe("deny");
    expect(effect("build", "shell")).toBeUndefined();
  });

  test("the config keeps the user's own OPENCODE_CONFIG_CONTENT, except habi's agents", () => {
    const config = JSON.parse(
      opencodeConfig(`{
        // JSONC, as OpenCode reads it
        "model": "a/b",
        "agents": { "mine": { "mode": "primary" }, "habi-supervised": { "permissions": [] } },
      }`),
    );
    expect(config.model).toBe("a/b");
    expect(config.agents).toEqual({
      mine: { mode: "primary" },
      ...opencodeAgents,
    });
    for (const own of [undefined, "", "{ broken"])
      expect(JSON.parse(opencodeConfig(own))).toEqual({
        agents: opencodeAgents,
      });
  });

  test("built-in agent config survives and habi rules follow user permissions", () => {
    const ownRules = [{ action: "shell", resource: "*", effect: "deny" }];
    const agents = {
      build: {
        model: "a/build",
        prompt: "Custom build",
        permissions: ownRules,
      },
      plan: { model: "a/plan", prompt: "Custom plan", permissions: ownRules },
      "habi-supervised": { permissions: ownRules },
      "habi-auto-edits": { permissions: "invalid" },
    };
    const config = JSON.parse(opencodeConfig(JSON.stringify({ agents })));
    for (const name of ["build", "plan"] as const) {
      expect(config.agents[name]).toMatchObject({
        model: agents[name].model,
        prompt: agents[name].prompt,
      });
      expect(config.agents[name].permissions).toEqual([
        ...ownRules,
        ...opencodeAgents[name]!.permissions,
      ]);
    }
    expect(config.agents["habi-supervised"].permissions).toEqual([
      ...ownRules,
      ...opencodeAgents["habi-supervised"]!.permissions,
    ]);
    expect(config.agents["habi-auto-edits"].permissions).toEqual(
      opencodeAgents["habi-auto-edits"]!.permissions,
    );
  });

  test("the effort levels follow the model, and one the model lacks is reported", async () => {
    const agent = spawn();
    const ids = () => agent.efforts?.map((e) => e.id);
    await runTurn(agent, "ping", { model: "fake-a", effort: "high" });
    expect(ids()).toEqual(["default", "low", "high"]);

    const lacking = await runTurn(agent, "ping", {
      model: "fake-b",
      effort: "high",
    });
    expect(ids()).toEqual(["default", "max"]);
    expect(lacking).toContainEqual({
      type: "notice",
      text: "The agent does not offer the effort high; this turn uses default.",
    });

    const offered = await runTurn(agent, "ping", {
      model: "fake-b",
      effort: "max",
    });
    expect(offered.some((e) => e.type === "notice")).toBe(false);
  });

  test("resumes a saved session, hands a conversation over to a new one, and cancels", async () => {
    const agent = spawn();
    const resumed = await runTurn(agent, "session?", { sessionId: "ses_old" });
    expect(said(resumed)).toBe("ses_old");
    expect(resumed.some((e) => e.type === "notice")).toBe(false);

    const handoff = await runTurn(agent, "context?", {
      threadId: "t2",
      context: "the last part",
      fullContext: "the whole history",
    });
    expect(said(handoff)).toBe("2 text blocks; first: the whole history");
    expect(handoff.some((e) => e.type === "context-sent")).toBe(true);

    const cancelled = await runTurn(
      agent,
      "wait",
      { threadId: "t3" },
      (e) => e.type === "session" && agent.cancel("t3"),
    );
    expect(cancelled.at(-1)).toEqual({ type: "done", reason: "cancelled" });
  });

  test("offers habi's tools over HTTP MCP, only to a thread with tools", async () => {
    const agent = spawn();
    expect(said(await runTurn(agent, "http-tools?"))).toContain("Codex");
    expect(
      said(
        await runTurn(agent, "http-tools?", { threadId: "t2", tools: false }),
      ),
    ).toBe("no http habi server");
  });

  test("sign-in is OpenCode's own screens; without a terminal, the hint", async () => {
    const { auth } = spawn();
    expect(auth!.methods.map((m) => [m.id, m.kind])).toEqual([
      ["login", "terminal"],
      ["switch", "terminal"],
    ]);
    expect(auth!.signIn("login", { link: () => {} })).rejects.toThrow(
      "opencode auth login",
    );
  });
});
