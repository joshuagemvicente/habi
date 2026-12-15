import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "./app";

test("typing a prompt shows it and streams a reply", async () => {
  const { mockInput, renderOnce, captureCharFrame, renderer } = await testRender(<App />, { width: 100, height: 24 });
  await renderOnce();
  expect(captureCharFrame()).toContain("Threads");

  await mockInput.typeText("hello agent");
  mockInput.pressEnter();
  await Bun.sleep(1200);
  await renderOnce();

  const frame = captureCharFrame();
  expect(frame).toContain("› hello agent");
  expect(frame).toContain("will stream in here.");
  renderer.destroy();
});

test("hides the thread sidebar under 90 columns", async () => {
  const { renderOnce, captureCharFrame, renderer } = await testRender(<App />, { width: 80, height: 24 });
  await renderOnce();
  const frame = captureCharFrame();
  expect(frame).not.toContain("Threads");
  expect(frame).toContain("Prompt");
  renderer.destroy();
});

test("asks for a bigger terminal under 80x24", async () => {
  const { renderOnce, captureCharFrame, renderer } = await testRender(<App />, { width: 70, height: 20 });
  await renderOnce();
  expect(captureCharFrame()).toContain("likha needs 80x24 (now 70x20)");
  renderer.destroy();
});
