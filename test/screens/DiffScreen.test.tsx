import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { createTwoFilesPatch } from "diff";
import { DiffScreen } from "../../src/screens/DiffScreen";

// A line wider than the screen must not wrap: each file's box is as tall as its diff rows, so a wrap cuts the file's end.
test("F3: a line wider than the screen does not push the file's last lines out of its box", async () => {
  const long = `const wide = "${"x".repeat(200)}";`;
  const diff =
    createTwoFilesPatch(
      "a/src/a.ts",
      "b/src/a.ts",
      "start\nold\n",
      `start\n${long}\nend line a\n`,
    ) + // "end line a" is only on the new side, below the wide line
    createTwoFilesPatch("a/src/b.ts", "b/src/b.ts", "one\n", "end line b\n");
  const { renderOnce, captureCharFrame, mockInput, renderer } =
    await testRender(
      <DiffScreen
        call={{ id: "e", title: "wide", kind: "edit", status: "done", diff }}
      />,
      { width: 80, height: 40 },
    );
  await renderOnce();
  for (const view of ["unified", "split"]) {
    const frame = captureCharFrame();
    expect(frame, view).toContain("end line a");
    expect(frame, view).toContain("end line b");
    mockInput.pressArrow("right");
    await renderOnce();
  }
  renderer.destroy();
});
