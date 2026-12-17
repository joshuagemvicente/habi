// A fake ACP agent on stdio, for tests and for checking scripts/probe-claude.ts without a real `claude`.
// It answers like claude-agent-acp in shape only: a "pong" reply, and an approval before "touch probe.txt".
import { agent, ndJsonStream, PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";
import { Readable, Writable } from "node:stream";

const modes = ["default", "acceptEdits", "plan", "auto"].map((id) => ({ id, name: id }));
const cancels = new Map<string, () => void>();
let currentModeId = "auto"; // a new claude-agent-acp session can start in auto (session-mode.js)

const app = agent()
  .onRequest("initialize", () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: {}, authMethods: [] }))
  .onRequest("session/new", () => ({ sessionId: crypto.randomUUID(), modes: { currentModeId, availableModes: modes } }))
  .onRequest("session/set_mode", ({ params }) => {
    if (!modes.some((m) => m.id === params.modeId)) throw RequestError.invalidParams(undefined, `no mode ${params.modeId}`);
    currentModeId = params.modeId;
    return {};
  })
  .onNotification("session/cancel", ({ params }) => cancels.get(params.sessionId)?.())
  .onRequest("session/prompt", async ({ params, client }) => {
    const { sessionId } = params;
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("");
    const cancelled = new Promise<"cancelled">((resolve) => cancels.set(sessionId, () => resolve("cancelled")));
    const say = (t: string) =>
      client.notify("session/update", { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } } });
    if (!text.includes("touch")) {
      await say("pong");
      return { stopReason: "end_turn" };
    }
    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "tool_call", toolCallId: "c1", title: "touch probe.txt", kind: "execute", status: "pending" },
    });
    const answer = client.request("session/request_permission", {
      sessionId,
      toolCall: { toolCallId: "c1", title: "touch probe.txt", kind: "execute", status: "pending" },
      options: [
        { optionId: "allow-once", name: "Yes", kind: "allow_once" },
        { optionId: "reject", name: "No", kind: "reject_once" },
      ],
    });
    const outcome = await Promise.race([answer, cancelled]);
    if (outcome === "cancelled" || outcome.outcome.outcome === "cancelled") return { stopReason: "cancelled" };
    const allowed = outcome.outcome.optionId === "allow-once";
    await client.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "tool_call_update", toolCallId: "c1", status: allowed ? "completed" : "failed" },
    });
    await say(allowed ? "hi" : "I did not run it.");
    return { stopReason: "end_turn" };
  });

const connection = app.connect(
  ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>) // NOTE: node:stream/web and global stream types differ,
);
await connection.closed; // the client closed stdin
process.exit(0);
