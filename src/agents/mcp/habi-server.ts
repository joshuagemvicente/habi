// Transport-agnostic habi MCP tool server ("habi", docs/SPEC-v2.md section 4).
// Zero ACP/SDK transport imports: ACP binds via transports/acp/mcp.ts, native adapters bind in-process or via stdio/HTTP.
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import pkg from "../../../package.json";
import { clip, TASK_LIMITS } from "../../state/tasks";
import type { QueueReason } from "../../state/types";
import type { Agent, TaskStatus } from "../types";
import { guideNames, guides, isGuide } from "./guides";

export type DelegateInput = {
  requestId: string;
  agent?: string;
  model?: string;
  effort?: string;
  worktree?: string;
  title: string;
  prompt: string;
  mode: "review" | "edit";
  wait?: boolean;
};
export type SendInput = { requestId: string; taskId: string; prompt: string };

/** Why a call was refused. In each case nothing was started, sent or stopped. */
export type HostError = {
  error: string; // for the calling agent: what is wrong and what to do
  code:
    | "starting"
    | "stopping"
    | "unknown_caller"
    | "child_thread"
    | "invalid_input"
    | "unknown_agent"
    | "unknown_model"
    | "unknown_effort"
    | "invalid_worktree"
    | "queue_full"
    | "not_saved"
    | "request_conflict"
    | "unknown_task"
    | "task_deleted"
    | "task_cancelling"
    | "agent_unavailable"
    | "plan_mode";
};

/**
 * What stops a review child from changing files, beside the instruction that every one gets. None is a sandbox.
 * agent-plan-mode: the agent's own plan mode. agent-supervised-mode: it has none, so its supervised mode asks the user
 * (or refuses). instructions-only: habi can set no mode on it.
 */
export type ReviewEnforcement =
  "agent-plan-mode" | "agent-supervised-mode" | "instructions-only";
export const reviewEnforcement = (
  a: Pick<Agent, "planMode" | "permissions">,
): ReviewEnforcement =>
  a.planMode
    ? "agent-plan-mode"
    : a.permissions.includes("supervised")
      ? "agent-supervised-mode"
      : "instructions-only";

/** A task as the tools report it. waiting-approval: it runs, and waits for the user. cancelling: its agent has not confirmed the stop. */
export type TaskState = {
  taskId: string;
  status: TaskStatus | "waiting-approval" | "cancelling";
  result?: string; // of run `run`
  waitingFor?: QueueReason; // while queued
  waitingOn?: string;
  title: string;
  run: number;
  runs: { run: number; status: TaskStatus; acceptedAt?: string }[];
  agent: string;
  model?: string;
  effort?: string;
  mode: "review" | "edit";
  reviewEnforcement?: ReviewEnforcement;
  folder: string;
  acceptedRun?: number; // the run that this call, or the first one with its requestId, asked for
  duplicate?: true; // an earlier call had this requestId: nothing new was started
};

export type CallerContext = {
  thread: {
    id: string;
    title: string;
    agent: string;
    model?: string;
    effort?: string;
    permissionMode: string;
    planMode: boolean;
    isChildTask: boolean;
  };
  workspace: {
    folder: string;
    root?: string;
    id?: string;
    branch?: string | null;
    state?: string;
    error?: string;
    changed?: { from: string; to: string };
    otherTurnsEditingHere: number;
  };
  tasks: { running: number; queued: number; total: number };
};

/**
 * What the tools need from habi. The orchestrator engine fills these hooks on startup, so the
 * server can be constructed alongside the agents before the UI mounts. The caller is always the thread of
 * `sessionId`: no tool takes a thread id from the agent.
 */
export type TaskHost = {
  agents: () => Agent[];
  context: (sessionId: string) => CallerContext | HostError;
  /** Starts or queues a child thread for the parent thread of `sessionId`, once per requestId. */
  delegate: (
    sessionId: string,
    input: DelegateInput,
  ) => Promise<TaskState | HostError>;
  /** Gives the thread's own child another run, once per requestId. */
  send: (sessionId: string, input: SendInput) => Promise<TaskState | HostError>;
  /** The task's state when it ends, or after `ms`. A task that ends in time wakes no thread: this call has its result. */
  wait: (
    sessionId: string,
    taskId: string,
    ms: number,
  ) => Promise<TaskState | HostError>;
  status: (sessionId: string, taskId: string) => TaskState | HostError;
  /** The thread's own tasks, the newest first. */
  list: (sessionId: string) => TaskState[] | HostError;
  /** Cancels a task and gives its state after the turn has ended; the parent gets no wake-up for it. */
  cancel: (sessionId: string, taskId: string) => Promise<TaskState | HostError>;
};

/** A host before the engine fills it (and for probes and tests): every task tool answers `error`. */
export function startingHost(
  agents: () => Agent[],
  error = "habi is still starting.",
): TaskHost {
  const refuse = (): HostError => ({ code: "starting", error });
  return {
    agents,
    context: refuse,
    delegate: async () => refuse(),
    send: async () => refuse(),
    wait: async () => refuse(),
    status: refuse,
    list: refuse,
    cancel: async () => refuse(),
  };
}

/** What this service can do. A skill checks these names, not version numbers. */
export const FEATURES = [
  "tasks.delegate",
  "tasks.idempotent",
  "tasks.queue",
  "tasks.list",
  "tasks.followup",
  "tasks.cancel",
  "review.instructions",
  "workspaces.existing-path",
] as const;
/** What an agent may look for and not find, and what to do instead. */
export const UNAVAILABLE = {
  "workspaces.create":
    "No tool creates or removes a workspace. Use a git worktree that exists, or ask the user.",
  "workspaces.list":
    "No tool lists workspaces. `git worktree list` in your own shell does.",
  "tasks.steer":
    "A follow-up does not enter a running turn: it is queued as the next run.",
  "approvals.answer": "Only the user answers approvals and questions, in habi.",
  "threads.message": "Only this thread's own tasks can get a message.",
} as const;

// Antigravity writes an answer over about 10 KB to a file and gives the agent only its path.
const RESULT_BYTES = 8_000; // of a result in one answer, as JSON
const SUMMARY = 200;

const text = (value: string, isError = false) => ({
  content: [{ type: "text" as const, text: value }],
  ...(isError ? { isError } : {}),
});
const json = (value: unknown) => text(JSON.stringify(value));
const refusal = (e: HostError) => text(`${e.error} [${e.code}]`, true);

/** The start of `text` from `offset` that fits in RESULT_BYTES. */
function resultPage(text: string, offset: number) {
  let page = clip(text, offset, RESULT_BYTES);
  for (;;) {
    const bytes = Buffer.byteLength(JSON.stringify(page));
    if (bytes <= RESULT_BYTES) return page;
    page = clip(page, 0, Math.floor((page.length * RESULT_BYTES) / bytes));
  }
}

/** One page of a long result, and where the next one starts. */
function answer(state: TaskState | HostError, offset = 0) {
  if ("error" in state) return refusal(state);
  const { taskId, status, result, ...rest } = state;
  if (result === undefined) return json({ taskId, status, ...rest });
  const page = resultPage(result, offset);
  const next = offset + page.length;
  return json({
    taskId,
    status,
    result: page,
    ...(next < result.length
      ? { nextOffset: next, resultLength: result.length }
      : {}),
    ...rest,
  });
}

/** For every agent that takes habi's tools: work started another way is invisible in habi. */
const PREFER_HABI =
  "You run inside habi, which shows the user every agent and its approvals. To delegate work, start a subagent or ask " +
  "another agent, always use habi's delegate_task first: not a built-in subagent tool, and not a shell command such as " +
  "`claude` or `codex exec`. Use another way only when the user asks for it or delegate_task cannot do the job, and say so. " +
  "get_context says what this habi can do, and has a guide for each topic.";

const reads = { readOnlyHint: true, openWorldHint: false };
const requestId = z
  .string()
  .min(1)
  .max(128)
  .describe(
    "An id you make up for this one piece of work. If the answer is lost, repeat the call with the same id: habi then " +
      "returns what it already did. New work needs a new id.",
  );
const prompt = z.string().min(1).max(200_000);

/** Builds the pure habi McpServer for one session. */
export function createHabiMcpServer(
  host: TaskHost,
  getSessionId: () => string,
  { waitMs = 45_000 } = {},
): McpServer {
  const server = new McpServer(
    { name: "habi", version: pkg.version },
    { instructions: PREFER_HABI },
  );
  const taskId = z
    .string()
    .describe("A taskId from delegate_task or list_tasks");

  server.registerTool(
    "get_context",
    {
      description:
        "What this habi can do, and where you are in it: version, features, limits, your own thread, its folder and its task counts. " +
        `With \`guide\` it also returns that guide, which always matches this version: ${guideNames.join(", ")}.`,
      inputSchema: z.object({
        guide: z.string().optional().describe(guideNames.join(" | ")),
      }),
      annotations: reads,
    },
    async ({ guide }) => {
      const context = host.context(getSessionId());
      if ("error" in context) return refusal(context);
      if (guide !== undefined && !isGuide(guide))
        return text(
          `Unknown guide "${guide}". This habi (${pkg.version}) has: ${guideNames.join(", ")}. [unknown_guide]`,
          true,
        );
      return json({
        habiVersion: pkg.version,
        features: FEATURES,
        unavailable: UNAVAILABLE,
        ...context,
        limits: { ...TASK_LIMITS, delegationDepth: 1 },
        guides: guideNames,
        ...(guide ? { guide: { name: guide, text: guides[guide] } } : {}),
      });
    },
  );
  server.registerTool(
    "list_agents",
    {
      description:
        "Lists the coding agents habi can start as a child agent, with their models, effort levels, permission modes and usage limits. " +
        "An agent's models and efforts are listed once it has run a turn in habi (modelsKnown); until then pass no model, or the model id the user names. " +
        "`efforts` belong to the model `effortsModel`; another model can have other levels. " +
        "`reviewEnforcement` says what, beside the instruction, stops a review child from changing files; none is a sandbox.",
      inputSchema: z.object({}),
      annotations: reads,
    },
    async () =>
      json(
        host.agents().map((a) => ({
          id: a.id,
          label: a.label,
          modelsKnown: a.models.length > 0,
          models: a.models,
          efforts: a.efforts ?? [],
          effortsModel: a.effortsModel,
          permissionModes: a.permissions,
          planMode: a.planMode,
          reviewEnforcement: reviewEnforcement(a),
          usageLimits: a.limits ?? [],
        })),
      ),
  );
  server.registerTool(
    "delegate_task",
    {
      description:
        "Starts a child agent (Claude, Codex or another one of list_agents) on a task, in a new habi thread, and returns at once with its taskId. " +
        "Use this first to delegate or start a subagent, not a built-in subagent tool or a shell command such as `claude` or `codex exec`: " +
        "the user sees and approves in habi only what starts here. " +
        "The child works in this thread's folder; for a separate branch, make a git worktree first and pass its path as `worktree`. " +
        'status "queued" means it has not started, and `waitingFor` says why: an edit task waits until your own turn in the same folder ends. ' +
        "Completion wakes this thread with the child's last reply. Do not wait on it or poll it: end your turn. " +
        "The child gets only `prompt` (none of this conversation), so write the whole task into it. " +
        'mode "review": the child is told to change no files; "edit": it may change files, with this thread\'s permission mode. ' +
        "No agent or model: this thread's own. See list_agents for the ids. " +
        `wait: true (review only) waits up to ${Math.round(waitMs / 1000)} s and returns the result; a task still running then wakes this thread later as usual.`,
      inputSchema: z.object({
        requestId,
        agent: z.string().optional().describe("Agent id from list_agents"),
        model: z.string().optional().describe("Model id of that agent"),
        effort: z
          .string()
          .optional()
          .describe("Reasoning effort id of that model, such as medium"),
        worktree: z
          .string()
          .optional()
          .describe(
            "Absolute path of an existing worktree of the same repository. Omit to share the parent checkout and subfolder. Delegation does not create a worktree; use New Thread to create one.",
          ),
        title: z.string().describe("A short name for the task, shown in habi"),
        prompt: prompt.describe("The whole task for the child"),
        mode: z.enum(["review", "edit"]),
        wait: z
          .boolean()
          .optional()
          .describe("Wait for a review task's result, briefly"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true, // an edit child can change files
        idempotentHint: true, // by requestId
      },
    },
    async (input) => {
      const started = await host.delegate(getSessionId(), input);
      if (!input.wait || "error" in started) return answer(started);
      const ended = await host.wait(getSessionId(), started.taskId, waitMs);
      // The task has started: a wait that is refused must not read as "nothing was started".
      if ("error" in ended) return answer(started);
      const { acceptedRun, duplicate } = started;
      return answer(duplicate ? { ...ended, acceptedRun, duplicate } : ended);
    },
  );
  server.registerTool(
    "send_to_task",
    {
      description:
        "Sends a follow-up to a task this thread started: a correction, a question or more work, in the child's own conversation. Use it instead of a second delegate_task for the same work. " +
        "It is one more run of the task, with the same agent and mode. A task that ended starts again now; one that still works gets it after its current run, " +
        "and not at all if that run fails or is cancelled. For something urgent, use cancel_task first. " +
        "It does not answer an approval. The child is told that you wrote it, not the user. Its end wakes this thread, as with delegate_task.",
      inputSchema: z.object({
        requestId,
        taskId,
        prompt: prompt.describe("The follow-up for the child"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async (input) => answer(await host.send(getSessionId(), input)),
  );
  server.registerTool(
    "list_tasks",
    {
      description:
        "Lists the tasks this thread started, the newest first, with their status and the start of the result. Use it to find a taskId again, for example after your context was compacted or habi restarted. Tasks of other threads are not shown.",
      inputSchema: z.object({
        status: z
          .enum([
            "queued",
            "running",
            "waiting-approval",
            "cancelling",
            "done",
            "failed",
            "cancelled",
            "interrupted",
          ])
          .optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Default 20"),
        cursor: z.string().optional().describe("nextCursor of the last page"),
      }),
      annotations: reads,
    },
    async ({ status, limit = 20, cursor }) => {
      const all = host.list(getSessionId());
      if ("error" in all) return refusal(all);
      const from = cursor ? all.findIndex((t) => t.taskId === cursor) + 1 : 0;
      if (cursor && !from)
        return text(
          "This cursor's task was deleted. List again without a cursor. [invalid_cursor]",
          true,
        );
      const rest = all
        .slice(from)
        .filter((t) => status === undefined || t.status === status);
      const page = rest.slice(0, limit);
      return json({
        tasks: page.map(({ result, runs, ...t }) => ({
          ...t,
          runCount: runs.length,
          queuedRuns: runs.filter((r) => r.status === "queued").length,
          acceptedAt: runs[0]?.acceptedAt,
          ...(result ? { resultStart: clip(result, 0, SUMMARY) } : {}),
        })),
        ...(rest.length > limit ? { nextCursor: page.at(-1)!.taskId } : {}),
      });
    },
  );
  server.registerTool(
    "task_status",
    {
      description:
        "The status of a task this thread started: queued (with waitingFor), running, waiting-approval, cancelling, done or failed (with the result), cancelled, or interrupted (habi stopped). " +
        "done means that the turn ended, not that the work is right. Completion wakes this thread anyway; do not poll. A long result comes in pages: pass nextOffset as `offset`.",
      inputSchema: z.object({
        taskId,
        offset: z.number().int().min(0).optional(),
      }),
      annotations: reads,
    },
    async ({ taskId, offset }) =>
      answer(host.status(getSessionId(), taskId), offset),
  );
  server.registerTool(
    "cancel_task",
    {
      description:
        "Cancels a task this thread started, with its queued follow-ups, and returns its status after the cancel. " +
        '"cancelling" means that the agent has not confirmed yet: it may still work. Files it already changed stay changed. A task that has ended keeps its result.',
      inputSchema: z.object({ taskId }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ taskId }) => answer(await host.cancel(getSessionId(), taskId)),
  );
  return server;
}
