// MCP-over-ACP transport wrapper around habi's transport-agnostic MCP server (src/agents/mcp/habi-server.ts).
import { fromMcpServer } from "@agentclientprotocol/sdk/experimental/mcp-server";
import type { McpServerOptions } from "@agentclientprotocol/sdk/unstable";
import { createHabiMcpServer, type TaskHost } from "../../mcp/habi-server";

/** A server for createAcpAgent's `servers` option; the ACP client adds the session admission check (`admit`). */
export type ToolServer = Pick<McpServerOptions, "name" | "handler">;

/** Wraps habi's MCP tools for MCP-over-ACP (`mcpServers` of type "acp"). */
export function habiServer(
  host: TaskHost,
  opts?: { waitMs?: number },
): ToolServer {
  const tools = fromMcpServer((_ctx, acp) =>
    createHabiMcpServer(host, () => acp.sessionId!, opts),
  );
  return { name: "habi", handler: tools.handler };
}
