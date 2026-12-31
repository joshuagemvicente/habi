// Phase 2, step 3: one test per row of docs/SPEC-phase2.md, section 4.
import { RequestError, type SessionUpdate } from "@agentclientprotocol/sdk";
import { describe, expect, test } from "bun:test";
import {
  antigravityModes,
  codexModes,
  codexSignIn,
  errorEvent,
  geminiModes,
  mapUpdate,
  modelOption,
  modeEvent,
  sessionMode,
  stopEvent,
  toApprovalRequest,
  toCommands,
  unifiedDiff,
} from "../../../../src/agents/transports/acp/map";
import { fitPermission, type ToolCall } from "../../../../src/agents/types";

const map = (update: SessionUpdate, calls = new Map<string, ToolCall>()) =>
  mapUpdate(update, calls);

describe("session/update", () => {
  test("agent_message_chunk text is a text delta", () => {
    expect(
      map({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "pong" },
      }),
    ).toEqual({ type: "text", delta: "pong" });
  });

  test("agent_message_chunk image is decoded; an image with only a uri is skipped", () => {
    const event = map({
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "image",
        data: Buffer.from([1, 2, 3]).toString("base64"),
        mimeType: "image/png",
      },
    });
    expect(event).toEqual({
      type: "image",
      image: { name: "image.png", source: new Uint8Array([1, 2, 3]) },
    });
    expect(
      map({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "image",
          data: "",
          mimeType: "image/png",
          uri: "file:///a.png",
        },
      }),
    ).toBeUndefined();
    // REVIEW-acp C4: the extension is the subtype without its +suffix.
    expect(
      map({
        sessionUpdate: "agent_message_chunk",
        content: { type: "image", data: "AQ==", mimeType: "image/svg+xml" },
      }),
    ).toMatchObject({ image: { name: "image.svg" } });
  });

  test("agent_thought_chunk is a thought delta", () => {
    expect(
      map({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "hmm" },
      }),
    ).toEqual({ type: "thought", delta: "hmm" });
  });

  test("tool_call is kept by id; tool_call_update merges only the changed fields", () => {
    const calls = new Map<string, ToolCall>();
    map(
      {
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        title: "Terminal",
        kind: "execute",
        status: "pending",
      },
      calls,
    );
    map(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        title: "touch probe.txt",
      },
      calls,
    );
    const event = map(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        status: "completed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "```console\nhi\n```" },
          },
        ],
      },
      calls,
    );
    expect(event).toEqual({
      type: "tool-call",
      call: {
        id: "c1",
        title: "touch probe.txt",
        kind: "execute",
        status: "done",
        output: "```console\nhi\n```",
      },
    });
    expect(calls.get("c1")?.status).toBe("done");
  });

  test("plan entries become text and habi statuses", () => {
    const event = map({
      sessionUpdate: "plan",
      entries: [
        { content: "read", priority: "high", status: "completed" },
        { content: "edit", priority: "medium", status: "in_progress" },
        { content: "test", priority: "low", status: "pending" },
      ],
    });
    expect(event).toEqual({
      type: "plan",
      entries: [
        { text: "read", status: "done" },
        { text: "edit", status: "running" },
        { text: "test", status: "pending" },
      ],
    });
  });

  test("available_commands_update keeps name, description and input.hint", () => {
    expect(
      toCommands([
        {
          name: "review",
          description: "Review a PR",
          input: { hint: "[PR number]" },
        },
        { name: "init", description: "Make CLAUDE.md" },
      ]),
    ).toEqual([
      { name: "review", description: "Review a PR", hint: "[PR number]" },
      { name: "init", description: "Make CLAUDE.md" },
    ]);
  });

  test("updates habi does not show give no event", () => {
    const ignored: SessionUpdate[] = [
      { sessionUpdate: "available_commands_update", availableCommands: [] },
      { sessionUpdate: "session_info_update", title: "Ping pong" },
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "hi" },
      },
    ];
    for (const update of ignored) expect(map(update)).toBeUndefined();
  });

  test("usage: the context used, its size and the cost (SPEC-phase2 step 16)", () => {
    expect(
      map({
        sessionUpdate: "usage_update",
        used: 50_000,
        size: 200_000,
        cost: { amount: 0.42, currency: "USD" },
      }),
    ).toEqual({ type: "usage", used: 50_000, size: 200_000, cost: 0.42 });
    expect(map({ sessionUpdate: "usage_update", used: 1, size: 2 })).toEqual({
      type: "usage",
      used: 1,
      size: 2,
    });
  });
});

describe("stop reasons", () => {
  test("end_turn and cancelled end the turn; the others are errors", () => {
    expect(stopEvent("end_turn")).toEqual({ type: "done", reason: "end" });
    expect(stopEvent("cancelled")).toEqual({
      type: "done",
      reason: "cancelled",
    });
    expect(stopEvent("max_turn_requests")).toEqual({
      type: "error",
      kind: "other",
      message: "The turn stopped: max turn requests.",
    });
    expect(stopEvent("refusal")).toMatchObject({
      type: "error",
      kind: "other",
    });
  });
});

describe("tool calls", () => {
  const kind = (k: string): string =>
    (
      map({
        sessionUpdate: "tool_call",
        toolCallId: "c",
        title: "t",
        kind: k as never,
      }) as { call: ToolCall }
    ).call.kind;
  const status = (s: string) =>
    (
      map({
        sessionUpdate: "tool_call",
        toolCallId: "c",
        title: "t",
        status: s as never,
      }) as { call: ToolCall }
    ).call.status;

  test("kinds habi knows stay; the others are other", () => {
    for (const k of ["read", "edit", "search", "execute", "fetch"])
      expect(kind(k)).toBe(k);
    for (const k of ["think", "switch_mode", "delete", "move", "other"])
      expect(kind(k)).toBe("other");
  });

  test("statuses: pending and in_progress run, completed is done, failed is failed", () => {
    expect([
      status("pending"),
      status("in_progress"),
      status("completed"),
      status("failed"),
    ]).toEqual(["running", "running", "done", "failed"]);
  });

  test("a rejected call stays rejected when the adapter then says failed", () => {
    const calls = new Map<string, ToolCall>([
      [
        "c1",
        { id: "c1", title: "rm -rf x", kind: "execute", status: "rejected" },
      ],
    ]);
    map(
      { sessionUpdate: "tool_call_update", toolCallId: "c1", status: "failed" },
      calls,
    );
    expect(calls.get("c1")?.status).toBe("rejected");
  });

  test("a diff is a real line diff with context; a new file is -0,0; CRLF is read as LF", () => {
    const event = map({
      sessionUpdate: "tool_call",
      toolCallId: "e1",
      title: "Edit a.ts",
      kind: "edit",
      content: [
        { type: "diff", path: "a.ts", oldText: "one\n", newText: "one\ntwo\n" },
      ],
    });
    expect((event as { call: ToolCall }).call.diff).toBe(
      "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,2 @@\n one\n+two",
    );
    expect(unifiedDiff("new.ts", "", "x\n")).toBe(
      "--- a/new.ts\n+++ b/new.ts\n@@ -0,0 +1,1 @@\n+x",
    );
    expect(unifiedDiff("w.ts", "a\r\nb\r\n", "a\r\nc\r\n")).toBe(
      "--- a/w.ts\n+++ b/w.ts\n@@ -1,2 +1,2 @@\n a\n-b\n+c",
    );
  });

  // REVIEW-acp C3: every diff is kept, and an update's content replaces the old output and diff.
  test("an edit of two files keeps both diffs", () => {
    const event = map({
      sessionUpdate: "tool_call",
      toolCallId: "e2",
      title: "Edit",
      kind: "edit",
      content: [
        { type: "diff", path: "a.ts", oldText: "a\n", newText: "b\n" },
        { type: "diff", path: "c.ts", oldText: "c\n", newText: "d\n" },
      ],
    });
    expect((event as { call: ToolCall }).call.diff).toBe(
      "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-a\n+b\n--- a/c.ts\n+++ b/c.ts\n@@ -1,1 +1,1 @@\n-c\n+d",
    );
  });

  test("a subagent's call keeps the id of its Task call (_meta.claudeCode.parentToolUseId)", () => {
    const event = map({
      sessionUpdate: "tool_call",
      toolCallId: "r1",
      title: "a.ts",
      kind: "read",
      _meta: { claudeCode: { parentToolUseId: "task1" } },
    });
    expect((event as { call: ToolCall }).call.parentId).toBe("task1");
    expect(
      (
        map({
          sessionUpdate: "tool_call",
          toolCallId: "r2",
          title: "b.ts",
          kind: "read",
        }) as { call: ToolCall }
      ).call.parentId,
    ).toBeUndefined();
  });

  test("an update's content replaces the output; an update without content keeps it", () => {
    const calls = new Map<string, ToolCall>();
    map(
      {
        sessionUpdate: "tool_call",
        toolCallId: "x1",
        title: "run",
        kind: "execute",
        content: [{ type: "content", content: { type: "text", text: "old" } }],
      },
      calls,
    );
    map(
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "x1",
        status: "in_progress",
      },
      calls,
    );
    expect(calls.get("x1")?.output).toBe("old");
    map(
      { sessionUpdate: "tool_call_update", toolCallId: "x1", content: [] },
      calls,
    );
    expect(calls.get("x1")?.output).toBeUndefined();
  });

  test("an image in a tool's result (Claude's Read of a PNG) is kept as bytes; content without one clears it", () => {
    const calls = new Map<string, ToolCall>();
    const png = {
      type: "content" as const,
      content: {
        type: "image" as const,
        data: Buffer.from([1, 2]).toString("base64"),
        mimeType: "image/png",
      },
    };
    map(
      {
        sessionUpdate: "tool_call",
        toolCallId: "r1",
        title: "Read a.png",
        kind: "read",
        content: [png],
      },
      calls,
    );
    expect(calls.get("r1")?.images).toEqual([
      { name: "image.png", source: Uint8Array.from([1, 2]) },
    ]);
    map(
      { sessionUpdate: "tool_call_update", toolCallId: "r1", content: [] },
      calls,
    );
    expect(calls.get("r1")?.images).toBeUndefined();
  });
});

describe("session/request_permission", () => {
  test("ids, title and option kinds map; the options are the ones the agent sends", () => {
    const request = toApprovalRequest(
      {
        sessionId: "s",
        toolCall: {
          toolCallId: "toolu_1",
          title: "touch probe.txt",
          kind: "execute",
          status: "pending",
        },
        options: [
          { optionId: "allow-once", name: "Yes", kind: "allow_once" },
          {
            optionId: "allow-with-updates",
            name: "Yes, and don't ask again",
            kind: "allow_always",
          },
          { optionId: "reject", name: "No", kind: "reject_once" },
          { optionId: "never", name: "Never", kind: "reject_always" },
        ],
      },
      "r1",
    );
    expect(request).toEqual({
      id: "r1",
      toolCallId: "toolu_1",
      title: "touch probe.txt",
      options: [
        { id: "allow-once", label: "Yes", kind: "allow" },
        {
          id: "allow-with-updates",
          label: "Yes, and don't ask again",
          kind: "allow",
        },
        { id: "reject", label: "No", kind: "reject" },
        { id: "never", label: "Never", kind: "reject" },
      ],
    });
  });
});

describe("permission mode → session mode", () => {
  test("each habi mode has its adapter mode; plan wins", () => {
    expect(sessionMode("supervised", false)).toBe("default");
    expect(sessionMode("auto-edits", false)).toBe("acceptEdits");
    expect(sessionMode("auto", false)).toBe("auto");
    expect(sessionMode("full", false)).toBe("bypassPermissions");
    expect(sessionMode("full", true)).toBe("plan");
  });

  test("a mode the agent lacks steps down, and never up", () => {
    expect(fitPermission("full", ["supervised", "auto-edits", "auto"])).toBe(
      "auto",
    );
    expect(fitPermission("supervised", ["auto", "full"])).toBe("supervised");
    expect(fitPermission("auto-edits", ["auto", "full"])).toBe("supervised");
    // No mode for supervised: the agent keeps its own default.
    expect(
      sessionMode("supervised", false, { auto: "a", full: "f" }),
    ).toBeUndefined();
  });

  test("current_mode_update gives a mode event; plan keeps the permission; an unknown mode gives none", () => {
    expect(
      map({
        sessionUpdate: "current_mode_update",
        currentModeId: "acceptEdits",
      }),
    ).toEqual({ type: "mode", permission: "auto-edits", plan: false });
    expect(
      map({ sessionUpdate: "current_mode_update", currentModeId: "default" }),
    ).toEqual({ type: "mode", permission: "supervised", plan: false });
    expect(
      map({ sessionUpdate: "current_mode_update", currentModeId: "plan" }),
    ).toEqual({ type: "mode", plan: true });
    expect(
      map({ sessionUpdate: "current_mode_update", currentModeId: "dontAsk" }),
    ).toBeUndefined();
  });

  test("codex has its own mode ids, both ways", () => {
    expect(sessionMode("supervised", false, codexModes)).toBe("read-only");
    expect(sessionMode("full", false, codexModes)).toBe("agent-full-access");
    expect(modeEvent("agent", codexModes)).toEqual({
      type: "mode",
      permission: "auto",
      plan: false,
    });
    expect(
      mapUpdate(
        {
          sessionUpdate: "current_mode_update",
          currentModeId: "workspace-write",
        },
        new Map(),
        codexModes,
      ),
    ).toEqual({ type: "mode", permission: "auto-edits", plan: false });
    expect(modeEvent("acceptEdits", codexModes)).toBeUndefined(); // a claude id means nothing to codex
  });

  test("an unsupported mode steps down to the highest supported mode instead of jumping to supervised or escalating", () => {
    expect(sessionMode("full", false, antigravityModes)).toBe("auto");
    expect(sessionMode("auto", false, geminiModes)).toBe("autoEdit");
    expect(sessionMode("full", false, geminiModes)).toBe("yolo");
  });
});

describe("errors", () => {
  test("-32003 rate_limit is a usage limit with the reset time", () => {
    const event = errorEvent(
      new RequestError(-32003, "Quota exceeded", {
        errorKind: "rate_limit",
        resetsAt: "2026-12-17T09:50:00.000Z",
      }),
    );
    expect(event).toMatchObject({ type: "error", kind: "usage-limit" });
    expect((event as { message: string }).message).toContain("It resets at");
    expect(
      errorEvent(
        new RequestError(-32003, "Quota exceeded", { errorKind: "rate_limit" }),
      ),
    ).toEqual({
      type: "error",
      kind: "usage-limit",
      message: "Usage limit reached.",
    });
  });

  test("-32000 is auth", () => {
    expect(
      errorEvent(new RequestError(-32000, "Authentication required")),
    ).toEqual({
      type: "error",
      kind: "auth",
      message:
        "Not signed in. Press F4 to sign in (or run `claude`, then /login), and send again.",
    });
    // REVIEW-acp C1: Codex's user signs in with codex login, not Claude's /login.
    expect(
      errorEvent(
        new RequestError(-32000, "Authentication required"),
        codexSignIn,
      ),
    ).toEqual({
      type: "error",
      kind: "auth",
      message:
        "Not signed in. Press F4 to sign in (or run `codex login`), and send again.",
    });
  });

  test("-32603 and anything else keep the adapter's message", () => {
    expect(
      errorEvent(
        new RequestError(-32603, "Overloaded", { errorKind: "overloaded" }),
      ),
    ).toEqual({ type: "error", kind: "other", message: "Overloaded" });
    expect(errorEvent(new Error("connection closed"))).toEqual({
      type: "error",
      kind: "other",
      message: "connection closed",
    });
    expect(errorEvent("boom")).toEqual({
      type: "error",
      kind: "other",
      message: "boom",
    });
  });
});

describe("modelOption", () => {
  test("finds the select of category model, flattens groups; none gives undefined", () => {
    const option = {
      id: "model",
      name: "Model",
      category: "model",
      type: "select" as const,
      currentValue: "b",
      options: [
        { value: "a", name: "A" },
        { value: "b", name: "B" },
      ],
    };
    expect(
      modelOption([
        {
          id: "effort",
          name: "Effort",
          category: "thought_level",
          type: "select",
          currentValue: "x",
          options: [],
        },
        option,
      ]),
    ).toEqual({
      configId: "model",
      current: "b",
      models: [
        { id: "a", name: "A" },
        { id: "b", name: "B" },
      ],
    });
    expect(
      modelOption([
        {
          ...option,
          options: [
            { group: "g", name: "G", options: [{ value: "a", name: "A" }] },
          ],
        },
      ])?.models,
    ).toEqual([{ id: "a", name: "A" }]);
    expect(modelOption(undefined)).toBeUndefined();
    expect(
      modelOption([
        {
          id: "fast",
          name: "Fast",
          category: "model",
          type: "boolean",
          currentValue: true,
        },
      ]),
    ).toBeUndefined();
  });
});
