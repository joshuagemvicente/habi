// A fake ACP agent on stdio, for tests and for checking scripts/probe-claude.ts without a real `claude`.
// It answers like claude-agent-acp in shape only: a "pong" reply, and an approval before "touch probe.txt".
// Test prompts: "updates" (one of each update kind), "stop:<reason>", "fail:<code>", "mode?", "session?", "leave:<mode>" (change its own mode), "wait", "two" (two approvals open at once),
// "sleep:<ms>" (says "slept" after that long), "ask" (a form elicitation as AskUserQuestion; says the response), "crash" (exit 3 with a stderr line), "child" (start a `sleep` in the process group, say "<own pid> <sleep pid>").
// _session/steering (claude-agent-acp's extension): steers a "wait" turn, which says "steered: <text>" and ends; else promptRequired.
// session/resume: an id that starts with "bad" fails; any other id becomes a known session (then "session?" says it).
// session/list (SPEC-phase2 step 13): two earlier sessions of the cwd, as claude-agent-acp's listSessions; session/load replays
// one (a user message in two chunks, a reply) before it answers, as its loadAndReplay; an id that starts with "bad" fails.
// SPEC-v2 step 5: "tools?" lists the tools of the session's "habi" server and calls list_agents, as Claude Code does over
// MCP-over-ACP; "delegate:<json>" calls delegate_task, and "delegate:<json>;status" or ";cancel" then calls task_status or
// cancel_task on its taskId ("@<ms>" after it: wait first), ";again" delegates the same task a second time, and ";hold" keeps the turn open until a steer, as "wait" (";hold@<ms>": that long, then it ends); "tool:<name>:<json>" calls any habi tool; a 'Task "…' prompt (a child's report) gets "read: <prompt>"; "tools:nosession", "tools:other" and "tools:as:<id>" call list_agents naming no session, another one, or that one. No server: "no habi server".
// FAKE_MODEL_EFFORTS=1: as OpenCode, a model has its own effort levels (fake-b: only "max"), and a new model resets the effort.
// FAKE_STUBBORN=1: ignore stdin EOF and SIGTERM, so only SIGKILL stops it.
// FAKE_NO_INIT=1: never answer initialize, and start a `sleep` in the process group (REVIEW-acp X1).
// FAKE_LOG=<path>: write "new <id>" and "delete <id>" there; then sessions can be deleted. FAKE_SIGNED_OUT=1: no session without a sign-in.
// FAKE_CLOSE=<path>: sessions can be closed; write "close <id>", "closed <id>" and "resume <id>" there. "background:claude" and
// "background:codex" leave a command running after the turn, each as its connector tells it; "goes on" says it still works.
// "/goal …" works in two steps, the second after the prompt's answer, as Codex; "/goal long" ends only with a cancel.
// FAKE_PID_FILE=<path>: write "<own pid> <sleep pid>" there at start (the sleep only with FAKE_NO_INIT).
import {
  agent,
  McpOverAcpCaller,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type McpServer,
  type SessionUpdate,
  type StopReason,
} from "@agentclientprotocol/sdk/unstable";
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";

// FAKE_MODES: another adapter's mode ids, e.g. codex-acp's.
const modes = (
  process.env.FAKE_MODES?.split(",") ?? [
    "default",
    "acceptEdits",
    "plan",
    "auto",
  ]
).map((id) => ({ id, name: id }));
const cancels = new Map<string, () => void>();
const steers = new Map<string, (text: string) => Promise<void>>(); // a "wait" turn that a steer can end
const sessionModels = new Map<string, string>(); // as both adapters: a "model" select config option
const sessionEfforts = new Map<string, string>();
const modelEfforts = process.env.FAKE_MODEL_EFFORTS === "1";
const modelConfig = (sessionId: string) => [
  {
    id: "effort",
    name: "Effort",
    category: "thought_level",
    type: "select" as const,
    currentValue: sessionEfforts.get(sessionId) ?? "default",
    options: [
      { value: "default", name: "Default" },
      ...(modelEfforts && sessionModels.get(sessionId) === "fake-b"
        ? [{ value: "max", name: "Max" }]
        : [
            { value: "low", name: "Low" },
            { value: "high", name: "High" },
          ]),
    ],
  },
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select" as const,
    currentValue: sessionModels.get(sessionId)!,
    options: [
      {
        group: "main",
        name: "Main",
        options: [
          { value: "fake-a", name: "Fake A" },
          { value: "fake-b", name: "Fake B" },
        ],
      },
    ],
  },
];
const caller = new McpOverAcpCaller({
  clientInfo: { name: "fake-acp-agent", version: "1" },
});
const habiServers = new Map<string, string>(); // session → serverId of its declared "habi" server
const httpServers = new Map<
  string,
  { url: string; headers: Record<string, string> }
>(); // session → HTTP "habi" server
const noteServers = (sessionId: string, servers: McpServer[]) => {
  const habi = servers.find(
    (s) => "type" in s && s.type === "acp" && s.name === "habi",
  );
  if (habi && "serverId" in habi) habiServers.set(sessionId, habi.serverId);
  else habiServers.delete(sessionId);
  const http = servers.find(
    (s) => "type" in s && s.type === "http" && s.name === "habi",
  );
  if (http && "url" in http) {
    const headers: Record<string, string> = {};
    for (const h of http.headers ?? []) headers[h.name] = h.value;
    httpServers.set(sessionId, { url: http.url, headers });
  } else httpServers.delete(sessionId);
};
const legacyModelsPayload = (sessionId: string) => ({
  currentModelId: sessionModels.get(sessionId) ?? "legacy-a",
  availableModels: [
    { modelId: "legacy-a", name: "Legacy A" },
    { modelId: "legacy-b", name: "Legacy B" },
  ],
});
const noModes = process.env.FAKE_NO_MODES === "1";
const closeLog = process.env.FAKE_CLOSE;
const noResume = process.env.FAKE_NO_RESUME === "1";
const legacyModels = process.env.FAKE_LEGACY_MODELS === "1";
/** As claude-agent-acp: the command list right after a session setup answers, before any prompt. */
const sendCommands = (
  client: {
    notify: (
      method: "session/update",
      params: { sessionId: string; update: SessionUpdate },
    ) => unknown;
  },
  sessionId: string,
) =>
  setTimeout(
    () =>
      client.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: [
            { name: "init", description: "Set up the project" },
          ],
        },
      }),
    0,
  );
let formOk = false; // the client said it shows form elicitations (claude-agent-acp then offers AskUserQuestion)
let made = 0; // session/new calls: the "sessions?" prompt says it
const sessionModes = new Map<string, string>(); // a new claude-agent-acp session can start in auto (session-mode.js)

const app = agent()
  .onRequest(
    "initialize",
    ({ params }) => (
      (formOk = Boolean(params.clientCapabilities?.elicitation?.form)),
      process.env.FAKE_NO_INIT === "1"
        ? new Promise<never>(() => {})
        : {
            protocolVersion: PROTOCOL_VERSION,
            agentCapabilities: {
              loadSession: true,
              sessionCapabilities: {
                ...(noResume ? {} : { resume: {} }),
                list: {},
                ...(process.env.FAKE_LOG ? { delete: {} } : {}),
                ...(closeLog ? { close: {} } : {}),
              },
            },
            authMethods: [],
            _meta: { steering: { supported: true } },
          }
    ),
  )
  .onRequest(
    "_session/steering",
    (p: unknown) => p as { sessionId: string; prompt: { text?: string }[] },
    async ({ params }) => {
      const steer = steers.get(params.sessionId);
      if (!steer) return { outcome: "promptRequired", reason: "noRunningTurn" };
      steers.delete(params.sessionId);
      await steer(params.prompt.map((b) => b.text ?? "").join(""));
      return { outcome: "injected" };
    },
  )
  .onNotification("mcp/message", caller.handleNotification)
  .onRequest("session/delete", ({ params }) => {
    appendFileSync(process.env.FAKE_LOG!, `delete ${params.sessionId}\n`);
    return {};
  })
  .onRequest("session/new", ({ params, client }) => {
    if (process.env.FAKE_SIGNED_OUT) throw RequestError.authRequired();
    const sessionId = crypto.randomUUID();
    if (process.env.FAKE_LOG)
      appendFileSync(process.env.FAKE_LOG, `new ${sessionId}\n`);
    made++;
    sendCommands(client, sessionId);
    noteServers(sessionId, params.mcpServers);
    sessionModes.set(sessionId, "auto");
    sessionModels.set(sessionId, legacyModels ? "legacy-a" : "fake-a");
    return {
      sessionId,
      modes: { currentModeId: "auto", availableModes: modes },
      ...(legacyModels
        ? { models: legacyModelsPayload(sessionId) }
        : { configOptions: modelConfig(sessionId) }),
    };
  })
  .onRequest("session/close", async ({ params }) => {
    appendFileSync(closeLog!, `close ${params.sessionId}\n`);
    await Bun.sleep(30);
    appendFileSync(closeLog!, `closed ${params.sessionId}\n`);
  })
  .onRequest("session/list", ({ params }) => ({
    sessions: [
      {
        sessionId: "old-1",
        cwd: params.cwd ?? "/",
        title: "fix the build",
        updatedAt: "2026-12-19T10:00:00Z",
      },
      {
        sessionId: "old-2",
        cwd: params.cwd ?? "/",
        title: null,
        updatedAt: "2026-12-18T10:00:00Z",
      },
    ],
  }))
  .onRequest("session/load", async ({ params, client }) => {
    if (params.sessionId.startsWith("bad"))
      throw RequestError.resourceNotFound(params.sessionId);
    const update = (u: SessionUpdate) =>
      client.notify("session/update", {
        sessionId: params.sessionId,
        update: u,
      });
    await update({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "why does " },
    });
    await update({
      sessionUpdate: "user_message_chunk",
      content: { type: "text", text: "the build fail?" },
    });
    await update({
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "A missing import." },
    });
    noteServers(params.sessionId, params.mcpServers ?? []);
    sessionModes.set(params.sessionId, "auto");
    sessionModels.set(params.sessionId, legacyModels ? "legacy-a" : "fake-a");
    return {
      modes: { currentModeId: "auto", availableModes: modes },
      ...(legacyModels
        ? { models: legacyModelsPayload(params.sessionId) }
        : { configOptions: modelConfig(params.sessionId) }),
    };
  })
  .onRequest("session/resume", ({ params, client }) => {
    if (closeLog) appendFileSync(closeLog, `resume ${params.sessionId}\n`);
    if (params.sessionId.startsWith("bad"))
      throw RequestError.resourceNotFound(params.sessionId);
    sendCommands(client, params.sessionId);
    noteServers(params.sessionId, params.mcpServers ?? []);
    sessionModes.set(params.sessionId, "auto");
    sessionModels.set(params.sessionId, legacyModels ? "legacy-a" : "fake-a");
    return {
      modes: { currentModeId: "auto", availableModes: modes },
      ...(legacyModels
        ? { models: legacyModelsPayload(params.sessionId) }
        : { configOptions: modelConfig(params.sessionId) }),
    };
  })
  .onRequest("session/set_mode", ({ params }) => {
    if (noModes)
      throw RequestError.invalidParams(
        undefined,
        "session/set_mode is not allowed when FAKE_NO_MODES=1",
      );
    if (!modes.some((m) => m.id === params.modeId))
      throw RequestError.invalidParams(undefined, `no mode ${params.modeId}`);
    sessionModes.set(params.sessionId, params.modeId);
    return {};
  })
  .onRequest(
    "session/set_model",
    (p: unknown) => p as { sessionId: string; modelId: string },
    ({ params }) => {
      sessionModels.set(params.sessionId, params.modelId);
      return {};
    },
  )
  .onRequest("session/set_config_option", ({ params }) => {
    if (
      (params.configId !== "model" && params.configId !== "effort") ||
      typeof params.value !== "string"
    )
      throw RequestError.invalidParams(
        undefined,
        `no option ${params.configId}`,
      );
    if (modelEfforts && params.configId === "model")
      sessionEfforts.delete(params.sessionId);
    (params.configId === "model" ? sessionModels : sessionEfforts).set(
      params.sessionId,
      params.value,
    );
    return { configOptions: modelConfig(params.sessionId) };
  })
  .onNotification("session/cancel", ({ params }) =>
    cancels.get(params.sessionId)?.(),
  )
  .onRequest("session/prompt", async ({ params, client }) => {
    const { sessionId } = params;
    const texts = params.prompt.flatMap((b) =>
      b.type === "text" ? [b.text] : [],
    );
    // An earlier text block is context (a handoff, SPEC-phase2 step 25); before the mark are the lines habi adds to a child's task.
    const text = (texts.at(-1) ?? "").split("\n\n---\n\n").at(-1)!;
    const cancelled = new Promise<"cancelled">((resolve) =>
      cancels.set(sessionId, () => resolve("cancelled")),
    );
    const say = (t: string) =>
      client.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: t },
        },
      });
    const update = (u: SessionUpdate) =>
      client.notify("session/update", { sessionId, update: u });
    if (text.startsWith("background:")) {
      const claude = text.endsWith("claude");
      await update({
        sessionUpdate: "tool_call",
        toolCallId: "bg1",
        title: "bun dev",
        kind: "execute",
        status: "in_progress",
      });
      if (claude)
        await update({
          sessionUpdate: "tool_call_update",
          toolCallId: "bg1",
          status: "completed",
          _meta: {
            claudeCode: {
              toolName: "Bash",
              toolResponse: { backgroundTaskId: "b1" },
            },
          },
        });
      return { stopReason: "end_turn" };
    }
    if (text.startsWith("/goal ")) {
      // As codex-acp: the prompt ends after the first step; the agent takes the second by itself, until a cancel.
      const status = (type: string) =>
        update({
          sessionUpdate: "session_info_update",
          _meta: { codex: { threadStatus: { type } } },
        });
      const step = (messageId: string, t: string) =>
        update({
          sessionUpdate: "agent_message_chunk",
          messageId,
          content: { type: "text", text: t },
        });
      await status("active");
      await step("m1", "step one");
      await update({ sessionUpdate: "usage_update", used: 1, size: 10 });
      await status("idle");
      void (async () => {
        await Bun.sleep(20);
        await status("active");
        await step("m2", "step two");
        await Promise.race([
          Bun.sleep(text === "/goal long" ? 60_000 : 1300),
          cancelled,
        ]);
        await status("idle");
      })();
      return { stopReason: "end_turn" };
    }
    if (text === "goes on") {
      await update({
        sessionUpdate: "session_info_update",
        _meta: { codex: { threadStatus: { type: "active" } } },
      });
      return { stopReason: "end_turn" };
    }
    if (text === "sessions?")
      return (await say(String(made)), { stopReason: "end_turn" });
    if (text === "context?")
      return (
        await say(
          `${texts.length} text blocks; first: ${texts[0]!.slice(0, 40)}`,
        ),
        { stopReason: "end_turn" }
      );
    if (text === "quota") {
      // As claude-agent-acp's quota-status.js: a push with no client capability needed.
      await client.notify("quota/status_update", {
        pools: [
          {
            poolId: "plan",
            label: "Plan usage",
            meters: [
              {
                meterId: "five_hour",
                label: "Current session",
                window: "PT5H",
                usedPercent: 62,
                resetsAt: "2026-12-20T18:00:00Z",
              },
              {
                meterId: "seven_day",
                label: "Week",
                window: "P7D",
                usedPercent: 20,
                resetsAt: "2026-12-24T00:00:00Z",
              },
            ],
          },
        ],
      });
      return (await say("ok"), { stopReason: "end_turn" });
    }
    if (text === "resources?") {
      const rs = params.prompt.flatMap((b) =>
        b.type === "resource" && "text" in b.resource
          ? [`${b.resource.uri} ${b.resource.text.length}`]
          : [],
      );
      return (
        await say(`resources: ${rs.join(", ") || "none"}`),
        { stopReason: "end_turn" }
      );
    }
    if (text.startsWith("links?")) {
      const links = params.prompt.flatMap((b) =>
        b.type === "resource_link" ? [`${b.name} ${b.uri}`] : [],
      );
      return (
        await say(`links: ${links.join(", ") || "none"}`),
        { stopReason: "end_turn" }
      );
    }
    if (text === "key?")
      return (
        await say(process.env.ANTHROPIC_API_KEY ?? "no key"),
        { stopReason: "end_turn" }
      );
    const images = params.prompt.flatMap((b) =>
      b.type === "image"
        ? [`${b.mimeType} ${Buffer.from(b.data, "base64").length} bytes`]
        : [],
    );
    if (images.length)
      return (
        await say(
          `${params.prompt.length} blocks, text "${text}", images: ${images.join(", ")}`,
        ),
        { stopReason: "end_turn" }
      );
    if (text === "subagent") {
      // As claude-agent-acp: a Task call, then the subagent's updates stamped with its id (sdk-to-acp.js:9-16).
      const sub = { _meta: { claudeCode: { parentToolUseId: "task1" } } };
      await update({
        sessionUpdate: "tool_call",
        toolCallId: "task1",
        title: "Explore the repo",
        kind: "think",
        status: "in_progress",
      });
      await update({
        sessionUpdate: "tool_call",
        toolCallId: "r1",
        title: "src/a.ts",
        kind: "read",
        status: "in_progress",
        ...sub,
      });
      await update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "found 3 files" },
        ...sub,
      });
      await update({
        sessionUpdate: "tool_call_update",
        toolCallId: "r1",
        status: "completed",
        ...sub,
      });
      await update({
        sessionUpdate: "tool_call_update",
        toolCallId: "task1",
        status: "completed",
      });
      await say("All explored.");
      return { stopReason: "end_turn" };
    }
    if (text === "updates") {
      await update({
        sessionUpdate: "available_commands_update",
        availableCommands: [
          { name: "review", description: "Review", input: { hint: "[pr]" } },
        ],
      });
      await update({ sessionUpdate: "usage_update", used: 1, size: 2 });
      await update({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "thinking" },
      });
      await update({
        sessionUpdate: "plan",
        entries: [{ content: "edit", priority: "high", status: "in_progress" }],
      });
      await update({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "image",
          data: Buffer.from([7]).toString("base64"),
          mimeType: "image/png",
        },
      });
      await update({
        sessionUpdate: "tool_call",
        toolCallId: "e1",
        title: "Edit a.ts",
        kind: "edit",
        status: "pending",
        content: [
          { type: "diff", path: "a.ts", oldText: "a\n", newText: "b\n" },
        ],
      });
      await update({
        sessionUpdate: "tool_call_update",
        toolCallId: "e1",
        status: "completed",
      });
      await say("ok");
      return { stopReason: "end_turn" };
    }
    if (text.startsWith("stop:"))
      return { stopReason: text.slice(5) as StopReason };
    if (text.startsWith("fail:")) {
      const code = Number(text.slice(5));
      throw new RequestError(
        code,
        `failed with ${code}`,
        code === -32003 ? { errorKind: "rate_limit" } : undefined,
      );
    }
    if (text === "mode?" || text === "session?" || text === "model?") {
      await say(
        text === "mode?"
          ? sessionModes.get(sessionId)!
          : text === "model?"
            ? sessionModels.get(sessionId)!
            : sessionId,
      );
      return { stopReason: "end_turn" };
    }
    if (text === "http-tools?" || text === "http-tools:notoken") {
      const srv = httpServers.get(sessionId);
      if (!srv)
        return (await say("no http habi server"), { stopReason: "end_turn" });
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(text === "http-tools:notoken" ? {} : srv.headers),
      };
      const rpc = async (id: number, method: string, p: object) => {
        const res = await fetch(srv.url, {
          method: "POST",
          headers,
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params: p }),
        });
        return { status: res.status, text: await res.text() };
      };
      const list = await rpc(1, "tools/list", {});
      if (list.status !== 200)
        return (await say(`status ${list.status}`), { stopReason: "end_turn" });
      const call = await rpc(2, "tools/call", {
        name: "list_agents",
        arguments: {},
      });
      return (
        await say(`http ${call.status} | ${call.text}`),
        { stopReason: "end_turn" }
      );
    }
    if (text === "tools?" || text.startsWith("tools:")) {
      const serverId = habiServers.get(sessionId);
      if (!serverId)
        return (await say("no habi server"), { stopReason: "end_turn" });
      const list = await caller.request(client, serverId, "tools/list", {});
      const names =
        "result" in list
          ? (list.result as { tools: { name: string }[] }).tools
              .map((t) => t.name)
              .join(",")
          : "list failed";
      const as =
        text === "tools:nosession"
          ? {}
          : {
              sessionId:
                text === "tools:other"
                  ? "other"
                  : text.startsWith("tools:as:")
                    ? text.slice(9)
                    : sessionId,
            };
      try {
        const call = await caller.request(
          client,
          serverId,
          "tools/call",
          { name: "list_agents", arguments: {} },
          as,
        );
        const result =
          "result" in call
            ? (call.result as { content: { text: string }[] }).content[0]!.text
            : JSON.stringify(call.error);
        await say(`${names} | ${result}`);
      } catch (error) {
        await say(`${names} | rejected: ${(error as Error).message}`);
      }
      return { stopReason: "end_turn" };
    }
    const delegated =
      /^delegate:(\{.*\})(?:;(status|cancel|hold|again)(?:@(\d+))?)?$/.exec(
        text,
      );
    const named = /^tool:(\w+):(\{.*\})$/.exec(text);
    if (delegated || named) {
      // SPEC-v2 steps 6 and 7: calls habi's tools and says each tool's text, joined by " / ".
      const serverId = habiServers.get(sessionId);
      if (!serverId)
        return (await say("no habi server"), { stopReason: "end_turn" });
      const callTool = async (name: string, args: unknown) => {
        const call = await caller.request(
          client,
          serverId,
          "tools/call",
          { name, arguments: args },
          { sessionId },
        );
        const result =
          "result" in call
            ? (call.result as {
                content: { text: string }[];
                isError?: boolean;
              })
            : undefined;
        return result
          ? `${result.isError ? "error: " : ""}${result.content[0]!.text}`
          : JSON.stringify(call);
      };
      const delegation = () => ({
        requestId: crypto.randomUUID(),
        ...JSON.parse(delegated![1]!),
      });
      // A cancel ends the turn while a tool call waits, as Claude Code does.
      const first = await Promise.race([
        named
          ? callTool(named[1]!, JSON.parse(named[2]!))
          : callTool("delegate_task", delegation()),
        cancelled,
      ]);
      if (first === "cancelled") return { stopReason: "cancelled" };
      const said = [first];
      const then = delegated?.[2];
      if (delegated?.[3]) await Bun.sleep(Number(delegated[3]));
      if (then === "again")
        said.push(await callTool("delegate_task", delegation()));
      if (then === "status" || then === "cancel")
        said.push(
          await callTool(then === "status" ? "task_status" : "cancel_task", {
            taskId: JSON.parse(said[0]!).taskId,
          }),
        );
      await say(said.join(" / "));
      if (then !== "hold" || delegated?.[3]) return { stopReason: "end_turn" };
      const steered = new Promise<"end_turn">((resolve) =>
        steers.set(sessionId, (t) =>
          say(`steered: ${t}`).then(() => resolve("end_turn")),
        ),
      );
      const stopReason = await Promise.race([cancelled, steered]);
      steers.delete(sessionId);
      return { stopReason };
    }
    if (text.startsWith('Task "')) {
      await say(`read: ${text}`); // a child's report woke this thread
      return { stopReason: "end_turn" };
    }
    if (text === "effort?")
      return (
        await say(sessionEfforts.get(sessionId) ?? "default"),
        { stopReason: "end_turn" }
      );
    if (text.startsWith("switch:")) {
      // The agent changes its own model, as after a fallback.
      sessionModels.set(sessionId, text.slice(7));
      await update({
        sessionUpdate: "config_option_update",
        configOptions: modelConfig(sessionId),
      });
      return { stopReason: "end_turn" };
    }
    if (text.startsWith("leave:")) {
      sessionModes.set(sessionId, text.slice(6));
      await update({
        sessionUpdate: "current_mode_update",
        currentModeId: text.slice(6),
      });
      return { stopReason: "end_turn" };
    }
    if (text === "wait") {
      await Bun.sleep(150); // as claude-agent-acp: until the turn is queued, a steer gets promptRequired
      const steered = new Promise<"end_turn">((resolve) =>
        steers.set(sessionId, (t) =>
          say(`steered: ${t}`).then(() => resolve("end_turn")),
        ),
      );
      const stopReason = await Promise.race([cancelled, steered]);
      steers.delete(sessionId);
      return { stopReason };
    }
    if (text.startsWith("sleep:")) {
      await Bun.sleep(Number(text.slice(6)));
      return (await say("slept"), { stopReason: "end_turn" });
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
    if (text === "ask") {
      // As claude-agent-acp's AskUserQuestion (elicitation.js askUserQuestionsToCreateRequest); says the response.
      if (!formOk) return (await say("no form"), { stopReason: "end_turn" });
      await update({
        sessionUpdate: "tool_call",
        toolCallId: "q1",
        title: "AskUserQuestion",
        kind: "other",
        status: "pending",
      });
      const response = client.request("elicitation/create", {
        mode: "form",
        sessionId,
        toolCallId: "q1",
        message: "Please answer the following questions.",
        requestedSchema: {
          type: "object",
          properties: {
            question_0: {
              type: "string",
              title: "Stack",
              description: "Which runtime?",
              oneOf: [
                { const: "Bun", title: "Bun", description: "fast" },
                { const: "Node", title: "Node" },
              ],
            },
            question_0_custom: {
              type: "string",
              title: "Other",
              description: "Type your own answer (optional).",
            },
            question_1: {
              type: "array",
              title: "Extras",
              description: "Add what?",
              items: {
                anyOf: [
                  { const: "Tests", title: "Tests" },
                  { const: "Docs", title: "Docs" },
                ],
              },
            },
          },
        },
      });
      const outcome = await Promise.race([response, cancelled]);
      if (outcome === "cancelled") return { stopReason: "cancelled" };
      await say(JSON.stringify(outcome));
      return { stopReason: "end_turn" };
    }
    if (text === "two") {
      const ask = async (toolCallId: string) => {
        await update({
          sessionUpdate: "tool_call",
          toolCallId,
          title: `touch ${toolCallId}`,
          kind: "execute",
          status: "pending",
        });
        const r = await client.request("session/request_permission", {
          sessionId,
          toolCall: { toolCallId }, // no title, as codex-acp does for an MCP tool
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
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        title: "touch probe.txt",
        kind: "execute",
        status: "pending",
      },
    });
    const answer = client.request("session/request_permission", {
      sessionId,
      toolCall: {
        toolCallId: "c1",
        title: "touch probe.txt",
        kind: "execute",
        status: "pending",
      },
      options: [
        { optionId: "allow-once", name: "Yes", kind: "allow_once" },
        { optionId: "reject", name: "No", kind: "reject_once" },
      ],
    });
    const outcome = await Promise.race([answer, cancelled]);
    if (outcome === "cancelled" || outcome.outcome.outcome === "cancelled")
      return { stopReason: "cancelled" };
    const allowed = outcome.outcome.optionId === "allow-once";
    await client.notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        status: allowed ? "completed" : "failed",
      },
    });
    await say(allowed ? "hi" : "I did not run it.");
    return { stopReason: "end_turn" };
  });

const connection = app.connect(
  ndJsonStream(
    Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
  ), // NOTE: node:stream/web and global stream types differ,
);
if (process.env.FAKE_PID_FILE) {
  const sleeper =
    process.env.FAKE_NO_INIT === "1"
      ? spawn("sleep", ["30"], { stdio: "ignore" }).pid
      : "";
  await Bun.write(process.env.FAKE_PID_FILE, `${process.pid} ${sleeper}`);
}
const stubborn = process.env.FAKE_STUBBORN === "1";
if (stubborn) process.on("SIGTERM", () => {});
await connection.closed; // the client closed stdin
if (!stubborn) process.exit(0);
