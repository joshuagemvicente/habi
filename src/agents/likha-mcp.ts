// likha's own MCP server, "likha" (docs/SPEC-v2.md, section 4), served over each ACP connection (section 5).
// The agent sees its tools as mcp__likha__<tool>. Step 5: list_agents; step 6: delegate_task; step 7 adds the rest.
import { fromMcpServer } from "@agentclientprotocol/sdk/experimental/mcp-server";
import type { McpServerOptions } from "@agentclientprotocol/sdk/unstable";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Agent } from "./types";

/** A server for createAcpAgent's `servers` option; the ACP agent adds the session check (`admit`). */
export type ToolServer = Pick<McpServerOptions, "name" | "handler">;

export type DelegateInput = { agent?: string; model?: string; title: string; prompt: string; mode: "review" | "edit" };

/**
 * What the tools need from likha. The store fills `delegate` when it starts (AppProvider), so the
 * server can be built with the agents, before the app.
 */
export type TaskHost = {
  agents: () => Agent[];
  /** Starts a child thread for the parent thread of `sessionId`. An error is a message for the calling agent. */
  delegate: (sessionId: string, input: DelegateInput) => { taskId: string; status: "running" } | { error: string };
};

const text = (value: string, isError = false) => ({ content: [{ type: "text" as const, text: value }], ...(isError ? { isError } : {}) });

export function likhaServer(host: TaskHost): ToolServer {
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
          "No agent or model: this thread's own. See list_agents for the ids.",
        inputSchema: z.object({
          agent: z.string().optional().describe("Agent id from list_agents"),
          model: z.string().optional().describe("Model id of that agent"),
          title: z.string().describe("A short name for the task, shown in likha"),
          prompt: z.string().describe("The whole task for the child"),
          mode: z.enum(["review", "edit"]),
        }),
      },
      async (input) => {
        // admit (createAcpAgent) already refused a call without a session that was declared this server.
        const started = host.delegate(acp.sessionId!, input);
        return "error" in started ? text(started.error, true) : text(JSON.stringify(started));
      },
    );
    return server;
  });
  return { name: "likha", handler: tools.handler };
}
