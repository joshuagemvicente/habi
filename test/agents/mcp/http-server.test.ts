import { afterEach, describe, expect, test } from "bun:test";
import {
  startingHost,
  type TaskState,
} from "../../../src/agents/mcp/habi-server";
import {
  startLocalHttpMcpServer,
  type LocalHttpMcpServer,
} from "../../../src/agents/mcp/http-server";
import { createFakeAgent } from "../../fixtures/fake-agent";

const servers: LocalHttpMcpServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const started: TaskState = {
  taskId: "task-1",
  status: "running",
  title: "t",
  run: 1,
  runs: [{ run: 1, status: "running" }],
  agent: "codex",
  mode: "review",
  folder: "/repo",
};

const rpc = (
  url: string,
  headers: Record<string, string>,
  method: string,
  params: object = {},
) =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

describe("local HTTP MCP server (SPEC-phase3 step 12c, decision D5)", () => {
  test("refuses requests without the bearer token or with a wrong token (401)", async () => {
    const server = startLocalHttpMcpServer(
      startingHost(() => [createFakeAgent()]),
    );
    servers.push(server);
    const slot = server.createSlot(() => true);
    slot.bind("s1");
    const url = (slot.declaration as { url: string }).url;

    const noAuth = await rpc(url, {}, "tools/list");
    expect(noAuth.status).toBe(401);

    const wrongAuth = await rpc(
      url,
      { Authorization: "Bearer wrong-token" },
      "tools/list",
    );
    expect(wrongAuth.status).toBe(401);
  });

  test("allows tools/list and admitted tools/call, and refuses unadmitted or revoked sessions (403 / 404)", async () => {
    const admitted = new Set<string>();
    const delegated: { sessionId: string; title: string }[] = [];
    const host = {
      ...startingHost(() => [createFakeAgent({ id: "codex", label: "Codex" })]),
      delegate: async (sessionId: string, input: { title: string }) => {
        delegated.push({ sessionId, title: input.title });
        return started;
      },
    };
    const server = startLocalHttpMcpServer(host);
    servers.push(server);
    const slot = server.createSlot((id) => admitted.has(id));
    const decl = slot.declaration as {
      type: string;
      name: string;
      url: string;
      headers: { name: string; value: string }[];
    };
    expect(decl.type).toBe("http");
    expect(decl.name).toBe("habi");
    const authHeader = Object.fromEntries(
      decl.headers.map((h) => [h.name, h.value]),
    );

    // tools/list works even before bind
    const listRes = await rpc(decl.url, authHeader, "tools/list");
    expect(listRes.status).toBe(200);
    expect(await listRes.text()).toContain("delegate_task");

    // Every agent is told to use habi's tools before its own subagents or a shell command
    const init = await rpc(decl.url, authHeader, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(await init.text()).toContain("always use habi's delegate_task");

    // tools/call before bind or admission is refused (403)
    const beforeBind = await rpc(decl.url, authHeader, "tools/call", {
      name: "list_agents",
      arguments: {},
    });
    expect(beforeBind.status).toBe(403);

    slot.bind("sess-42");
    const beforeAdmit = await rpc(decl.url, authHeader, "tools/call", {
      name: "list_agents",
      arguments: {},
    });
    expect(beforeAdmit.status).toBe(403);

    // Once admitted, list_agents and delegate_task succeed and receive the bound sessionId
    admitted.add("sess-42");
    const agentsRes = await rpc(decl.url, authHeader, "tools/call", {
      name: "list_agents",
      arguments: {},
    });
    expect(agentsRes.status).toBe(200);
    expect(await agentsRes.text()).toContain("Codex");

    const delRes = await rpc(decl.url, authHeader, "tools/call", {
      name: "delegate_task",
      arguments: {
        requestId: "r1",
        title: "Review PR",
        prompt: "Check types",
        mode: "review",
      },
    });
    expect(delRes.status).toBe(200);
    expect(delegated).toEqual([{ sessionId: "sess-42", title: "Review PR" }]);

    // After removing from admitted set (e.g. forget), tools/call is refused again
    admitted.delete("sess-42");
    const afterForget = await rpc(decl.url, authHeader, "tools/call", {
      name: "list_agents",
      arguments: {},
    });
    expect(afterForget.status).toBe(403);

    // Revoking the slot makes it 404
    slot.revoke();
    const afterRevoke = await rpc(decl.url, authHeader, "tools/list");
    expect(afterRevoke.status).toBe(404);
  });

  test("a call that names its OpenCode session counts as that session, whichever slot it came in on", async () => {
    const delegated: string[] = [];
    const server = startLocalHttpMcpServer({
      ...startingHost(() => []),
      delegate: async (sessionId: string) => {
        delegated.push(sessionId);
        return started;
      },
    });
    servers.push(server);
    const slot = server.createSlot((id) => id === "ses_a" || id === "ses_b");
    slot.bind("ses_b"); // the folder's latest session
    const { url } = slot.declaration as { url: string };
    const call = (sessionID: string) =>
      rpc(url, { Authorization: `Bearer ${server.token}` }, "tools/call", {
        name: "delegate_task",
        arguments: { requestId: "r1", title: "t", prompt: "p", mode: "review" },
        _meta: { "ai.opencode/sessionID": sessionID },
      });
    expect((await call("ses_a")).status).toBe(200);
    expect((await call("ses_child")).status).toBe(403); // a thread without tools, in the same folder
    expect(delegated).toEqual(["ses_a"]);
  });

  test("refuses JSON-RPC batches and other non-object bodies with 400 before any tool runs", async () => {
    let calls = 0;
    const server = startLocalHttpMcpServer({
      ...startingHost(() => []),
      delegate: async () => (calls++, started),
    });
    servers.push(server);
    const slot = server.createSlot((id) => id === "s1");
    slot.bind("s1");
    const { url } = slot.declaration as { url: string };
    const post = (body: string, token = server.token) =>
      fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body,
      });
    const call = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "delegate_task",
        arguments: { requestId: "r1", title: "t", prompt: "p", mode: "review" },
      },
    };
    for (const body of [[call], [call, { ...call, id: 2 }], [], null, 1, "x"]) {
      const res = await post(JSON.stringify(body));
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600 },
      });
    }
    expect((await post(JSON.stringify([call]), "wrong")).status).toBe(401);
    expect(calls).toBe(0);

    // Single messages keep working: a notification and a call.
    const note = { jsonrpc: "2.0", method: "notifications/initialized" };
    expect((await post(JSON.stringify(note))).status).toBe(202);
    expect((await post(JSON.stringify(call))).status).toBe(200);
    expect(calls).toBe(1);
  });
});
