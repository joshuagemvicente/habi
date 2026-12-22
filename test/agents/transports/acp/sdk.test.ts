// Phase 2, step 1: the ACP SDK client API that habi uses (docs/SPEC-phase2.md, section 2). acp.ts's own tests: acp-map.test.ts.
import { expect, test } from "bun:test";
import {
  agent,
  client,
  ndJsonStream,
  PROTOCOL_VERSION,
  type SessionNotification,
} from "@agentclientprotocol/sdk/unstable"; // the entry point acp.ts and acp-agent.ts import

/** Two in-memory byte pipes, joined as stdio is: the client writes what the agent reads, and back. */
function pipes() {
  const toAgent = new TransformStream<Uint8Array, Uint8Array>();
  const toClient = new TransformStream<Uint8Array, Uint8Array>();
  return {
    clientSide: ndJsonStream(toAgent.writable, toClient.readable),
    agentSide: ndJsonStream(toClient.writable, toAgent.readable),
  };
}

test("initialize over newline-delimited JSON, as on the adapter's stdio", async () => {
  const { clientSide, agentSide } = pipes();
  const fake = agent().onRequest("initialize", ({ params }) => ({
    protocolVersion: params.protocolVersion,
    agentCapabilities: {},
    authMethods: [],
  }));
  fake.connect(agentSide);
  const connection = client().connect(clientSide);
  const reply = await connection.agent.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
  });
  expect(PROTOCOL_VERSION).toBe(1);
  expect(reply.protocolVersion).toBe(1);
  connection.close();
});

test("a prompt: the client gets session/update and answers session/request_permission", async () => {
  const { clientSide, agentSide } = pipes();
  const fake = agent()
    .onRequest("initialize", () => ({
      protocolVersion: PROTOCOL_VERSION,
      agentCapabilities: {},
      authMethods: [],
    }))
    .onRequest("session/new", () => ({ sessionId: "s1" }))
    .onRequest("session/prompt", async ({ params, client: toClient }) => {
      await toClient.notify("session/update", {
        sessionId: params.sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "pong" },
        },
      });
      const answer = await toClient.request("session/request_permission", {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: "c1",
          title: "echo hi",
          kind: "execute",
          status: "pending",
        },
        options: [
          { optionId: "allow-once", name: "Yes", kind: "allow_once" },
          { optionId: "reject", name: "No", kind: "reject_once" },
        ],
      });
      const allowed =
        answer.outcome.outcome === "selected" &&
        answer.outcome.optionId === "allow-once";
      return { stopReason: allowed ? "end_turn" : "refusal" };
    });
  fake.connect(agentSide);

  const updates: SessionNotification[] = [];
  const connection = client()
    .onNotification("session/update", ({ params }) => void updates.push(params))
    .onRequest("session/request_permission", ({ params }) => ({
      outcome: { outcome: "selected", optionId: params.options[0]!.optionId },
    }))
    .connect(clientSide);

  await connection.agent.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
  });
  const { sessionId } = await connection.agent.request("session/new", {
    cwd: "/tmp",
    mcpServers: [],
  });
  const done = await connection.agent.request("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "ping" }],
  });
  expect(done.stopReason).toBe("end_turn");
  expect(updates.map((u) => u.update)).toEqual([
    {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "pong" },
    },
  ]);
  connection.close();
  await connection.closed;
});
