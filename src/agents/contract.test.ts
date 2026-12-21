// Shared Agent seam contract tests: every transport (Mock, ACP, and future native SDK adapters)
// must satisfy the exact same Agent interface invariants.
import { afterEach, describe, expect, test } from "bun:test";
import { createMockAgent } from "./mock";
import { createAcpAgent } from "./transports/acp/client";
import type { Agent, AgentEvent } from "./types";

const fakeAcp = `${import.meta.dir}/transports/acp/fixtures/fake-acp-agent.ts`;

const factories: { name: string; create: () => Agent }[] = [
  { name: "mock", create: () => createMockAgent({ tickMs: 1 }) },
  {
    name: "acp (fake-acp-agent)",
    create: () =>
      createAcpAgent({
        id: "claude",
        label: "Fake ACP",
        command: [process.execPath, fakeAcp],
        permissions: ["supervised"],
        planMode: true,
      }),
  },
];

for (const { name, create } of factories) {
  describe(`Agent contract: ${name}`, () => {
    const live: Agent[] = [];
    const spawn = () => {
      const a = create();
      live.push(a);
      return a;
    };
    afterEach(async () => {
      await Promise.all(live.splice(0).map((a) => a.dispose()));
    });

    test("prompt emits text deltas and terminates cleanly with done(end)", async () => {
      const agent = spawn();
      const events: AgentEvent[] = [];
      await agent.prompt(
        { threadId: "contract-1", cwd: "/tmp", text: "hello", permission: "supervised", plan: false },
        (e) => events.push(e),
      );
      expect(events.some((e) => e.type === "text" && e.delta.length > 0)).toBe(true);
      expect(events.at(-1)).toEqual({ type: "done", reason: "end" });
    });

    test("cancel stops a running turn with done(cancelled)", async () => {
      const agent = spawn();
      const events: AgentEvent[] = [];
      const turn = agent.prompt(
        { threadId: "contract-2", cwd: "/tmp", text: name === "mock" ? "demo" : "wait", permission: "supervised", plan: false },
        (e) => {
          events.push(e);
          if (e.type === "session" || e.type === "text" || e.type === "thought" || e.type === "tool-call") agent.cancel("contract-2");
        },
      );
      await turn;
      expect(events.at(-1)).toEqual({ type: "done", reason: "cancelled" });
    });

    test("forget and dispose never throw", async () => {
      const agent = spawn();
      agent.forget("unknown-thread");
      await agent.dispose();
    });
  });
}
