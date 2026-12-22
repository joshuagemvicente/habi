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
      width={80}
      focused
      onFocus={() => {}}
      onRespond={(id, answer) => answers.push([id, answer])}
    />,
    { width: 80, height: 24 },
  );
  await r.renderOnce();
  return { ...r, answers };
}
const press = async (
  r: Pick<Awaited<ReturnType<typeof open>>, "renderOnce">,
  key: () => void,
) => (key(), await r.renderOnce(), await Bun.sleep(30), await r.renderOnce());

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

test("a command of many lines keeps the options on screen, and all of it can be read", async () => {
  const command = Array.from({ length: 30 }, (_, i) => `line ${i + 1};`);
  const show = async (title: string) => {
    const r = await testRender(
      <ApprovalBar
        request={{
          id: "a",
          toolCallId: "c",
          title,
          options: [
            { id: "yes", label: "Allow once", kind: "allow" },
            { id: "no", label: "Reject", kind: "reject" },
          ],
        }}
        summary=""
        width={80}
        focused
        onFocus={() => {}}
        onRespond={() => {}}
      />,
      { width: 80, height: 24 },
    );
    await r.renderOnce();
    await r.renderOnce();
    return r;
  };
  const long = await show(command.join("\n"));
  const first = long.captureCharFrame();
  expect(first).toContain("line 1;");
  expect(first).not.toContain("line 30;");
  expect(first).toContain("30 lines");
  expect(first).toMatch(/Allow once[^]*Reject/);
  for (let i = 0; i < 4; i++)
    await press(long, () => long.mockInput.pressKey("\x1b[6~")); // PgDn
  const last = long.captureCharFrame();
  expect(last).toContain("line 30;");
  expect(last).toMatch(/Allow once[^]*Reject/);
  long.renderer.destroy();

  // One long line wraps: its end is not cut off.
  const wide = await show(`echo ${"x".repeat(150)} && rm -r build`);
  const frame = wide.captureCharFrame().replace(/[^\w&-]/g, "");
  expect(frame).toContain("rm-rbuild");
  expect(frame).toMatch(/Allowonce.*Reject/);
  expect(wide.captureCharFrame()).toContain("Esc reject");
  wide.renderer.destroy();

  // Wide characters and tabs take more cells than their string length.
  for (const filler of ["漢".repeat(150), "a\t".repeat(100)]) {
    const cells = await show(`echo ${filler} && rm -r build`);
    await Bun.sleep(30);
    await cells.renderOnce();
    const text = cells.captureCharFrame();
    expect(text.replace(/[^\w&-]/g, "")).toContain("rm-rbuild");
    expect(text).toMatch(/Allow once[^]*Reject/);
    expect(text).toContain("Esc reject");
    cells.renderer.destroy();
  }
  // And one too long for the box says so, and scrolls to its end.
  const huge = await show(`echo ${"漢".repeat(320)} && rm -r build`);
  await Bun.sleep(30);
  await huge.renderOnce();
  expect(huge.captureCharFrame()).toContain("PgUp/PgDn");
  for (let i = 0; i < 3; i++)
    await press(huge, () => huge.mockInput.pressKey("\x1b[6~"));
  expect(huge.captureCharFrame()).toContain("build");
  huge.renderer.destroy();
});
