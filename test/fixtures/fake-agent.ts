// Deterministic scripted test double for offline UI/engine/reducer tests. Not registered as a product agent.
import type {
  Agent,
  AgentEvent,
  AgentId,
  ApprovalOption,
  ApprovalRequest,
  PermissionMode,
  PromptRequest,
  ToolCall,
} from "../../src/agents/types";
import { promptBody } from "../../src/state/tasks";

/** An approval pause: the turn waits for respond(), then runs `allow` or `reject`. */
type Ask = {
  type: "ask";
  request: ApprovalRequest;
  allow: Step[];
  reject: Step[];
};
type Step = AgentEvent | Ask;

type Turn = {
  queue: Step[];
  emit: (event: AgentEvent) => void;
  resolve: () => void;
  timer?: ReturnType<typeof setTimeout>;
  pending?: Ask;
};

const permissions: PermissionMode[] = [
  "supervised",
  "auto-edits",
  "auto",
  "full",
];

const words = (text: string): AgentEvent[] =>
  (text.match(/\s*\S+/g) ?? []).map((delta) => ({ type: "text", delta }));
const thought = (text: string): AgentEvent => ({
  type: "thought",
  delta: text,
});
const tool = (call: ToolCall): AgentEvent => ({ type: "tool-call", call });

const claudeOptions = (always: string): ApprovalOption[] => [
  { id: "allow-once", label: "Yes", kind: "allow" },
  { id: "allow-with-updates", label: always, kind: "allow" },
  { id: "reject", label: "No", kind: "reject" },
];

const reply = `## Dark mode

Here is the plan:

- add a \`theme\` setting
- read it in the settings page

\`\`\`ts
export const theme = signal<"dark" | "light">("dark");
\`\`\`
`;

const diff = `--- a/src/settings.tsx
+++ b/src/settings.tsx
@@ -12,3 +12,5 @@
   <Section title="General">
     <Language />
+    <Toggle label="Dark mode" value={theme.value === "dark"}
+      onChange={(on) => (theme.value = on ? "dark" : "light")} />
   </Section>`;

const output = Array.from(
  { length: 15 },
  (_, i) => `✓ test ${i + 1} passed`,
).join("\n");

function script(request: PromptRequest, id: (name: string) => string): Step[] {
  const text = promptBody(request.text).toLowerCase(); // the script follows the task, not the lines habi adds

  if (text.includes("fail"))
    return [
      ...words("Let me look at"),
      {
        type: "error",
        message: "The fake agent failed on purpose.",
        kind: "other",
      },
    ];

  if (text.includes("image")) {
    const image = {
      name: "sample.png",
      source: `${import.meta.dir}/sample.png`,
    };
    return [...words("Here is the screenshot."), { type: "image", image }];
  }

  if (text.includes("run")) {
    const call: ToolCall = {
      id: id("run"),
      title: "bun test",
      kind: "execute",
      status: "pending",
    };
    const ran: Step[] = [
      tool({ ...call, status: "running" }),
      tool({ ...call, status: "done", summary: "exit 0 · 0:02", output }),
      ...words("All 15 tests pass."),
    ];
    if (request.permission === "auto" || request.permission === "full")
      return ran;
    const ask: Ask = {
      type: "ask",
      request: {
        id: id("approval"),
        toolCallId: call.id,
        title: "Run bun test",
        options: claudeOptions(
          "Yes, and don't ask again for bun test commands",
        ),
      },
      allow: ran,
      reject: [
        tool({ ...call, status: "rejected" }),
        ...words("OK, I did not run it."),
      ],
    };
    return [tool(call), ask];
  }

  if (text.includes("edit")) {
    if (request.plan)
      return [
        thought("Plan mode: propose, change nothing."),
        {
          type: "plan",
          entries: [
            { text: "Add a theme setting", status: "pending" },
            { text: "Add the toggle to src/settings.tsx", status: "pending" },
          ],
        },
        ...words("This is the plan. Switch off plan mode to apply it."),
      ];
    const search: ToolCall = {
      id: id("search"),
      title: "theme",
      kind: "search",
      status: "done",
      summary: "6 matches",
    };
    const read: ToolCall = {
      id: id("read"),
      title: "src/settings.tsx",
      kind: "read",
      status: "running",
    };
    const edit: ToolCall = {
      id: id("edit"),
      title: "src/settings.tsx",
      kind: "edit",
      status: "pending",
      summary: "+2 -0",
      diff,
    };
    const start: Step[] = [
      thought("The toggle belongs in the settings page."),
      ...words("I'll add the toggle."),
      tool(search),
      tool(read),
      tool({ ...read, status: "done", summary: "84 lines" }),
      tool(edit),
    ];
    const applied: Step[] = [
      tool({ ...edit, status: "done" }),
      ...words("The toggle is in."),
    ];
    if (request.permission !== "supervised") return [...start, ...applied];
    const ask: Ask = {
      type: "ask",
      request: {
        id: id("approval"),
        toolCallId: edit.id,
        title: "Edit src/settings.tsx",
        options: claudeOptions("Yes, allow all edits during this session"),
      },
      allow: applied,
      reject: [
        tool({ ...edit, status: "rejected" }),
        ...words("OK, I left the file as it was."),
      ],
    };
    return [...start, ask];
  }

  if (text.includes("demo")) {
    const calls: ToolCall[] = [
      {
        id: id("d1"),
        title: "src/app.tsx",
        kind: "read",
        status: "done",
        summary: "210 lines",
      },
      {
        id: id("d2"),
        title: "useTheme",
        kind: "search",
        status: "done",
        summary: "4 matches",
      },
      {
        id: id("d3"),
        title: "src/theme.ts",
        kind: "read",
        status: "done",
        summary: "96 lines",
      },
      {
        id: id("d4"),
        title: "https://opentui.dev/docs",
        kind: "fetch",
        status: "done",
        summary: "12 KB",
      },
      {
        id: id("d5"),
        title: "bun test",
        kind: "execute",
        status: "done",
        summary: "exit 0 · 0:02",
        output,
      },
    ];
    const edit: ToolCall = {
      id: id("d6"),
      title: "src/settings.tsx",
      kind: "edit",
      status: "done",
      summary: "+2 -0",
      diff,
    };
    const image = {
      name: "sample.png",
      source: `${import.meta.dir}/sample.png`,
    };
    return [
      thought("Showing every block type."),
      {
        type: "plan",
        entries: [
          { text: "Read the code", status: "done" },
          { text: "Edit settings", status: "running" },
        ],
      },
      ...calls.map(tool),
      tool(edit),
      { type: "image", image },
      ...words(reply),
    ];
  }

  return [thought("A plain question: answer in markdown."), ...words(reply)];
}

export function createFakeAgent(
  options: { id?: AgentId; label?: string; tickMs?: number } = {},
): Agent {
  const { id = "fake", label = "Fake", tickMs = 20 } = options;
  const turns = new Map<string, Turn>();
  let next = 0;

  const finish = (threadId: string, last: AgentEvent) => {
    const turn = turns.get(threadId);
    if (!turn) return;
    clearTimeout(turn.timer);
    turns.delete(threadId);
    turn.emit(last);
    turn.resolve();
  };

  const tick = (threadId: string) => {
    const turn = turns.get(threadId);
    if (!turn) return;
    const step = turn.queue.shift();
    if (!step) return finish(threadId, { type: "done", reason: "end" });
    if (step.type === "done" || step.type === "error")
      return finish(threadId, step);
    if (step.type === "ask") {
      turn.pending = step;
      return turn.emit({ type: "approval-request", request: step.request });
    }
    turn.emit(step);
    turn.timer = setTimeout(tick, tickMs, threadId);
  };

  return {
    id,
    label,
    permissions,
    planMode: true,
    canSteer: true,
    models: [
      { id: "fake-fast", name: "Fake Fast" },
      { id: "fake-deep", name: "Fake Deep" },
    ],
    commands: [
      {
        name: "compact",
        description: "Summarise the conversation to free context",
      },
      {
        name: "review",
        description: "Review the changes on this branch",
        hint: "[branch]",
      },
    ],

    prompt(request, emit) {
      if (turns.has(request.threadId)) {
        emit({
          type: "error",
          message: "A turn is already running in this thread.",
          kind: "other",
        });
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        if (request.context) emit({ type: "context-sent" });
        const queue = script(request, (name) => `${name}-${++next}`);
        turns.set(request.threadId, {
          queue,
          emit,
          resolve,
          timer: setTimeout(tick, tickMs, request.threadId),
        });
      });
    },

    steer(threadId, text) {
      const turn = turns.get(threadId);
      if (!turn) return Promise.resolve(false);
      const at = turn.queue.findIndex(
        (s) =>
          s.type === "tool-call" &&
          (s.call.status === "done" || s.call.status === "failed"),
      );
      turn.queue.splice(
        at === -1 ? turn.queue.length : at + 1,
        0,
        ...words(`\n\nNoted: ${text.split("\n")[0]}.`),
      );
      return Promise.resolve(true);
    },

    respond(threadId, requestId, optionId) {
      const turn = turns.get(threadId);
      const ask = turn?.pending;
      if (!turn || !ask || ask.request.id !== requestId) return;
      turn.pending = undefined;
      const allowed =
        ask.request.options.find((o) => o.id === optionId)?.kind === "allow";
      turn.queue.unshift(...(allowed ? ask.allow : ask.reject));
      turn.timer = setTimeout(tick, tickMs, threadId);
    },

    cancel(threadId) {
      finish(threadId, { type: "done", reason: "cancelled" });
    },

    forget() {},

    dispose() {
      for (const turn of turns.values()) {
        clearTimeout(turn.timer);
        turn.resolve();
      }
      turns.clear();
    },
  };
}
