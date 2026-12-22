import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeAgent } from "../../src/agents/providers/claude";
import { instanceSetup } from "../../src/agents/instance";

test("an instance's config folder goes in CLAUDE_CONFIG_DIR or CODEX_HOME (~ expanded), with its own env", () => {
  const claude = instanceSetup("claude", {
    id: "claude_work",
    agent: "claude",
    name: "Work",
    configDir: "~/.claude_work",
    env: { ANTHROPIC_BASE_URL: "https://gw" },
  });
  expect(claude.env).toEqual({
    CLAUDE_CONFIG_DIR: join(homedir(), ".claude_work"),
    ANTHROPIC_BASE_URL: "https://gw",
  });
  expect(
    instanceSetup("codex", {
      id: "codex_b",
      agent: "codex",
      name: "B",
      configDir: "/x/codex",
    }).env,
  ).toEqual({ CODEX_HOME: "/x/codex" });
  expect(instanceSetup("claude").env).toEqual({}); // the built-in agent: the default folder
  expect(
    instanceSetup("claude", {
      id: "c",
      agent: "claude",
      name: "C",
      binary: "/no/such/claude",
    }).binary,
  ).toBe("/no/such/claude");
});

test("a Claude instance: its id, its name, and a sign-in CLI that runs its binary with its config folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "habi-instance-"));
  const binary = join(dir, "claude");
  writeFileSync(
    binary,
    `#!/bin/sh\nexec "${process.execPath}" "${import.meta.dir}/../fixtures/fake-claude-cli.ts" "$@"\n`,
  );
  chmodSync(binary, 0o755);
  writeFileSync(
    join(dir, "fake-auth.json"),
    JSON.stringify({
      loggedIn: true,
      authMethod: "claude.ai",
      email: "work@example.com",
    }),
  );
  const keys = new Map<string, string>();
  const store = {
    get: async (o: { name: string }) => keys.get(o.name) ?? null,
    set: async (o: { name: string; value: string }) =>
      void keys.set(o.name, o.value),
    delete: async (o: { name: string }) => keys.delete(o.name),
  };
  const agent = createClaudeAgent([], store, {
    id: "claude_work",
    agent: "claude",
    name: "Claude Work",
    configDir: dir,
    binary,
  });
  await agent.apiKey!.save("sk-work");
  expect([...keys.keys()]).toEqual(["claude_work-api-key"]); // its own key, not the built-in agent's
  expect([agent.id, agent.label]).toEqual(["claude_work", "Claude Work"]);
  const status = await agent.auth!.status();
  expect(status.signedIn).toBe(true);
  expect(status.user).toBe("work@example.com");
  await agent.dispose();
});
