// likha's own MCP server, "likha" (docs/SPEC-v2.md, section 4), served over each ACP connection (section 5).
// The agent sees its tools as mcp__likha__<tool>. Step 5: list_agents; steps 6 and 7 add the task tools.
import { fromMcpServer } from "@agentclientprotocol/sdk/experimental/mcp-server";
import type { McpServerOptions } from "@agentclientprotocol/sdk/unstable";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Agent } from "./types";

/** A server for createAcpAgent's `servers` option; the ACP agent adds the session check (`admit`). */
export type ToolServer = Pick<McpServerOptions, "name" | "handler">;

/** agents() is read at each call, so the list can be built after the agents that serve it. */
export function likhaServer(agents: () => Agent[]): ToolServer {
  const tools = fromMcpServer(() => {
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
        const list = agents().map((a) => ({ id: a.id, label: a.label, models: a.models, permissionModes: a.permissions, planMode: a.planMode }));
        return { content: [{ type: "text", text: JSON.stringify(list) }] };
      },
    );
    return server;
  });
  return { name: "likha", handler: tools.handler };
}
