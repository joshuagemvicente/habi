// The message about a thread's folder: whole at the top right, each time the thread is opened.
import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import { act } from "react";
import { App } from "../../src/app";
import { Toast } from "../../src/components/Toast";
import { defaultSettings } from "../../src/core/settings";
import { goneText } from "../../src/workspace/context";
import { createFakeAgent } from "../fixtures/fake-agent";
import { sampleState } from "../fixtures/sample";

const root = "/Users/someone/projects/a-project-with-a-long-name";
/** The words of the toast, without its border and line breaks. */
const words = (frame: string) =>
  frame
    .split("\n")
    .flatMap((l) => l.match(/│([^│]*)│\s*$/)?.[1]?.trim() ?? [])
    .join(" ");

async function open(width: number) {
  const sample = sampleState(defaultSettings);
  const [first, second] = sample.threads;
  const ui = await testRender(
    <App
      agents={[createFakeAgent()]}
      initialState={{
        ...sample,
        activeThreadId: first!.id,
        workspaces: [
          {
            ...{ id: "w", root, kind: "folder", owner: "external" },
            ...{ state: "unavailable", error: goneText(root), observedAt: 1 },
          },
        ] as typeof sample.workspaces,
        threads: [{ ...first!, workspaceId: "w" }, second!].map((t) => ({
          ...t,
          ...{ status: "idle" as const, approval: null, messages: [] },
        })),
      }}
      skillNames={() => new Set()}
    />,
    { width, height: 30 },
  );
  const frame = async () => {
    await Bun.sleep(40);
    await ui.renderOnce();
    return ui.captureCharFrame();
  };
  return { ...ui, frame };
}

test.each([80, 100, 160])(
  "at %i columns the whole message shows until a click, and again when the thread is opened again",
  async (width) => {
    const ui = await open(width);
    const shown = await ui.frame();
    expect(words(shown).replaceAll(" ", "")).toContain(
      goneText(root).replaceAll(" ", ""),
    );
    expect(shown).toContain("Folder problem · /workspace"); // the bar keeps a line that fits
    await act(() => ui.mockMouse.click(width - 10, 2));
    const closed = await ui.frame();
    expect(closed).not.toContain("is not available");
    expect(closed).toContain("Folder problem · /workspace");
    if (width >= 100) {
      // the sidebar is open
      const openThread = async (title: string) => {
        const y = closed.split("\n").findIndex((l) => l.includes(`○ ${title}`));
        await act(() => ui.mockMouse.click(8, y));
        return ui.frame();
      };
      expect(await openThread("add dark mode")).not.toContain("Folder problem");
      expect(await openThread("design demo")).toContain("Open /workspace to");
    }
    act(() => ui.renderer.destroy());
  },
);

test("it closes by itself", async () => {
  const ui = await testRender(<Toast text="Gone." ms={60} />, {
    ...{ width: 60, height: 8 },
  });
  await ui.renderOnce();
  expect(ui.captureCharFrame()).toContain("Gone.");
  await act(() => Bun.sleep(100));
  await ui.renderOnce();
  expect(ui.captureCharFrame()).not.toContain("Gone.");
  act(() => ui.renderer.destroy());
});
