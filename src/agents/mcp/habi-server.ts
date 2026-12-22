// Transport-agnostic habi MCP tool server ("habi", docs/SPEC-v2.md section 4).
// Zero ACP/SDK transport imports: ACP binds via transports/acp/mcp.ts, native adapters bind in-process or via stdio/HTTP.
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Agent, TaskStatus } from "../types";

export type DelegateInput = {
  agent?: string;
  model?: string;
  effort?: string;
  worktree?: string;
  title: string;
  prompt: string;
  mode: "review" | "edit";
  wait?: boolean;
};

/** A task as the tools report it: "waiting-approval" is a running child that waits for the user. */
export type TaskState = {
  taskId: string;
  status: TaskStatus | "waiting-approval";
  result?: string;
};

/**
 * What the tools need from habi. The orchestrator engine fills these hooks on startup, so the
 * server can be constructed alongside the agents before the UI mounts.
 */
export type TaskHost = {
  agents: () => Agent[];
  /** Starts a child thread for the parent thread of `sessionId`. An error is a message for the calling agent. */
  delegate: (
    sessionId: string,
    input: DelegateInput,
  ) => { taskId: string; status: "running" } | { error: string };
  /** The task's state when it ends within `ms`, else null. A task that ends in time wakes no thread: this call has its result. */
  wait: (taskId: string, ms: number) => Promise<TaskState | null>;
  status: (sessionId: string, taskId: string) => TaskState | { error: string };
  /** Cancels a running task and gives its state after the turn has ended; the parent gets no wake-up for it. */
  cancel: (
    sessionId: string,
    taskId: string,
  ) => Promise<TaskState | { error: string }>;
};

/** A host before the engine fills it (and for probes and tests): every task tool answers `error`. */
export function startingHost(
  agents: () => Agent[],
  error = "habi is still starting.",
): TaskHost {
  return {
    agents,
    delegate: () => ({ error }),
    wait: async () => null,
    status: () => ({ error }),
    cancel: async () => ({ error }),
  };
}

const text = (value: string, isError = false) => ({
  content: [{ type: "text" as const, text: value }],
  ...(isError ? { isError } : {}),
});

/** For every agent that takes habi's tools: work started another way is invisible in habi. */
const PREFER_HABI =
  "You run inside habi, which shows the user every agent and its approvals. To delegate work, start a subagent or ask " +
  "another agent, always use habi's delegate_task first: not a built-in subagent tool, and not a shell command such as " +
  "`claude` or `codex exec`. Use another way only when the user asks for it or delegate_task cannot do the job, and say so.";

/** Builds the pure habi McpServer for one session (list_agents, delegate_task, task_status, cancel_task). */
export function createHabiMcpServer(
  host: TaskHost,
  getSessionId: () => string,
  { waitMs = 45_000 } = {},
): McpServer {
  const server = new McpServer(
    { name: "habi", version: "1.0.0" },
    { instructions: PREFER_HABI },
  );
  server.registerTool(
    "list_agents",
    {
      description:
        "Lists the coding agents habi can start as a child agent, with their models, effort levels and permission modes. " +
        "An agent's models and efforts are listed once it has run a turn in habi; until then pass no model, or the model id the user names.",
      inputSchema: z.object({}),
    },
    async () => {
      const list = host.agents().map((a) => ({
        id: a.id,
        label: a.label,
        models: a.models,
        efforts: a.efforts ?? [],
        permissionModes: a.permissions,
        planMode: a.planMode,
      }));
      return text(JSON.stringify(list));
    },
  );
  server.registerTool(
    "delegate_task",
    {
      description:
        "Starts a child agent (Claude, Codex or another one of list_agents) on a task, in a new habi thread, and returns at once with its taskId. " +
        "Use this first to delegate or start a subagent, not a built-in subagent tool or a shell command such as `claude` or `codex exec`: " +
        "the user sees and approves in habi only what starts here. " +
        "The child works in this thread's folder; for a separate branch, make a git worktree first and pass its path as `worktree`. " +
        "Completion wakes this thread with the child's last reply. Do not wait on it or poll it. " +
        "The child gets only `prompt` (none of this conversation), so write the whole task into it. " +
        'mode "review": the child changes no files; "edit": it may change files, with this thread\'s permission mode. ' +
        "No agent or model: this thread's own. See list_agents for the ids. " +
        `wait: true (review only) waits up to ${Math.round(waitMs / 1000)} s and returns the result; a task still running then wakes this thread later as usual.`,
      inputSchema: z.object({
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
            "Absolute path of an existing git worktree of this project",
          ),
        title: z.string().describe("A short name for the task, shown in habi"),
        prompt: z.string().describe("The whole task for the child"),
        mode: z.enum(["review", "edit"]),
        wait: z
          .boolean()
          .optional()
          .describe("Wait for a review task's result, briefly"),
      }),
    },
    async (input) => {
      const started = host.delegate(getSessionId(), input);
      if ("error" in started) return text(started.error, true);
      return text(
        JSON.stringify(
          (input.wait && (await host.wait(started.taskId, waitMs))) || started,
        ),
      );
    },
  );
  const taskId = z.object({
    taskId: z.string().describe("The taskId delegate_task returned"),
  });
  const answer = (state: TaskState | { error: string }) =>
    "error" in state ? text(state.error, true) : text(JSON.stringify(state));
  server.registerTool(
    "task_status",
    {
      description:
        "The status of a task this thread started: running, waiting-approval, done or failed (with the result), cancelled. Completion wakes this thread anyway; do not poll.",
      inputSchema: taskId,
    },
    async ({ taskId }) => answer(host.status(getSessionId(), taskId)),
  );
  server.registerTool(
    "cancel_task",
    {
      description:
        "Cancels a task this thread started and returns its status after the cancel.",
      inputSchema: taskId,
    },
    async ({ taskId }) => answer(await host.cancel(getSessionId(), taskId)),
  );
  return server;
}
