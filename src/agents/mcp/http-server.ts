// Local loopback HTTP MCP server for habi's orchestration tools (SPEC-phase3 step 12c, decision D5).
// Binds strictly to 127.0.0.1 on an ephemeral port with a random bearer token, for ACP agents that
// take HTTP MCP servers (Antigravity, Gemini CLI, OpenCode) rather than the MCP-over-ACP transport.
import { createMcpHandler } from "@modelcontextprotocol/server";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { McpServer } from "@agentclientprotocol/sdk/unstable";
import { createHabiMcpServer, type TaskHost } from "./habi-server";

export type HttpMcpSlot = {
  /** ACP `mcpServers` declaration of type "http" with bearer auth header. */
  readonly declaration: McpServer;
  /** Binds the ACP sessionId once session/new, session/resume, or session/load answers. */
  bind: (sessionId: string) => void;
  /** Drops the slot (e.g. if session setup fails). */
  revoke: () => void;
};

export type LocalHttpMcpServer = {
  readonly baseUrl: string;
  readonly token: string;
  createSlot: (isAdmitted: (sessionId: string) => boolean) => HttpMcpSlot;
  close: () => Promise<void>;
};

type SlotState = {
  sessionId?: string;
  isAdmitted: (sessionId: string) => boolean;
};

function tokenMatches(actual: string | null, expected: string): boolean {
  if (!actual || !actual.startsWith("Bearer ")) return false;
  const provided = actual.slice("Bearer ".length);
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Starts a per-agent loopback HTTP MCP server guarded by a random 256-bit bearer token. */
export function startLocalHttpMcpServer(
  host: TaskHost,
  opts?: { waitMs?: number },
): LocalHttpMcpServer {
  const token = randomBytes(32).toString("hex");
  const slots = new Map<string, SlotState>();
  // OpenCode keeps MCP servers per folder, not per session: a call can come in on another session's slot. It names its
  // session in each call, and that name decides who calls (and whether it may).
  const callers = new WeakMap<Request, string>();

  const handler = createMcpHandler((ctx) => {
    const req = ctx.requestInfo;
    const slotId = req ? new URL(req.url).pathname.replace(/^\/mcp\//, "") : "";
    const slot = slots.get(slotId);
    return createHabiMcpServer(
      host,
      () => (req && callers.get(req)) ?? slot?.sessionId ?? "",
      opts,
    );
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0, // Bun's 10 s would cut a delegate_task that waits (Codex then gets an error)
    async fetch(request) {
      if (!tokenMatches(request.headers.get("authorization"), token)) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }

      const path = new URL(request.url).pathname;
      if (!path.startsWith("/mcp/")) {
        return new Response(JSON.stringify({ error: "Not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      const slotId = path.slice("/mcp/".length);
      const slot = slots.get(slotId);
      if (!slot) {
        return new Response(JSON.stringify({ error: "Unknown MCP session" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }

      // Inspect JSON-RPC POSTs so tools/call requires an admitted live session (matching MCP-over-ACP).
      if (request.method === "POST") {
        let parsedBody: unknown;
        try {
          parsedBody = await request.json();
        } catch {
          return new Response(JSON.stringify({ error: "Invalid JSON" }), {
            status: 400,
            headers: { "content-type": "application/json" },
          });
        }
        // One message per POST. A batch would hide its calls from the session check below: MCP 2025-06-18 removed
        // batches, and habi refuses them for the older versions the SDK still negotiates too.
        if (
          typeof parsedBody !== "object" ||
          parsedBody === null ||
          Array.isArray(parsedBody)
        ) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32600,
                message:
                  "Invalid Request: send one JSON-RPC message, not a batch.",
              },
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        }
        const rpc = parsedBody as {
          id?: unknown;
          method?: string;
          params?: { _meta?: Record<string, unknown> };
        };
        const named = rpc.params?._meta?.["ai.opencode/sessionID"];
        const sessionId = typeof named === "string" ? named : slot.sessionId;
        if (sessionId) callers.set(request, sessionId);
        if (
          rpc.method === "tools/call" &&
          (!sessionId || !slot.isAdmitted(sessionId))
        ) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: rpc.id ?? null,
              error: {
                code: -32001,
                message: "Session is not permitted to call habi tools.",
              },
            }),
            { status: 403, headers: { "content-type": "application/json" } },
          );
        }
        return handler.fetch(request, { parsedBody });
      }

      return handler.fetch(request);
    },
  });

  const baseUrl = `http://127.0.0.1:${server.port}`;

  return {
    baseUrl,
    token,
    createSlot(isAdmitted) {
      const slotId = randomBytes(16).toString("hex");
      const state: SlotState = { isAdmitted };
      slots.set(slotId, state);
      const declaration: McpServer = {
        type: "http",
        name: "habi",
        url: `${baseUrl}/mcp/${slotId}`,
        headers: [{ name: "Authorization", value: `Bearer ${token}` }],
      };
      return {
        declaration,
        bind: (sessionId) => void (state.sessionId = sessionId),
        revoke: () => void slots.delete(slotId),
      };
    },
    async close() {
      slots.clear();
      await handler.close();
      server.stop(true);
    },
  };
}
