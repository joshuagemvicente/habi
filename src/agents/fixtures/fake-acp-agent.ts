// A fake ACP agent on stdio, for tests and for checking scripts/probe-claude.ts without a real `claude`.
// It answers like claude-agent-acp in shape only: a "pong" reply, and an approval before "touch probe.txt".
// Test prompts: "updates" (one of each update kind), "stop:<reason>", "fail:<code>", "mode?", "session?", "leave:<mode>" (change its own mode), "wait", "two" (two approvals open at once),
// "crash" (exit 3 with a stderr line), "child" (start a `sleep` in the process group, say "<own pid> <sleep pid>").
// _session/steering (claude-agent-acp's extension): steers a "wait" turn, which says "steered: <text>" and ends; else promptRequired.
// session/resume: an id that starts with "bad" fails; any other id becomes a known session (then "session?" says it).
// FAKE_STUBBORN=1: ignore stdin EOF and SIGTERM, so only SIGKILL stops it.
import { agent, ndJsonStream, PROTOCOL_VERSION, RequestError, type SessionUpdate, type StopReason } from "@agentclientprotocol/sdk";
import { spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";

// FAKE_MODES: another adapter's mode ids, e.g. codex-acp's.
const modes = (process.env.FAKE_MODES?.split(",") ?? ["default", "acceptEdits", "plan", "auto"]).map((id) => ({ id, name: id }));
const cancels = new Map<string, () => void>();
const steers = new Map<string, (text: string) => Promise<void>>(); // a "wait" turn that a steer can end
const sessionModels = new Map<string, string>(); // as both adapters: a "model" select config option
const modelConfig = (sessionId: string) => [
  {
    id: "model", name: "Model", category: "model", type: "select" as const,
    currentValue: sessionModels.get(sessionId)!,
    options: [{ group: "main", name: "Main", options: [{ value: "fake-a", name: "Fake A" }, { value: "fake-b", name: "Fake B" }] }],
  },
];
const sessionModes = new Map<string, string>(); // a new claude-agent-acp session can start in auto (session-mode.js)

const app = agent()
  .onRequest("initialize", () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: { sessionCapabilities: { resume: {} } },
    authMethods: [],
    _meta: { steering: { supported: true } },
  }))
  .onRequest("_session/steering", (p: unknown) => p as { sessionId: string; prompt: { text?: string }[] }, async ({ params }) => {
    const steer = steers.get(params.sessionId);
    if (!steer) return { outcome: "promptRequired", reason: "noRunningTurn" };
    steers.delete(params.sessionId);
    await steer(params.prompt.map((b) => b.text ?? "").join(""));
    return { outcome: "injected" };
  })
  .onRequest("session/new", () => {
    const sessionId = crypto.randomUUID();
    sessionModes.set(sessionId, "auto");
    sessionModels.set(sessionId, "fake-a");
    return { sessionId, modes: { currentModeId: "auto", availableModes: modes }, configOptions: modelConfig(sessionId) };
  })
  .onRequest("session/resume", ({ params }) => {
    if (params.sessionId.startsWith("bad")) throw RequestError.resourceNotFound(params.sessionId);
    sessionModes.set(params.sessionId, "auto");
    sessionModels.set(params.sessionId, "fake-a");
    return { modes: { currentModeId: "auto", availableModes: modes }, configOptions: modelConfig(params.sessionId) };
  })
  .onRequest("session/set_mode", ({ params }) => {
    if (!modes.some((m) => m.id === params.modeId)) throw RequestError.invalidParams(undefined, `no mode ${params.modeId}`);
    sessionModes.set(params.sessionId, params.modeId);
    return {};
  })
  .onRequest("session/set_config_option", ({ params }) => {
    if (params.configId !== "model" || typeof params.value !== "string") throw RequestError.invalidParams(undefined, `no option ${params.configId}`);
    sessionModels.set(params.sessionId, params.value);
    return { configOptions: modelConfig(params.sessionId) };
  })
  .onNotification("session/cancel", ({ params }) => cancels.get(params.sessionId)?.())
  .onRequest("session/prompt", async ({ params, client }) => {
    const { sessionId } = params;
    const text = params.prompt.map((b) => (b.type === "text" ? b.text : "")).join("");
    const cancelled = new Promise<"cancelled">((resolve) => cancels.set(sessionId, () => resolve("cancelled")));
    const say = (t: string) =>
      client.notify("session/update", { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } } });
    const update = (u: SessionUpdate) => client.notify("session/update", { sessionId, update: u });
    if (text === "updates") {
      await update({ sessionUpdate: "available_commands_update", availableCommands: [{ name: "review", description: "Review", input: { hint: "[pr]" } }] });
      await update({ sessionUpdate: "usage_update", used: 1, size: 2 });
      await update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
      await update({ sessionUpdate: "plan", entries: [{ content: "edit", priority: "high", status: "in_progress" }] });
      await update({ sessionUpdate: "agent_message_chunk", content: { type: "image", data: Buffer.from([7]).toString("base64"), mimeType: "image/png" } });
      await update({ sessionUpdate: "tool_call", toolCallId: "e1", title: "Edit a.ts", kind: "edit", status: "pending", content: [{ type: "diff", path: "a.ts", oldText: "a", newText: "b" }] });
      await update({ sessionUpdate: "tool_call_update", toolCallId: "e1", status: "completed" });
      await say("ok");
      return { stopReason: "end_turn" };
    }
    if (text.startsWith("stop:")) return { stopReason: text.slice(5) as StopReason };
    if (text.startsWith("fail:")) {
      const code = Number(text.slice(5));
      throw new RequestError(code, `failed with ${code}`, code === -32003 ? { errorKind: "rate_limit" } : undefined);
    }
    if (text === "mode?" || text === "session?" || text === "model?") {
      await say(text === "mode?" ? sessionModes.get(sessionId)! : text === "model?" ? sessionModels.get(sessionId)! : sessionId);
      return { stopReason: "end_turn" };
    }
    if (text.startsWith("switch:")) {
      // The agent changes its own model, as after a fallback.
      sessionModels.set(sessionId, text.slice(7));
      await update({ sessionUpdate: "config_option_update", configOptions: modelConfig(sessionId) });
      return { stopReason: "end_turn" };
    }
    if (text.startsWith("leave:")) {
      sessionModes.set(sessionId, text.slice(6));
      await update({ sessionUpdate: "current_mode_update", currentModeId: text.slice(6) });
      return { stopReason: "end_turn" };
    }
    if (text === "wait") {
      await Bun.sleep(150); // as claude-agent-acp: until the turn is queued, a steer gets promptRequired
      const steered = new Promise<"end_turn">((resolve) => steers.set(sessionId, (t) => say(`steered: ${t}`).then(() => resolve("end_turn"))));
      const stopReason = await Promise.race([cancelled, steered]);
      steers.delete(sessionId);
      return { stopReason };
    }
    if (text === "crash") {
      console.error("fake agent: something broke");
      process.exit(3);
    }
    if (text === "child") {
      const child = spawn("sleep", ["30"], { stdio: "ignore" });
      await say(`${process.pid} ${child.pid}`);
      return { stopReason: "end_turn" };
    }
    if (text === "two") {
      const ask = async (toolCallId: string) => {
        await update({ sessionUpdate: "tool_call", toolCallId, title: `touch ${toolCallId}`, kind: "execute", status: "pending" });
        const r = await client.request("session/request_permission", {
          sessionId,
          toolCall: { toolCallId, title: `touch ${toolCallId}` },
          options: [
            { optionId: "allow-once", name: "Yes", kind: "allow_once" },
            { optionId: "reject", name: "No", kind: "reject_once" },
          ],
        });
        return `${toolCallId}:${r.outcome.outcome === "selected" ? r.outcome.optionId : "cancelled"}`;
      };
      const answers = Promise.all([ask("a"), ask("b")]);
      const outcome = await Promise.race([answers, cancelled]);
      if (outcome === "cancelled") return { stopReason: "cancelled" };
      await say(outcome.join(" "));
      return { stopReason: "end_turn" };
    }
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
const stubborn = process.env.FAKE_STUBBORN === "1";
if (stubborn) process.on("SIGTERM", () => {});
await connection.closed; // the client closed stdin
if (!stubborn) process.exit(0);
