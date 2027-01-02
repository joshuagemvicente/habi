import { expect, test } from "bun:test";
import { goalIn, openGoal } from "../../src/state/goal";
import type { Message } from "../../src/state/types";

const said = (text: string, at = 1): Message => ({ role: "user", text, at });
const end = (reason: "end" | "cancelled" | "error"): Message => ({
  role: "turn-end",
  reason,
  ms: 1,
});

test("only /goal with a text sets a goal", () => {
  expect(goalIn("/goal all tests pass\nand lint")).toBe(
    "all tests pass\nand lint",
  );
  expect(goalIn("/goal clear")).toBeNull();
  expect(goalIn("/goal STOP ")).toBeNull();
  for (const other of ["/goal", "/goal pause", "/goals x", "use /goal x", ""])
    expect(goalIn(other)).toBeUndefined();
});

test("a goal is open until its turn ends by itself, or the user clears it", () => {
  const goal = { text: "ship it", at: 5 };
  const set = said("/goal ship it", 5);
  expect(openGoal([said("hi"), end("end"), set])).toEqual(goal);
  expect(openGoal([set, end("end")])).toBeUndefined();
  expect(openGoal([set, end("cancelled")])).toEqual(goal);
  expect(openGoal([set, end("error")])).toEqual(goal);
  // Only a question about it: still open.
  expect(openGoal([set, end("cancelled"), said("/goal"), end("end")])).toEqual(
    goal,
  );
  expect(
    openGoal([set, end("cancelled"), said("go on"), end("end")]),
  ).toBeUndefined();
  expect(
    openGoal([set, end("cancelled"), said("/goal clear")]),
  ).toBeUndefined();
  expect(openGoal([set, said("/goal next", 9)])).toEqual({
    text: "next",
    at: 9,
  });
});
