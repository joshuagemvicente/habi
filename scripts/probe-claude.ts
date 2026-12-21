// Phase 2, step 2: probe claude-agent-acp the way likha will run it, and log every ACP message.
// The user runs this, not Claude (docs/SPEC-phase2.md, section 3). It sends two small prompts in a new
// empty folder, so it changes none of your files. Claude Code bills these prompts like any other.
//
//   bun scripts/probe-claude.ts            approve the `touch probe.txt` command
//   bun scripts/probe-claude.ts --reject   reject it
//   bun scripts/probe-claude.ts --cancel   cancel the turn while the approval is open
//   bun scripts/probe-claude.ts --node     run the adapter with node, not bun
//   bun scripts/probe-claude.ts --resume   SPEC-v1 step 4: a word in one process, session/resume in a second, ask for the word
//   bun scripts/probe-claude.ts --steer    SPEC-v1 step 13: _session/steering during a turn; the reply must have "kiwi"
//   bun scripts/probe-claude.ts --tools    SPEC-v2 step 5: likha's MCP server over ACP; Claude calls mcp__likha__list_agents
//   bun scripts/probe-claude.ts --wait     SPEC-v2 step 7: delegate_task with wait: true blocks 47 s; Claude's MCP tool timeout must outlast it
//   bun scripts/probe-claude.ts --codex    SPEC-v2 step 2: the same runs on codex-acp (combine with --resume, --steer, --reject, …)
//   bun scripts/probe-claude.ts --adapter "bun src/agents/fixtures/fake-acp-agent.ts"   a fake agent, no claude
import { client, McpOverAcpProvider, ndJsonStream, PROTOCOL_VERSION, type AnyMessage, type McpServer, type Stream } from "@agentclientprotocol/sdk/unstable";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { modelOption } from "../src/agents/transports/acp/map";
import { likhaServer } from "../src/agents/transports/acp/mcp";
import { startingHost, type TaskHost } from "../src/agents/mcp/likha-server";
import { createMockAgent } from "../src/agents/mock";

const args = process.argv.slice(2);
const codex = args.includes("--codex");
const resume = args.includes("--resume");
const steer = args.includes("--steer");
const wait = args.includes("--wait");
const tools = args.includes("--tools") || wait;
const answer = resume ? "resume" : steer ? "steer" : wait ? "wait" : tools ? "tools" : args.includes("--reject") ? "reject" : args.includes("--cancel") ? "cancel" : "allow";
// File paths in --adapter are made absolute: the adapter runs in a new empty folder.
const fakeAdapter = args.includes("--adapter")
  ? args[args.indexOf("--adapter") + 1]!.split(" ").map((part) => (existsSync(part) ? resolve(part) : part))
  : null;

const root = join(import.meta.dir, "..");
mkdirSync(join(root, ".probe"), { recursive: true });
const logPath = join(root, ".probe", `${codex ? "codex" : "claude"}-${answer}-${new Date().toISOString().replaceAll(":", "-")}.jsonl`);
const log = (entry: object) => appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + "\n");
const summary: Record<string, unknown> = { agent: codex ? "codex" : "claude", answer, runtime: args.includes("--node") ? "node" : "bun" };
// --wait: a pretend child that ends 2 s after likha's 45 s wait limit, so the call blocks longer than likha ever does.
const probeHost: TaskHost = {
  ...startingHost(() => [createMockAgent()], "The probe starts no child."),
  delegate: () => ({ taskId: "probe-task", status: "running" }),
  wait: async (taskId, ms) => {
    const started = Date.now();
    await Bun.sleep(ms + 2000);
    summary.waitedMs = Date.now() - started;
    return { taskId, status: "done", result: "kiwi" };
  },
};

// The command likha will use: the pinned adapter, under bun (or node with --node).
const adapterPackage = codex ? "@agentclientprotocol/codex-acp" : "@agentclientprotocol/claude-agent-acp";
const adapterJs = join(dirname(createRequire(import.meta.url).resolve(`${adapterPackage}/package.json`)), "dist/index.js");
const command = fakeAdapter ?? [args.includes("--node") ? "node" : process.execPath, adapterJs];
const claude = codex ? null : Bun.which("claude");
const codexBin = codex ? Bun.which("codex") : null;
if (codex) summary.codexPath = codexBin ?? "not found: the adapter uses its bundled @openai/codex";
else summary.claudePath = claude ?? "not found: the adapter uses the Claude bundled with the Agent SDK";
const cli = claude ?? codexBin;
if (cli && !fakeAdapter) summary.cliVersion = (await Bun.$`${cli} --version`.nothrow().text()).trim();
const env = codex ? { ...(codexBin ? { CODEX_PATH: codexBin } : {}) } : { CLAUDE_AGENT_ACP_PROTOCOL: "v1", ...(claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {}) };
const askMode = codex ? "read-only" : "default"; // the mode that asks before a command (codexModes / claudeModes in src/agents/acp.ts)

const cwd = mkdtempSync(join(tmpdir(), "likha-probe-"));
summary.command = command.join(" ");
const stderr: string[] = [];

/** Logs each JSON-RPC message in both directions: → to the adapter, ← from it. */
function logged(stream: Stream): Stream {
  const out = new TransformStream<AnyMessage, AnyMessage>({ transform: (m, c) => (log({ dir: "→", message: m }), c.enqueue(m)) });
  void out.readable.pipeTo(stream.writable).catch(() => {});
  const into = new TransformStream<AnyMessage, AnyMessage>({ transform: (m, c) => (log({ dir: "←", message: m }), c.enqueue(m)) });
  return { writable: out.writable, readable: stream.readable.pipeThrough(into) };
}

const within = <T>(promise: Promise<T>, seconds: number, what: string) =>
  Promise.race([promise, Bun.sleep(seconds * 1000).then(() => Promise.reject(new Error(`no answer to ${what} in ${seconds} s`)))]);

const kinds = new Set<string>();
const text: string[] = [];
let sessionId = "";

/** Starts the adapter and connects to it. --resume starts it twice. */
function startAdapter() {
  const child = spawn(command[0]!, command.slice(1), {
    cwd,
    detached: true, // its own process group, so one kill stops the adapter and the claude it starts
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
  log({ dir: "spawn", pid: child.pid });
  const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.push(...chunk.toString().split("\n").filter(Boolean));
    log({ dir: "stderr", text: chunk.toString() });
  });
  const mcp = new McpOverAcpProvider();
  const connection = client()
    .onRequest("mcp/message", (context) => {
      const { method, sessionId: from, params } = context.params;
      ((summary.mcpRequests ??= []) as unknown[]).push({ method, tool: params?.name, ownSession: from === sessionId, sessionNamed: Boolean(from) });
      return mcp.handleRequest(context);
    })
    .onNotification("session/update", ({ params }) => {
      kinds.add(params.update.sessionUpdate);
      if (params.update.sessionUpdate === "agent_message_chunk" && params.update.content.type === "text") text.push(params.update.content.text);
      if (params.update.sessionUpdate === "current_mode_update") summary.modeUpdate = params.update.currentModeId;
    })
    .onRequest("session/request_permission", async ({ params, agent: toAgent }) => {
      summary.permissionRequest = params;
      if (answer === "cancel") {
        await toAgent.notify("session/cancel", { sessionId });
        return { outcome: { outcome: "cancelled" } };
      }
      const kind = answer === "reject" ? "reject_once" : "allow_once";
      const option = params.options.find((o) => o.kind === kind) ?? params.options[0]!;
      return { outcome: { outcome: "selected", optionId: option.optionId } };
    })
    .connect(logged(ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>)));
  // The server likha declares (src/agents/likha-mcp.ts), listing only the mock agent.
  const servers: McpServer[] = tools ? [mcp.registerServer(connection.agent, likhaServer(probeHost)).declaration] : [];
  return { child, exited, connection, agent: connection.agent, servers };
}
type Adapter = ReturnType<typeof startAdapter>;

/** Quits as likha will: close stdin (the adapter exits on EOF), then kill the process group if it stays. */
async function stopAdapter({ child, exited, connection }: Adapter, prefix = "") {
  connection.close();
  child.stdin.end();
  const code = await Promise.race([exited, Bun.sleep(5000).then(() => "still running" as const)]);
  summary[`${prefix}exitAfterStdinClose`] = code;
  if (code === "still running") {
    try {
      process.kill(-child.pid!, "SIGTERM");
    } catch {}
    summary[`${prefix}exitAfterKill`] = await Promise.race([exited, Bun.sleep(5000).then(() => "still running")]);
  }
  // The claude child can outlive the adapter for a short time: record how long until the group is empty.
  const groupStart = Date.now();
  let left = "";
  while ((left = (await Bun.$`pgrep -l -g ${child.pid!}`.nothrow().text()).trim()) && Date.now() - groupStart < 5000) await Bun.sleep(100);
  summary[`${prefix}leftInProcessGroup`] = left || "none";
  summary[`${prefix}groupEmptyAfterMs`] = left ? "still running after 5000" : Date.now() - groupStart;
}

let adapter = startAdapter();
summary.pid = adapter.child.pid;
try {
  const init = await within(adapter.agent.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} }), 60, "initialize");
  summary.protocolVersion = init.protocolVersion;
  summary.authMethods = init.authMethods?.map((m) => m.id);
  summary.canResume = Boolean(init.agentCapabilities?.sessionCapabilities?.resume);
  summary.canSteer = (init._meta?.steering as { supported?: boolean } | undefined)?.supported === true;

  const session = await within(adapter.agent.request("session/new", { cwd, mcpServers: adapter.servers }), 60, "session/new");
  sessionId = session.sessionId;
  summary.startMode = session.modes?.currentModeId;
  summary.availableModes = session.modes?.availableModes.map((m) => m.id);
  summary.models = modelOption(session.configOptions); // SPEC-v2 step 3: the list likha shows on Ctrl+L

  await within(adapter.agent.request("session/set_mode", { sessionId, modeId: askMode }), 30, "session/set_mode");
  summary.setMode = askMode;

  if (resume) {
    const remember = await within(adapter.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Remember the word kiwi. Reply with one word: ok" }] }), 180, "prompt 1");
    summary.prompt1 = { stopReason: remember.stopReason, text: text.splice(0).join("") };
    summary.sessionId = sessionId;
    await stopAdapter(adapter, "first.");

    // A new process, as after a restart of likha.
    adapter = startAdapter();
    summary.resumePid = adapter.child.pid;
    await within(adapter.agent.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} }), 60, "initialize 2");
    try {
      const resumed = await within(adapter.agent.request("session/resume", { sessionId, cwd, mcpServers: [] }), 60, "session/resume");
      summary.resumed = { ok: true, mode: resumed.modes?.currentModeId };
    } catch (error) {
      summary.resumed = { ok: false, error: error instanceof Error ? error.message : String(error) };
      throw error;
    }
    await within(adapter.agent.request("session/set_mode", { sessionId, modeId: askMode }), 30, "session/set_mode 2");
    const recall = await within(adapter.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Which word did I ask you to remember? Reply with one word." }] }), 180, "prompt 2");
    const word = text.splice(0).join("");
    summary.prompt2 = { stopReason: recall.stopReason, text: word };
    summary.remembered = /kiwi/i.test(word);
  } else if (steer) {
    // A tool call gives Claude Code a boundary to take the steered message at.
    const turn = adapter.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Run `sleep 8` with the Bash tool, then reply with one word: done" }] });
    await Bun.sleep(4000);
    const steered = await within(
      adapter.agent.request<{ outcome?: string }>("_session/steering", {
        sessionId,
        prompt: [{ type: "text", text: "Also put the word kiwi in your reply." }],
        _meta: { steering: { idleBehavior: "promptRequired" } },
      }),
      30,
      "_session/steering",
    );
    summary.steer = steered;
    const end = await within(turn, 180, "prompt 1");
    const said = text.splice(0).join("");
    summary.prompt1 = { stopReason: end.stopReason, text: said };
    summary.steered = steered.outcome === "injected" && /kiwi/i.test(said);
  } else if (tools) {
    const call = await within(
      adapter.agent.request("session/prompt", {
        sessionId,
        prompt: [
          {
            type: "text",
            text: wait
              ? 'Call the mcp__likha__delegate_task tool once with agent "mock", title "Probe", prompt "hi", mode "review" and wait true. Then reply with the exact result field it returns, or with the error.'
              : "Call the mcp__likha__list_agents tool once, then reply with the agent ids it lists, comma-separated.",
          },
        ],
      }),
      180,
      "prompt 1",
    );
    const said = text.splice(0).join("");
    summary.prompt1 = { stopReason: call.stopReason, text: said };
    summary.toolCalled = ((summary.mcpRequests ?? []) as { method: string; ownSession: boolean }[]).some((r) => r.method === "tools/call" && r.ownSession);
    if (wait) summary.waitResultSeen = /kiwi/i.test(said); // false with a waitedMs: Claude gave up on the tool call first
    else summary.listedMock = /mock/i.test(said);
  } else {
    const pong = await within(adapter.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Reply with one word: pong" }] }), 180, "prompt 1");
    summary.prompt1 = { stopReason: pong.stopReason, text: text.splice(0).join("") };

    const echo = await within(
      adapter.agent.request("session/prompt", {
        sessionId,
        // NOTE: not `echo`: Claude Code runs read-only commands without an approval, even in default mode.
        prompt: [{ type: "text", text: "Run `touch probe.txt` with the Bash tool. Do nothing else." }],
      }),
      180,
      "prompt 2",
    );
    summary.prompt2 = { stopReason: echo.stopReason, text: text.splice(0).join("") };
  }
} catch (error) {
  summary.error = error instanceof Error ? { message: error.message, ...(error as { code?: number; data?: unknown }) } : String(error);
} finally {
  summary.updateKinds = [...kinds];
  await stopAdapter(adapter);
  summary.stderrTail = stderr.slice(-20);
  log({ summary });
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nFull log: ${logPath}`);
  process.exit(0); // the timeout timers would keep the script open
}
