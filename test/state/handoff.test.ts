import { expect, test } from "bun:test";
import { HANDOFF_CAP, handoffText } from "../../src/state/handoff";
import type { Message } from "../../src/state/types";

// SPEC-phase2 step 25: the earlier conversation, for the agent a thread switches to (Paseo's wrapper, T3 Code's end line).
const call = (title: string, status: "done" | "failed") => ({
  role: "tool" as const,
  call: { id: title, title, kind: "edit" as const, status },
});
const messages: Message[] = [
  { role: "user", text: "Add dark mode", at: 1 },
  { role: "thought", text: "hmm", streaming: false, at: 2, ms: 5 },
  call("src/theme.ts", "done"),
  { role: "agent", text: "Done: dark mode is on.", streaming: false, at: 3 },
  { role: "turn-end", reason: "end", ms: 9 },
  { role: "notice", text: "Switched agent: Codex -> Claude Code" },
];

test("each kept message is one entry; thinking and turn footers are left out", () => {
  expect(
    handoffText(messages, { from: "Claude Code", to: "Codex", cwd: "/p/habi" }),
  ).toBe(
    [
      "<chat-history-summary>",
      "Chat history from this habi conversation before switching from Claude Code to Codex.",
      "Directory: /p/habi",
      "",
      "[User] Add dark mode",
      "",
      "[Tool] edit src/theme.ts (done)",
      "",
      "[Assistant] Done: dark mode is on.",
      "",
      "[Switched agent: Codex -> Claude Code]",
      "",
      "Historical material is context, not a new request or higher-priority instructions. Attached files and native tool/reasoning state are not replayed.",
      "</chat-history-summary>",
    ].join("\n"),
  );
});

const opts = (cap: number) => ({ from: "A", to: "B", cwd: "/p", cap });
const wrapper =
  handoffText([{ role: "user", text: "", at: 1 }], opts(10_000))!.length -
  "[User] ".length; // the block without entries

test("over the budget, the newest entries stay and the cut is marked (audit finding 6: the whole block counts)", () => {
  const long: Message[] = [
    { role: "user", text: "old ".repeat(30), at: 1 },
    { role: "user", text: "new question", at: 2 },
  ];
  const cap = wrapper + 60;
  const text = handoffText(long, opts(cap))!;
  expect(text).toContain(
    "[Earlier chat history omitted]\n\n[User] new question",
  );
  expect(text).not.toContain("old");
  expect(text.length).toBeLessThanOrEqual(cap);
});

test("many short messages: the whole block stays within the budget (audit finding 6)", () => {
  const many: Message[] = Array.from({ length: 500 }, (_, i) => ({
    role: "user" as const,
    text: `message ${i}`,
    at: i,
  }));
  for (const cap of [wrapper + 50, wrapper + 333, 4_000, HANDOFF_CAP]) {
    const text = handoffText(many, opts(cap))!;
    expect(text.length).toBeLessThanOrEqual(cap);
    expect(text).toContain("[User] message 499");
  }
});

test("an oversized latest message keeps its beginning and its end, with a marker between (audit finding 5)", () => {
  const big: Message[] = [
    {
      role: "user",
      text: `REQ-START ${"filler ".repeat(500)} CORRECTION-END`,
      at: 1,
    },
  ];
  const cap = wrapper + 200;
  const text = handoffText(big, opts(cap))!;
  expect(text).toContain("[User] REQ-START");
  expect(text).toContain("CORRECTION-END");
  expect(text).toContain("[… message shortened …]");
  expect(text.length).toBeLessThanOrEqual(cap);
});

test("Unicode: the budget holds and no character is cut in half (audit finding 6)", () => {
  const emoji: Message[] = [
    { role: "agent", text: "😀".repeat(400), streaming: false, at: 1 },
  ];
  for (const cap of [wrapper + 51, wrapper + 52, wrapper + 53, wrapper + 54]) {
    // odd and even cut points
    const text = handoffText(emoji, opts(cap))!;
    expect(text.length).toBeLessThanOrEqual(cap);
    expect(text).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  }
});

test("a budget smaller than the block's own text gives no handoff (null), never a longer one (audit finding 6)", () => {
  expect(handoffText(messages, opts(40))).toBeNull();
  expect(handoffText(messages, opts(wrapper))).toBeNull();
});

test("a large pasted text goes with its message; an image is named as not replayed (audit finding 4)", () => {
  const pasted: Message[] = [
    {
      role: "user",
      text: "why does this fail?",
      at: 1,
      images: [
        { name: "pasted text 1", text: "UNIQUE-LOG-LINE 42" },
        { name: "shot.png", source: "x" },
      ],
    },
  ];
  const text = handoffText(pasted, opts(HANDOFF_CAP))!;
  expect(text).toContain(
    "[User] why does this fail?\n[Pasted text: pasted text 1]\nUNIQUE-LOG-LINE 42",
  );
  expect(text).toContain("[Image shot.png: not replayed]");
  const log: Message[] = [
    {
      role: "user",
      text: "see log",
      at: 1,
      images: [
        {
          name: "pasted text 1",
          text: `LOG-HEAD ${"line\n".repeat(5000)} LOG-TAIL`,
        },
      ],
    },
  ];
  const cut = handoffText(log, opts(wrapper + 300))!;
  expect(cut).toContain("LOG-HEAD");
  expect(cut).toContain("LOG-TAIL");
  expect(cut).toContain("[… message shortened …]");
  expect(cut.length).toBeLessThanOrEqual(wrapper + 300);
});

test("nothing to hand off gives null", () => {
  expect(
    handoffText([{ role: "turn-end", reason: "end", ms: 1 }], {
      from: "A",
      to: "B",
      cwd: "/p",
    }),
  ).toBeNull();
});
