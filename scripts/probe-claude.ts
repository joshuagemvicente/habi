// Phase 2, step 2: probe claude-agent-acp the way likha will run it, and log every ACP message.
// The user runs this, not Claude (docs/SPEC-phase2.md, section 3). It sends two small prompts in a new
// empty folder, so it changes none of your files. Claude Code bills these prompts like any other.
//
//   bun scripts/probe-claude.ts            approve the `touch probe.txt` command
//   bun scripts/probe-claude.ts --reject   reject it
//   bun scripts/probe-claude.ts --cancel   cancel the turn while the approval is open
//   bun scripts/probe-claude.ts --node     run the adapter with node, not bun
//   bun scripts/probe-claude.ts --adapter "bun src/agents/fixtures/fake-acp-agent.ts"   a fake agent, no claude
import { client, ndJsonStream, PROTOCOL_VERSION, type AnyMessage, type Stream } from "@agentclientprotocol/sdk";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable, Writable } from "node:stream";

const args = process.argv.slice(2);
const answer = args.includes("--reject") ? "reject" : args.includes("--cancel") ? "cancel" : "allow";
// File paths in --adapter are made absolute: the adapter runs in a new empty folder.
const fakeAdapter = args.includes("--adapter")
  ? args[args.indexOf("--adapter") + 1]!.split(" ").map((part) => (existsSync(part) ? resolve(part) : part))
  : null;

const root = join(import.meta.dir, "..");
mkdirSync(join(root, ".probe"), { recursive: true });
const logPath = join(root, ".probe", `claude-${answer}-${new Date().toISOString().replaceAll(":", "-")}.jsonl`);
const log = (entry: object) => appendFileSync(logPath, JSON.stringify({ at: Date.now(), ...entry }) + "\n");
const summary: Record<string, unknown> = { answer, runtime: args.includes("--node") ? "node" : "bun" };

// The command likha will use: the pinned adapter, under bun (or node with --node).
const adapterJs = join(dirname(createRequire(import.meta.url).resolve("@agentclientprotocol/claude-agent-acp/package.json")), "dist/index.js");
const command = fakeAdapter ?? [args.includes("--node") ? "node" : process.execPath, adapterJs];
const claude = Bun.which("claude");
summary.claudePath = claude ?? "not found: the adapter uses the Claude bundled with the Agent SDK";
if (claude && !fakeAdapter) summary.claudeVersion = (await Bun.$`${claude} --version`.nothrow().text()).trim();

const cwd = mkdtempSync(join(tmpdir(), "likha-probe-"));
const child = spawn(command[0]!, command.slice(1), {
  cwd,
  detached: true, // its own process group, so one kill stops the adapter and the claude it starts
  stdio: ["pipe", "pipe", "pipe"],
  env: { ...process.env, CLAUDE_AGENT_ACP_PROTOCOL: "v1", ...(claude ? { CLAUDE_CODE_EXECUTABLE: claude } : {}) },
});
summary.command = command.join(" ");
summary.pid = child.pid;
const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
const stderr: string[] = [];
child.stderr.on("data", (chunk: Buffer) => {
  stderr.push(...chunk.toString().split("\n").filter(Boolean));
  log({ dir: "stderr", text: chunk.toString() });
});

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
const connection = client()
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
    const kind = answer === "allow" ? "allow_once" : "reject_once";
    const option = params.options.find((o) => o.kind === kind) ?? params.options[0]!;
    return { outcome: { outcome: "selected", optionId: option.optionId } };
  })
  .connect(logged(ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>)));
const agent = connection.agent;

try {
  const init = await within(agent.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} }), 60, "initialize");
  summary.protocolVersion = init.protocolVersion;
  summary.authMethods = init.authMethods?.map((m) => m.id);

  const session = await within(agent.request("session/new", { cwd, mcpServers: [] }), 60, "session/new");
  sessionId = session.sessionId;
  summary.startMode = session.modes?.currentModeId;
  summary.availableModes = session.modes?.availableModes.map((m) => m.id);

  await within(agent.request("session/set_mode", { sessionId, modeId: "default" }), 30, "session/set_mode");
  summary.setModeDefault = "ok";

  const pong = await within(agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "Reply with one word: pong" }] }), 180, "prompt 1");
  summary.prompt1 = { stopReason: pong.stopReason, text: text.splice(0).join("") };

  const echo = await within(
    agent.request("session/prompt", {
      sessionId,
      // NOTE: not `echo`: Claude Code runs read-only commands without an approval, even in default mode.
      prompt: [{ type: "text", text: "Run `touch probe.txt` with the Bash tool. Do nothing else." }],
    }),
    180,
    "prompt 2",
  );
  summary.prompt2 = { stopReason: echo.stopReason, text: text.splice(0).join("") };
} catch (error) {
  summary.error = error instanceof Error ? { message: error.message, ...(error as { code?: number; data?: unknown }) } : String(error);
} finally {
  summary.updateKinds = [...kinds];
  // Quit as likha will: close stdin (the adapter exits on EOF), then kill the process group if it stays.
  connection.close();
  child.stdin.end();
  const code = await Promise.race([exited, Bun.sleep(5000).then(() => "still running" as const)]);
  summary.exitAfterStdinClose = code;
  if (code === "still running") {
    try {
      process.kill(-child.pid!, "SIGTERM");
    } catch {}
    summary.exitAfterKill = await Promise.race([exited, Bun.sleep(5000).then(() => "still running")]);
  }
  // The claude child can outlive the adapter for a short time: record how long until the group is empty.
  const groupStart = Date.now();
  let left = "";
  while ((left = (await Bun.$`pgrep -l -g ${child.pid!}`.nothrow().text()).trim()) && Date.now() - groupStart < 5000) await Bun.sleep(100);
  summary.leftInProcessGroup = left || "none";
  summary.groupEmptyAfterMs = left ? "still running after 5000" : Date.now() - groupStart;
  summary.stderrTail = stderr.slice(-20);
  log({ summary });
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\nFull log: ${logPath}`);
  process.exit(0); // the timeout timers would keep the script open
}
