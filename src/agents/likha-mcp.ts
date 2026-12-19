// likha's own MCP server, "likha" (docs/SPEC-v2.md, section 4), served over each ACP connection (section 5).
// The agent sees its tools as mcp__likha__<tool>: list_agents, delegate_task, task_status, cancel_task.
import { fromMcpServer } from "@agentclientprotocol/sdk/experimental/mcp-server";
import type { McpServerOptions } from "@agentclientprotocol/sdk/unstable";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { TaskStatus } from "../state/types";
import type { Agent } from "./types";

/** A server for createAcpAgent's `servers` option; the ACP agent adds the session check (`admit`). */
export type ToolServer = Pick<McpServerOptions, "name" | "handler">;

export type DelegateInput = { agent?: string; model?: string; title: string; prompt: string; mode: "review" | "edit"; wait?: boolean };

/** A task as the tools report it: "waiting-approval" is a running child that waits for the user. */
export type TaskState = { taskId: string; status: TaskStatus | "waiting-approval"; result?: string };

/**
 * What the tools need from likha. The store fills `delegate` when it starts (AppProvider), so the
 * server can be built with the agents, before the app.
 */
export type TaskHost = {
  agents: () => Agent[];
  /** Starts a child thread for the parent thread of `sessionId`. An error is a message for the calling agent. */
  delegate: (sessionId: string, input: DelegateInput) => { taskId: string; status: "running" } | { error: string };
  /** The task's state when it ends within `ms`, else null. A task that ends in time wakes no thread: this call has its result. */
  wait: (taskId: string, ms: number) => Promise<TaskState | null>;
  status: (sessionId: string, taskId: string) => TaskState | { error: string };
  /** Cancels a running task and gives its state after the turn has ended; the parent gets no wake-up for it. */
  cancel: (sessionId: string, taskId: string) => Promise<TaskState | { error: string }>;
};

/** A host before the store fills it (and for probes and tests): every task tool answers `error`. */
export function startingHost(agents: () => Agent[], error = "likha is still starting."): TaskHost {
  return { agents, delegate: () => ({ error }), wait: async () => null, status: () => ({ error }), cancel: async () => ({ error }) };
}

const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], ...(isError ? { isError } : {}) });

/** waitMs: how long delegate_task's `wait` blocks, under the agent's MCP tool timeout (SPEC-v2 section 6). */
export function likhaServer(host: TaskHost, { waitMs = 45_000 } = {}): ToolServer {
  const tools = fromMcpServer((_ctx, acp) => {
    const server = new McpServer({ name: "likha", version: "1.0.0" });
    server.registerTool(
      "list_agents",
      {
        description:
          "Lists the coding agents likha can start as a child agent, with their models and permission modes. " +
          "An agent's models are listed once it has run a turn in likha; until then pass no model, or the model id the user names.",
        inputSchema: z.object({}),
      },
      async () => {
        const list = host.agents().map((a) => ({ id: a.id, label: a.label, models: a.models, permissionModes: a.permissions, planMode: a.planMode }));
        return text(JSON.stringify(list));
      },
    );
    server.registerTool(
      "delegate_task",
      {
        description:
          "Starts a child agent on a task, in a new likha thread in the same folder, and returns at once with its taskId. " +
          "Completion wakes this thread with the child's last reply. Do not wait on it or poll it. " +
          "The child gets only `prompt` (none of this conversation), so write the whole task into it. " +
          'mode "review": the child changes no files; "edit": it may change files, with this thread\'s permission mode. ' +
          "No agent or model: this thread's own. See list_agents for the ids. " +
          `wait: true (review only) waits up to ${Math.round(waitMs / 1000)} s and returns the result; a task still running then wakes this thread later as usual.`,
        inputSchema: z.object({
          agent: z.string().optional().describe("Agent id from list_agents"),
          model: z.string().optional().describe("Model id of that agent"),
          title: z.string().describe("A short name for the task, shown in likha"),
          prompt: z.string().describe("The whole task for the child"),
          mode: z.enum(["review", "edit"]),
          wait: z.boolean().optional().describe("Wait for a review task's result, briefly"),
        }),
      },
      async (input) => {
        // admit (createAcpAgent) already refused a call without a session that was declared this server.
        const started = host.delegate(acp.sessionId!, input);
        if ("error" in started) return text(started.error, true);
        return text(JSON.stringify((input.wait && (await host.wait(started.taskId, waitMs))) || started));
      },
    );
    const taskId = z.object({ taskId: z.string().describe("The taskId delegate_task returned") });
    const answer = (state: TaskState | { error: string }) => ("error" in state ? text(state.error, true) : text(JSON.stringify(state)));
    server.registerTool(
      "task_status",
      { description: "The status of a task this thread started: running, waiting-approval, done or failed (with the result), cancelled. Completion wakes this thread anyway; do not poll.", inputSchema: taskId },
      async ({ taskId }) => answer(host.status(acp.sessionId!, taskId)),
    );
    server.registerTool(
      "cancel_task",
      { description: "Cancels a task this thread started and returns its status after the cancel.", inputSchema: taskId },
      async ({ taskId }) => answer(await host.cancel(acp.sessionId!, taskId)),
    );
    return server;
  });
  return { name: "likha", handler: tools.handler };
}
