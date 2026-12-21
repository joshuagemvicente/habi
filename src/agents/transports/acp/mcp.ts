// MCP-over-ACP transport wrapper around likha's transport-agnostic MCP server (src/agents/mcp/likha-server.ts).
import { fromMcpServer } from "@agentclientprotocol/sdk/experimental/mcp-server";
import type { McpServerOptions } from "@agentclientprotocol/sdk/unstable";
import { createLikhaMcpServer, type TaskHost } from "../../mcp/likha-server";

/** A server for createAcpAgent's `servers` option; the ACP client adds the session admission check (`admit`). */
export type ToolServer = Pick<McpServerOptions, "name" | "handler">;

/** Wraps likha's MCP tools for MCP-over-ACP (`mcpServers` of type "acp"). */
export function likhaServer(host: TaskHost, opts?: { waitMs?: number }): ToolServer {
  const tools = fromMcpServer((_ctx, acp) => createLikhaMcpServer(host, () => acp.sessionId!, opts));
  return { name: "likha", handler: tools.handler };
}
