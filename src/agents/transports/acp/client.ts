// Phase 2, step 4: an Agent that talks ACP to an adapter process (docs/SPEC-phase2.md, sections 4 and 5).
// One process for all threads, one ACP session per thread. The mappings are in ./acp.
import { resolve, sep } from "node:path";
import { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import {
  errorEvent,
  legacyModelOption,
  mapUpdate,
  modelOption,
  parentToolUseId,
  sessionMode,
  startsBackground,
  stopEvent,
  toApprovalRequest,
  toCommands,
  toFormRequest,
  type ModeIds,
  type ParentIdExtractor,
} from "./map";
// NOTE: the unstable entry: its types have mcp/message and "acp" MCP servers (SPEC-v2 section 5). WARN: re-check on an SDK update.
import {
  client,
  McpOverAcpProvider,
  ndJsonStream,
  PROTOCOL_VERSION,
  type ClientConnection,
  type CreateElicitationResponse,
  type McpServer,
  type RequestPermissionResponse,
  type SessionConfigOption,
} from "@agentclientprotocol/sdk/unstable";
import { imageBlock } from "../../../workspace/images";
import type { ToolServer } from "./mcp";
import type { TaskHost } from "../../mcp/habi-server";
import {
  startLocalHttpMcpServer,
  type HttpMcpSlot,
  type LocalHttpMcpServer,
} from "../../mcp/http-server";
import {
  spawnManagedProcess,
  stopProcessGroup,
  type ManagedProcess,
} from "../process";
import { isPastedText, NOT_SIGNED_IN } from "../../types";
import type {
  Agent,
  AgentEvent,
  AgentId,
  ApprovalRequest,
  FormAnswer,
  Limit,
  Model,
  PermissionMode,
  PromptRequest,
  SlashCommand,
  ToolCall,
} from "../../types";

/** The @path words of a prompt that name a file in its folder, as ACP resource links (SPEC-phase2 step 17). */
async function mentionLinks(text: string, cwd: string) {
  const paths = new Set(
    [...text.matchAll(/(?:^|\s)@(\S+)/g)].map((m) =>
      m[1]!.replace(/[.,;:!?)]+$/, ""),
    ),
  );
  const links = await Promise.all(
    [...paths].map(async (path) => {
      const file = resolve(cwd, path);
      const inside = file.startsWith(cwd.endsWith(sep) ? cwd : cwd + sep);
      return inside && (await Bun.file(file).exists())
        ? [
            {
              type: "resource_link" as const,
              name: path,
              uri: pathToFileURL(file).href,
            },
          ]
        : [];
    }),
  );
  return links.flat();
}

export type AcpAgentOptions = {
  id: AgentId;
  label: string;
  /** The adapter, e.g. [process.execPath, ".../claude-agent-acp/dist/index.js"]; a function is asked at each start. */
  command: string[] | (() => string[]);
  env?: Record<string, string>;
  permissions: PermissionMode[];
  planMode: boolean;
  /** The adapter's permission mode ids; omit for claudeModes, pass null when the agent has no permission modes (e.g. pi). */
  modes?: ModeIds | null;
  servers?: ToolServer[]; // MCP servers habi serves over MCP-over-ACP, to sessions whose request has tools: true
  /** Local token-authenticated HTTP MCP server host (SPEC-phase3 step 12c) for agents that take HTTP MCP servers. */
  httpMcp?: { host: TaskHost; waitMs?: number };
  /** Optional custom subagent parent-id extractor; defaults to Claude Code's _meta.claudeCode.parentToolUseId. */
  parentId?: ParentIdExtractor;
  signIn?: string; // how this agent's user signs in, for the "Not signed in" error; Claude's when not given
  startEnv?: () => Promise<Record<string, string>>; // read at each start, e.g. Claude's API key from the keychain
  modelsMs?: number; // how long listModels may take
  lister?: boolean; // made by listModels, for one list
};

// optionId null: cancelled (the turn stopped). form: a questionnaire's answer, with "accept".
type Approval = {
  request: ApprovalRequest;
  answer: (optionId: string | null, form?: FormAnswer) => void;
};
type Turn = {
  threadId: string;
  emit: (event: AgentEvent) => void;
  calls: Map<string, ToolCall>;
  approvals: Approval[]; // open requests; the first one is shown (Thread.approval holds one)
  sessionId?: string;
  cancelled: boolean;
  textId?: string; // the message whose text came last, with nothing after it
  loading?: boolean; // a session/load: its replayed user chunks become "user" events
  prompted: Promise<void>; // resolves when session/prompt is sent, or when the turn ends without it
  markPrompted: () => void;
};
const cancelledOutcome: RequestPermissionResponse = {
  outcome: { outcome: "cancelled" },
};
type Process = {
  connection: ClientConnection;
  managed: ManagedProcess;
  canResume: boolean;
  canLoad?: boolean;
  canList?: boolean;
  canClose: boolean;
  canDelete?: boolean;
  canSteer: boolean;
  servers: McpServer[]; // declared in the mcpServers of a session with tools
};

/** How long an agent with a goal rests before its turn is over. Codex starts the next step within a few ms. */
const GOAL_REST_MS = 1000;
/** How long an agent has to list its models. */
const MODELS_MS = 20_000;

export function createAcpAgent(options: AcpAgentOptions): Agent {
  // tools: declared the servers when made. notice: why a resume failed, shown by the first prompt (open() has no turn).
  // fresh: made by session/new and not prompted yet, so it knows nothing of the thread (audit finding 3).
  type Session = {
    sessionId: string;
    fresh?: boolean;
    mode?: string;
    model?: string;
    modelConfig?: string;
    legacyModel?: boolean;
    effort?: string;
    effortConfig?: string;
    tools: boolean;
    notice?: string;
    background?: boolean; // it started work that goes on after the turn: closing the session would stop that
    active?: boolean; // the agent says it works, also outside a turn of habi (Codex goes on with a goal by itself)
    revoke: () => void; // its tool servers
  };
  const sessions = new Map<string, Session>(); // by thread
  const turns = new Map<string, Turn>(); // by thread
  const bySession = new Map<string, Turn>();
  let commands: SlashCommand[] = [];
  let models: Model[] = []; // the last list a session gave
  let limits: Limit[] = []; // quota/status_update: the account's, not a session's
  let efforts: Model[] = []; // the last session's model's effort levels
  let effortsModel: string | undefined;
  const listeners = new Set<() => void>(); // onChange: commands or models changed
  const changed = () => listeners.forEach((listener) => listener());
  const opening = new Map<string, Promise<Session>>(); // by thread: a session setup in flight (open, or a prompt)
  const closing = new Map<string, Promise<unknown>>(); // by thread: a session/close in flight, so a resume comes after it
  const extractParentId = options.parentId ?? parentToolUseId;
  let httpMcpServer: LocalHttpMcpServer | undefined;

  /** Keeps the session's model and the agent's model list from a configOptions answer/update or legacy `models` block. */
  function noteModels(
    session: Session,
    configOptions: SessionConfigOption[] | null | undefined,
    rawModels?: unknown,
  ) {
    const effort = modelOption(configOptions, "thought_level");
    if (JSON.stringify(effort?.models ?? []) !== JSON.stringify(efforts))
      queueMicrotask(changed);
    efforts = effort?.models ?? [];
    session.effort = effort?.current;
    session.effortConfig = effort?.configId;
    const option = modelOption(configOptions);
    effortsModel = option?.current;
    if (option) {
      if (JSON.stringify(option.models) !== JSON.stringify(models))
        queueMicrotask(changed);
      models = option.models;
      session.model = option.current;
      session.modelConfig = option.configId;
      session.legacyModel = false;
      return;
    }
    const legacy = legacyModelOption(rawModels);
    if (!legacy) return;
    if (JSON.stringify(legacy.models) !== JSON.stringify(models))
      queueMicrotask(changed);
    models = legacy.models;
    session.model = legacy.current ?? session.model;
    session.modelConfig = undefined;
    session.legacyModel = true;
  }
  let started: Promise<Process> | undefined;
  // The adapter that runs now, from its spawn on: dispose and a crash stop its process group even before
  // initialize answers (REVIEW-acp X1, X2).
  let current: ManagedProcess | undefined;
  let disposed = false;
  let nextRequest = 0;
  let lister: Agent | undefined; // a process of its own, only to list the models
  let canSteer: boolean | undefined; // undefined until initialize answers
  const mcp = new McpOverAcpProvider();
  // The live sessions of this process that may call a tool now: declared the servers, and prompted with tools.
  // forget, a prompt without tools, and the process's exit take a session out (REVIEW-acp X4).
  const withTools = new Set<string>();

  /** Sets a tool call's status and shows it. */
  function setStatus(
    turn: Turn,
    toolCallId: string,
    status: ToolCall["status"],
  ) {
    const call = turn.calls.get(toolCallId);
    if (!call) return;
    const changed = { ...call, status };
    turn.calls.set(toolCallId, changed);
    turn.emit({ type: "tool-call", call: changed });
  }

  /** Queues a request; the first one is shown. */
  function ask(
    turn: Turn,
    request: ApprovalRequest,
    answer: Approval["answer"],
  ) {
    turn.approvals.push({ request, answer });
    setStatus(turn, request.toolCallId, "pending");
    if (turn.approvals.length === 1)
      turn.emit({ type: "approval-request", request });
  }

  /** Answers every open request with "cancelled": on cancel, at the end of a turn, on dispose. */
  function dropApprovals(turn: Turn) {
    for (const approval of turn.approvals.splice(0)) approval.answer(null);
  }

  /** Stops the running adapter and its group. Not `started`: one that never answers initialize must stop too (X1). */
  async function stopCurrent() {
    const stopping = current;
    if (!stopping) return;
    await stopping.stop();
    // Until its exit is seen, the next prompt would still go to the dead process.
    await Promise.race([stopping.exited, Bun.sleep(1000)]);
  }

  async function start(): Promise<Process> {
    const extra = (await options.startEnv?.()) ?? {};
    const command =
      typeof options.command === "function"
        ? options.command()
        : options.command; // before process.env is read: finding it can add its folder to PATH
    const managed = spawnManagedProcess(command, {
      ...process.env,
      ...options.env,
      ...extra,
    });
    const { child, exited } = managed;
    current = managed;
    void exited.then(() => {
      started = undefined; // the next prompt starts a new process
      sessions.clear();
      withTools.clear();
      if (current === managed) current = undefined; // NOTE: so dispose never signals a group id the OS may give to another process
      // The adapter is gone, but the agent it started can live on in its group (probe run 2): stop that too.
      if (!disposed && child.pid) void stopProcessGroup(child.pid);
    });

    const connection = client()
      .onNotification("quota/status_update", ({ params }) => {
        limits = params.pools.flatMap((pool) =>
          pool.meters.map((m) => ({
            label: m.label ?? pool.label ?? m.meterId,
            pool: pool.poolId,
            ...(m.window ? { window: m.window } : {}),
            ...(m.usedPercent != null ? { usedPercent: m.usedPercent } : {}),
            ...(m.resetsAt ? { resetsAt: m.resetsAt } : {}),
          })),
        );
        changed();
      })
      .onNotification("session/update", ({ params }) => {
        if (params.update.sessionUpdate === "available_commands_update")
          ((commands = toCommands(params.update.availableCommands)), changed());
        if (params.update.sessionUpdate === "current_mode_update") {
          // Keep the session's mode true, so the next prompt sets the mode again when the thread's mode differs.
          for (const s of sessions.values())
            if (s.sessionId === params.sessionId)
              s.mode = params.update.currentModeId;
        }
        if (params.update.sessionUpdate === "config_option_update") {
          for (const s of sessions.values()) {
            if (s.sessionId !== params.sessionId) continue;
            const before = s.model;
            noteModels(s, params.update.configOptions);
            if (s.model && s.model !== before)
              bySession
                .get(params.sessionId)
                ?.emit({ type: "model", model: s.model });
          }
        }
        const session = [...sessions.values()].find(
          (s) => s.sessionId === params.sessionId,
        );
        if (
          session &&
          (params.update.sessionUpdate === "tool_call" ||
            params.update.sessionUpdate === "tool_call_update") &&
          startsBackground(params.update)
        )
          session.background = true;
        if (session && params.update.sessionUpdate === "session_info_update") {
          const status = (
            params.update._meta?.codex as
              { threadStatus?: { type?: string } } | undefined
          )?.threadStatus;
          if (status) session.active = status.type === "active";
        }
        const turn = bySession.get(params.sessionId);
        if (!turn) return; // NOTE: updates for a thread with no live turn are dropped
        // A subagent's own text is its Task call's output, not the reply (PLAN-inline-subagents phase 3); its thinking is dropped.
        const u = params.update;
        if (turn.loading && u.sessionUpdate === "user_message_chunk")
          return void (
            u.content.type === "text" &&
            turn.emit({ type: "user", text: u.content.text })
          );
        const parent =
          (u.sessionUpdate === "agent_message_chunk" ||
            u.sessionUpdate === "agent_thought_chunk") &&
          extractParentId(u);
        if (parent) {
          const call = turn.calls.get(parent);
          if (
            call &&
            u.sessionUpdate === "agent_message_chunk" &&
            u.content.type === "text"
          ) {
            const changed = {
              ...call,
              output: (call.output ?? "") + u.content.text,
            };
            turn.calls.set(parent, changed);
            turn.emit({ type: "tool-call", call: changed });
          }
          return;
        }
        const event = mapUpdate(
          params.update,
          turn.calls,
          options.modes,
          extractParentId,
        );
        if (!event) return;
        if (event.type === "usage") return turn.emit(event); // not in the transcript, so it separates nothing
        const textId =
          u.sessionUpdate === "agent_message_chunk" && event.type === "text"
            ? (u.messageId ?? undefined)
            : undefined;
        // Two messages in a row: without a break the second goes on in the last line of the first.
        if (turn.textId && textId && textId !== turn.textId)
          turn.emit({ type: "text", delta: "\n\n" });
        turn.textId = textId;
        turn.emit(event);
      })
      .onRequest("mcp/message", mcp.handleRequest)
      .onRequest("session/request_permission", ({ params }) => {
        const turn = bySession.get(params.sessionId);
        if (!turn || turn.cancelled) return cancelledOutcome; // NOTE: habi never answers yes by itself
        const request = toApprovalRequest(params, `approval-${++nextRequest}`);
        // codex-acp asks about an MCP tool with no title: show the call's own.
        request.title ||= turn.calls.get(request.toolCallId)?.title ?? "";
        return new Promise<RequestPermissionResponse>((resolve) => {
          ask(turn, request, (optionId) =>
            resolve(
              optionId
                ? { outcome: { outcome: "selected", optionId } }
                : cancelledOutcome,
            ),
          );
        });
      })
      // Claude's AskUserQuestion (SPEC-phase2 step 14): decline = the user skipped, cancel = the turn stopped.
      .onRequest("elicitation/create", ({ params }) => {
        const turn =
          "sessionId" in params && typeof params.sessionId === "string"
            ? bySession.get(params.sessionId)
            : undefined;
        if (!turn || turn.cancelled || params.mode !== "form")
          return { action: "cancel" as const };
        const request = toFormRequest(params, `approval-${++nextRequest}`);
        return new Promise<CreateElicitationResponse>((resolve) => {
          ask(turn, request, (optionId, form) =>
            resolve(
              optionId === "accept"
                ? { action: "accept", content: form ?? {} }
                : optionId
                  ? { action: "decline" }
                  : { action: "cancel" },
            ),
          );
        });
      })
      .connect(
        ndJsonStream(
          Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
          Readable.toWeb(
            child.stdout!,
          ) as unknown as ReadableStream<Uint8Array>,
        ),
      );

    // Discovery (tools/list) names no session; a tool call must name a session that was declared the server.
    const servers = (options.servers ?? []).map(
      (server) =>
        mcp.registerServer(connection.agent, {
          ...server,
          admit: (request) => {
            if (
              request.method === "tools/call" &&
              !withTools.has(request.requireSession())
            )
              request.rejectSession();
          },
        }).declaration,
    );
    const proc = {
      connection,
      managed,
      canResume: false,
      canClose: false,
      canSteer: false,
      servers,
    };
    // An adapter that exits before it answers ends the startup too, so no prompt waits for ever.
    const stopped = exited.then((exit) =>
      Promise.reject(
        new Error(
          `The agent stopped before it started (${exit.code ?? exit.signal ?? exit.error?.message}).`,
        ),
      ),
    );
    return Promise.race([
      connection.agent.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { elicitation: { form: {} } },
      }),
      stopped,
    ])
      .then((init) => {
        // claude-agent-acp's steering extension: initialize's top-level _meta (v1/acp-agent.js:608-628).
        canSteer =
          (init._meta?.steering as { supported?: boolean } | undefined)
            ?.supported === true;
        return {
          ...proc,
          canResume: Boolean(
            init.agentCapabilities?.sessionCapabilities?.resume,
          ),
          canLoad: Boolean(init.agentCapabilities?.loadSession),
          canList: Boolean(init.agentCapabilities?.sessionCapabilities?.list),
          canClose: Boolean(init.agentCapabilities?.sessionCapabilities?.close),
          canDelete: Boolean(
            init.agentCapabilities?.sessionCapabilities?.delete,
          ),
          canSteer,
        };
      })
      .catch(async (error) => {
        started = undefined; // the next prompt tries again
        try {
          process.kill(-child.pid!, "SIGKILL"); // a process that started but did not initialize
        } catch {}
        return Promise.reject(await managed.formatCrash(error));
      });
  }

  async function run(turn: Turn, request: PromptRequest): Promise<AgentEvent> {
    const proc = await (started ??= start());
    try {
      return await prompt(proc, turn, request);
    } catch (error) {
      throw await proc.managed.formatCrash(error);
    }
  }

  /** Allocates MCP server declarations for one session setup (MCP-over-ACP and/or local HTTP MCP). */
  function allocateMcpServers(
    proc: Process,
    wantTools: boolean | undefined,
  ): {
    mcpServers: McpServer[];
    bind: (sessionId: string) => void;
    revoke: () => void;
  } {
    if (!wantTools) return { mcpServers: [], bind: () => {}, revoke: () => {} };
    const slots: HttpMcpSlot[] = [];
    if (options.httpMcp) {
      httpMcpServer ??= startLocalHttpMcpServer(options.httpMcp.host, {
        waitMs: options.httpMcp.waitMs,
      });
      slots.push(
        httpMcpServer.createSlot((sessionId) => withTools.has(sessionId)),
      );
    }
    return {
      mcpServers: [...proc.servers, ...slots.map((s) => s.declaration)],
      bind: (sessionId) => slots.forEach((s) => s.bind(sessionId)),
      revoke: () => slots.forEach((s) => s.revoke()),
    };
  }

  /** The thread's session: known, in setup (open, or another call), or set up now: resume, else load (step 12b), else new. No prompt. */
  function sessionFor(
    proc: Process,
    threadId: string,
    { cwd, sessionId: saved, tools }: Omit<PromptRequest, "text">,
  ): Promise<Session> {
    const known = sessions.get(threadId);
    if (known) return Promise.resolve(known);
    const pending = opening.get(threadId);
    if (pending) return pending;
    const setup = (async () => {
      await closing.get(threadId);
      // Declared on new, resume, and load: a reopened session has only the servers its setup request names.
      const agent = proc.connection.agent;
      let reason = "";
      // After a restart the thread has a saved session but this process does not know it yet.
      if (saved) {
        reason = "the agent cannot resume sessions";
        if (proc.canResume) {
          const alloc = allocateMcpServers(proc, tools);
          try {
            const resumed = await agent.request("session/resume", {
              sessionId: saved,
              cwd,
              mcpServers: alloc.mcpServers,
            });
            alloc.bind(saved);
            const session: Session = {
              sessionId: saved,
              mode: resumed.modes?.currentModeId,
              tools: alloc.mcpServers.length > 0,
              revoke: alloc.revoke,
            };
            noteModels(
              session,
              resumed.configOptions,
              (resumed as { models?: unknown }).models,
            );
            return session;
          } catch (error) {
            alloc.revoke();
            reason = error instanceof Error ? error.message : String(error);
          }
        } else if (proc.canLoad) {
          // Step 12b: agents with loadSession but no session/resume (e.g. Gemini CLI) reopen via session/load.
          // No turn is registered in bySession during this call, so replayed history chunks are dropped cleanly.
          const alloc = allocateMcpServers(proc, tools);
          try {
            const loaded = await agent.request("session/load", {
              sessionId: saved,
              cwd,
              mcpServers: alloc.mcpServers,
            });
            alloc.bind(saved);
            const session: Session = {
              sessionId: saved,
              mode: loaded.modes?.currentModeId,
              tools: alloc.mcpServers.length > 0,
              revoke: alloc.revoke,
            };
            noteModels(
              session,
              loaded.configOptions,
              (loaded as { models?: unknown }).models,
            );
            return session;
          } catch (error) {
            alloc.revoke();
            reason = error instanceof Error ? error.message : String(error);
          }
        }
      }
      const alloc = allocateMcpServers(proc, tools);
      try {
        const made = await agent.request("session/new", {
          cwd,
          mcpServers: alloc.mcpServers,
        });
        alloc.bind(made.sessionId);
        const session: Session = {
          sessionId: made.sessionId,
          fresh: true,
          mode: made.modes?.currentModeId,
          tools: alloc.mcpServers.length > 0,
          revoke: alloc.revoke,
        };
        if (reason)
          session.notice = `Could not resume the earlier session (${reason}). This is a new session; the agent does not remember this thread.`;
        noteModels(
          session,
          made.configOptions,
          (made as { models?: unknown }).models,
        );
        return session;
      } catch (error) {
        alloc.revoke();
        throw error;
      }
    })();
    // Kept only while this process runs: an exit clears sessions, and a session of a gone process is no use.
    const tracked = setup
      .then(
        (session) => (
          current?.child === proc.managed.child &&
            sessions.set(threadId, session),
          session
        ),
      )
      .finally(() => opening.delete(threadId));
    opening.set(threadId, tracked);
    return tracked;
  }

  async function prompt(
    proc: Process,
    turn: Turn,
    request: PromptRequest,
  ): Promise<AgentEvent> {
    const {
      text,
      images,
      permission,
      plan,
      sessionId: saved,
      model,
      effort,
      tools,
    } = request;
    const agent = proc.connection.agent;
    const resuming = Boolean(saved) && !sessions.has(turn.threadId);
    if (resuming) turn.emit({ type: "resuming", on: true });
    const session = await sessionFor(proc, turn.threadId, request);
    if (resuming) turn.emit({ type: "resuming", on: false });
    if (session.notice)
      (turn.emit({ type: "notice", text: session.notice }),
        delete session.notice);
    // A new session can start in "auto", so the mode is set before the prompt whenever it differs.
    // When options.modes is null (e.g. pi), sessionMode returns undefined and session/set_mode is never sent.
    const mode = sessionMode(permission, plan, options.modes);
    if (mode !== undefined && session.mode !== mode && !turn.cancelled) {
      await agent.request("session/set_mode", {
        sessionId: session.sessionId,
        modeId: mode,
      });
      session.mode = mode;
    }
    // The thread's model, as for the mode: set before the prompt whenever it differs (SPEC-v2 step 3).
    if (
      model &&
      (session.modelConfig || session.legacyModel) &&
      session.model !== model &&
      !turn.cancelled
    ) {
      if (models.some((m) => m.id === model)) {
        if (session.modelConfig) {
          const set = await agent.request("session/set_config_option", {
            sessionId: session.sessionId,
            configId: session.modelConfig,
            value: model,
          });
          session.model = model;
          noteModels(session, set.configOptions);
        } else {
          await agent.request("session/set_model", {
            sessionId: session.sessionId,
            modelId: model,
          });
          session.model = model;
        }
      } else
        turn.emit({
          type: "notice",
          text: `The agent does not offer the model ${model}; this turn uses ${session.model}.`,
        });
    }
    if (session.model && session.model !== model)
      turn.emit({ type: "model", model: session.model });
    // The effort after the model: its levels depend on the model (claude-agent-acp's session-effort.js).
    if (
      effort &&
      session.effortConfig &&
      session.effort !== effort &&
      !turn.cancelled
    ) {
      if (efforts.some((e) => e.id === effort)) {
        const set = await agent.request("session/set_config_option", {
          sessionId: session.sessionId,
          configId: session.effortConfig,
          value: effort,
        });
        noteModels(session, set.configOptions);
        session.effort = effort;
      } else
        turn.emit({
          type: "notice",
          text: `The agent does not offer the effort ${effort}; this turn uses ${session.effort}.`,
        });
    }
    const context = session.fresh
      ? (request.fullContext ?? request.context)
      : request.context;
    let pastes = 0;
    // Built before the cancel check: no await may sit between it and session/prompt, or a cancel in between is lost.
    const prompt = [
      ...(context ? [{ type: "text" as const, text: context }] : []),
      ...(text.trim() ? [{ type: "text" as const, text }] : []),
      ...(await mentionLinks(text, request.cwd)),
      ...(await Promise.all(
        (images ?? []).map((a) =>
          isPastedText(a)
            ? {
                type: "resource" as const,
                resource: {
                  uri: `habi:paste/${++pastes}`,
                  text: a.text,
                  mimeType: "text/plain",
                },
              }
            : imageBlock(a),
        ),
      )),
    ];
    if (turn.cancelled) return { type: "done", reason: "cancelled" }; // never prompted, so nothing to cancel
    turn.sessionId = session.sessionId;
    if (session.tools && tools) withTools.add(session.sessionId);
    else withTools.delete(session.sessionId);
    bySession.set(session.sessionId, turn);
    session.fresh = false;
    if (context) turn.emit({ type: "context-sent" }); // just before session/prompt: no await between them
    // Only now: Claude Code keeps a session from its first prompt, so an unprompted id could not be resumed.
    if (session.sessionId !== saved)
      turn.emit({ type: "session", sessionId: session.sessionId });
    const result = agent.request<{
      stopReason: Parameters<typeof stopEvent>[0];
    }>("session/prompt", { sessionId: session.sessionId, prompt });
    turn.markPrompted();
    const end = stopEvent((await result).stopReason);
    return request.goal && end.type === "done" && end.reason === "end"
      ? goOn(proc, turn, session)
      : end;
  }

  /**
   * Codex ends the prompt after one step of a goal and takes the next steps by itself. They belong to habi's turn, which
   * so shows them, asks for their approvals, and can stop them. It is over when the agent rests for a moment.
   */
  async function goOn(
    proc: Process,
    turn: Turn,
    session: Session,
  ): Promise<AgentEvent> {
    if (session.active === undefined) return { type: "done", reason: "end" }; // it does not tell: Claude, whose turn is the whole goal
    for (
      let rest = Date.now() + GOAL_REST_MS;
      session.active || (!turn.cancelled && Date.now() < rest);
      await Bun.sleep(50)
    ) {
      if (current !== proc.managed) throw new Error("The agent stopped.");
      if (session.active) rest = Date.now() + GOAL_REST_MS;
    }
    return { type: "done", reason: turn.cancelled ? "cancelled" : "end" };
  }

  /** Takes the models from a new session, which is removed again: OpenCode keeps an empty one in its history. */
  async function readModels(cwd: string) {
    const { connection, managed, canClose, canDelete } = await (started ??=
      start());
    try {
      const made = await connection.agent.request("session/new", {
        cwd,
        mcpServers: [],
      });
      const found =
        modelOption(made.configOptions) ??
        legacyModelOption((made as { models?: unknown }).models);
      if (found) models = found.models;
      if (canDelete || canClose)
        await connection.agent
          .request(canDelete ? "session/delete" : "session/close", {
            sessionId: made.sessionId,
          })
          .catch(() => {}); // the list is here either way
    } catch (error) {
      throw await managed.formatCrash(error);
    }
  }

  /** Sends the steer; the adapter answers promptRequired until it has queued the prompt we just sent. */
  async function sendSteer(
    proc: Process,
    turn: Turn,
    text: string,
  ): Promise<boolean> {
    // shortcut: 10 tries 100 ms apart cover the adapter's start of a turn; a slower start queues the steer.
    for (let i = 0; i < 10; i++) {
      if (turn.cancelled || turns.get(turn.threadId) !== turn) return false;
      const result = await proc.connection.agent.request<{ outcome?: string }>(
        "_session/steering",
        {
          sessionId: turn.sessionId,
          prompt: [{ type: "text", text }],
          _meta: { steering: { idleBehavior: "promptRequired" } }, // no running turn: start nothing (v1/acp-agent.js:1966-2052)
        },
      );
      if (result.outcome === "injected") return true;
      await Bun.sleep(100);
    }
    return false;
  }

  return {
    id: options.id,
    label: options.label,
    permissions: options.permissions,
    planMode: options.planMode,
    get commands() {
      return commands;
    },
    get models() {
      return models;
    },
    get efforts() {
      return efforts;
    },
    get effortsModel() {
      return effortsModel;
    },
    get limits() {
      return limits;
    },
    get canSteer() {
      return canSteer !== false; // before initialize: try, and queue if the agent cannot
    },

    async open(request) {
      if (
        disposed ||
        turns.has(request.threadId) ||
        sessions.has(request.threadId)
      )
        return;
      try {
        await sessionFor(
          await (started ??= start()),
          request.threadId,
          request,
        );
      } catch {} // the next prompt meets the same error and shows it
    },

    async listModels(cwd) {
      if (disposed || lister) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // An agent no thread uses gets a process only for this, so none stays in memory for a look at the picker.
        if (!started && !options.lister) {
          lister = createAcpAgent({
            ...options,
            servers: undefined,
            httpMcp: undefined,
            lister: true,
          });
          await lister.listModels!(cwd);
          if (lister.models.length) models = lister.models;
        } else
          await Promise.race([
            readModels(cwd),
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error(`${options.label} did not answer.`)),
                options.modelsMs ?? MODELS_MS,
              );
            }),
          ]);
        changed();
      } catch (error) {
        const event = errorEvent(error, options.signIn);
        throw event.type === "error" && event.kind === "auth"
          ? new Error(NOT_SIGNED_IN)
          : error;
      } finally {
        clearTimeout(timer);
        const done = lister;
        lister = undefined;
        await done?.dispose();
      }
    },

    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    async prompt(request, outer) {
      if (disposed) return; // REVIEW-acp X3: habi is quitting; no new process, no event
      const emit = (event: AgentEvent) => void (disposed || outer(event)); // no event after dispose, also from updates
      if (turns.has(request.threadId))
        return emit({
          type: "error",
          message: "A turn is already running in this thread.",
          kind: "other",
        });
      let markPrompted!: () => void;
      const prompted = new Promise<void>((resolve) => (markPrompted = resolve));
      const turn: Turn = {
        threadId: request.threadId,
        emit,
        calls: new Map(),
        approvals: [],
        cancelled: false,
        prompted,
        markPrompted,
      };
      turns.set(request.threadId, turn);
      let last: AgentEvent;
      try {
        last = await run(turn, request);
      } catch (error) {
        last = errorEvent(error, options.signIn);
      } finally {
        turn.markPrompted(); // a steer that waits for the prompt gives up
        dropApprovals(turn);
        turns.delete(request.threadId);
        if (turn.sessionId) bySession.delete(turn.sessionId);
        const session = sessions.get(request.threadId);
        if (
          session &&
          [...turn.calls.values()].some((c) => c.status === "running")
        )
          session.background = true;
      }
      emit(last);
    },

    async listSessions(cwd) {
      if (disposed) return [];
      const proc = await (started ??= start());
      if (!proc.canList) return [];
      try {
        // shortcut: the first page only (claude-agent-acp's page is 50 sessions), follow nextCursor if that is too few.
        const { sessions: found } = await proc.connection.agent.request(
          "session/list",
          { cwd },
        );
        return found.map((s) => ({
          sessionId: s.sessionId,
          ...(s.title ? { title: s.title } : {}),
          ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}),
        }));
      } catch (error) {
        throw await proc.managed.formatCrash(error);
      }
    },

    async load(request, outer) {
      if (disposed) return;
      const emit = (event: AgentEvent) => void (disposed || outer(event));
      const sessionId = request.sessionId!;
      const turn: Turn = {
        threadId: request.threadId,
        emit,
        calls: new Map(),
        approvals: [],
        cancelled: false,
        loading: true,
        sessionId,
        prompted: Promise.resolve(),
        markPrompted: () => {},
      };
      try {
        const proc = await (started ??= start());
        if (!proc.canLoad)
          return emit({
            type: "error",
            message: "The agent cannot open earlier sessions.",
            kind: "other",
          });
        const alloc = allocateMcpServers(proc, request.tools);
        bySession.set(sessionId, turn);
        let loaded;
        try {
          loaded = await proc.connection.agent.request("session/load", {
            sessionId,
            cwd: request.cwd,
            mcpServers: alloc.mcpServers,
          });
          alloc.bind(sessionId);
        } catch (error) {
          alloc.revoke();
          throw error;
        }
        const session: Session = {
          sessionId,
          mode: loaded.modes?.currentModeId,
          tools: alloc.mcpServers.length > 0,
          revoke: alloc.revoke,
        };
        noteModels(
          session,
          loaded.configOptions,
          (loaded as { models?: unknown }).models,
        );
        sessions.set(request.threadId, session);
      } catch (error) {
        emit(errorEvent(error, options.signIn));
      } finally {
        if (bySession.get(sessionId) === turn) bySession.delete(sessionId);
      }
    },

    async steer(threadId, text) {
      const turn = turns.get(threadId);
      if (!turn || turn.cancelled) return false;
      // A turn that is still starting (the process, session/resume, set_mode) gets the steer once its prompt is sent.
      await turn.prompted;
      if (!turn.sessionId || !started) return false;
      try {
        const proc = await started;
        return proc.canSteer && (await sendSteer(proc, turn, text));
      } catch {
        return false; // the caller queues the prompt instead
      }
    },

    respond(threadId, requestId, optionId, form) {
      const turn = turns.get(threadId);
      const approval = turn?.approvals[0];
      if (!turn || approval?.request.id !== requestId) return;
      const option = approval.request.options.find((o) => o.id === optionId);
      if (!option) return;
      turn.approvals.shift();
      approval.answer(optionId, form);
      setStatus(
        turn,
        approval.request.toolCallId,
        option.kind === "reject" ? "rejected" : "running",
      );
      // NOTE: a microtask, because the store clears Thread.approval right after respond() returns.
      const next = turn.approvals[0];
      if (next)
        queueMicrotask(
          () =>
            turn.approvals[0] === next &&
            turn.emit({ type: "approval-request", request: next.request }),
        );
    },

    cancel(threadId) {
      const turn = turns.get(threadId);
      if (!turn || turn.cancelled) return;
      turn.cancelled = true;
      // Before the prompt is sent, run() stops by itself; after, the adapter ends the turn with "cancelled".
      // Then open requests are answered "cancelled", in the order probe run 2 verified (v1/acp-agent.js:7598-7609).
      if (!turn.sessionId || !started) return dropApprovals(turn);
      void started
        .then(({ connection }) =>
          connection.agent.notify("session/cancel", {
            sessionId: turn.sessionId!,
          }),
        )
        .catch(() => {})
        .finally(() => dropApprovals(turn));
    },

    forget(threadId) {
      const session = sessions.get(threadId);
      sessions.delete(threadId);
      if (session) withTools.delete(session.sessionId);
      if (!session || !started) return;
      void started
        .then((proc) =>
          proc.canClose
            ? proc.connection.agent.request("session/close", {
                sessionId: session.sessionId,
              })
            : undefined,
        )
        .catch(() => {}); // the thread is gone either way
    },

    async release(threadId) {
      const proc = await started?.catch(() => undefined);
      const session = sessions.get(threadId);
      if (!proc || !session) return true;
      if (
        turns.has(threadId) ||
        session.background ||
        session.active ||
        !proc.canClose ||
        !(proc.canResume || proc.canLoad)
      )
        return false;
      sessions.delete(threadId);
      withTools.delete(session.sessionId);
      session.revoke();
      const closed = proc.connection.agent
        .request("session/close", { sessionId: session.sessionId })
        .catch(() => {}) // the next prompt resumes it, or says why it cannot
        .finally(() => closing.delete(threadId));
      closing.set(threadId, closed);
      await closed;
      return true;
    },

    async dispose() {
      disposed = true;
      for (const turn of turns.values()) dropApprovals(turn);
      await Promise.all([stopCurrent(), lister?.dispose()]);
      await httpMcpServer?.close();
      httpMcpServer = undefined;
    },
    // After a sign-in change (SPEC-providers): the next prompt starts a new process, which resumes saved sessions.
    restart: stopCurrent,
  };
}
