import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import type { ApprovalRequest, FormAnswer } from "../../src/agents/types";
import { ApprovalBar } from "../../src/components/ApprovalBar";

// SPEC-phase2 step 14: Claude's AskUserQuestion as a form, the shape toFormRequest makes.
const request: ApprovalRequest = {
  id: "approval-1",
  toolCallId: "q1",
  title: "Please answer the following questions.",
  options: [
    { id: "accept", label: "Send", kind: "allow" },
    { id: "decline", label: "Skip", kind: "reject" },
  ],
  form: [
    {
      key: "question_0",
      kind: "single",
      title: "Stack",
      description: "Which runtime?",
      options: [
        { value: "Bun", label: "Bun", description: "fast" },
        { value: "Node", label: "Node" },
      ],
    },
    { key: "question_0_custom", kind: "text", title: "Other", options: [] },
    {
      key: "question_1",
      kind: "multi",
      title: "Extras",
      options: [
        { value: "Tests", label: "Tests" },
        { value: "Docs", label: "Docs" },
      ],
    },
  ],
};

async function open() {
  const answers: [string, FormAnswer | undefined][] = [];
  const r = await testRender(
    <ApprovalBar
      request={request}
      summary=""
      focused
      onFocus={() => {}}
      onRespond={(id, answer) => answers.push([id, answer])}
    />,
    { width: 80, height: 24 },
  );
  await r.renderOnce();
  return { ...r, answers };
}
const press = async (r: Awaited<ReturnType<typeof open>>, key: () => void) => (
  key(),
  await r.renderOnce(),
  await Bun.sleep(30),
  await r.renderOnce()
);

test("a questionnaire shows each question with its options; Enter picks, the Send row sends the answers", async () => {
  const r = await open();
  const frame = r.captureCharFrame();
  expect(frame).toContain("Please answer the following questions.");
  expect(frame).toContain("Stack · Which runtime?");
  expect(frame).toContain("( ) Bun  fast");
  expect(frame).toContain("[ ] Docs");
  await press(r, () => r.mockInput.pressEnter()); // picks Bun, goes to the next question (Other)
  await r.mockInput.typeText("with tests");
  await r.renderOnce();
  await press(r, () => r.mockInput.pressArrow("down")); // Tests
  await press(r, () => r.mockInput.pressEnter()); // Tests on
  await press(r, () => r.mockInput.pressArrow("down")); // Docs
  await press(r, () => r.mockInput.pressEnter()); // Docs on
  expect(r.captureCharFrame()).toContain("[x] Tests");
  await press(r, () => r.mockInput.pressArrow("up"));
  await press(r, () => r.mockInput.pressEnter()); // Tests off
  await press(r, () => r.mockInput.pressArrow("down"));
  expect(r.captureCharFrame()).toContain("(•) Bun");
  expect(r.captureCharFrame()).toContain("[x] Docs");
  await press(r, () => r.mockInput.pressArrow("down")); // Send
  await press(r, () => r.mockInput.pressEnter());
  expect(r.answers).toEqual([
    [
      "accept",
      {
        question_0: "Bun",
        question_0_custom: "with tests",
        question_1: ["Docs"],
      },
    ],
  ]);
  r.renderer.destroy();
});

test("Esc skips the questionnaire; a lone pick sends only that answer", async () => {
  const r = await open();
  await press(r, () => r.mockInput.pressEscape());
  expect(r.answers).toEqual([["decline", undefined]]);
  await press(r, () => r.mockInput.pressArrow("down")); // Node
  await press(r, () => r.mockInput.pressEnter());
  for (let i = 0; i < 3; i++)
    await press(r, () => r.mockInput.pressArrow("down")); // Tests, Docs, Send
  await press(r, () => r.mockInput.pressEnter());
  expect(r.answers.at(-1)).toEqual(["accept", { question_0: "Node" }]);
  r.renderer.destroy();
});
