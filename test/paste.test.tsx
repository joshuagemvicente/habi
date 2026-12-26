// A paste goes to the prompt from any pane; ⌘V with only an image arrives as an empty paste.
import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { AgentImage } from "../src/agents/types";
import { App } from "../src/app";
import { Composer } from "../src/components/Composer";
import type { FocusPane } from "../src/state/types";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();

async function setup(focus: FocusPane) {
  const s = sampleState();
  const r = await testRender(
    <App
      initialState={{
        ...s,
        focus,
        threads: s.threads.map((t) => ({
          ...t,
          status: "idle" as const,
          approval: null,
        })),
      }}
      skillNames={noSkills}
    />,
    { width: 120, height: 32 },
  );
  const frame = async () => {
    for (let i = 0; i < 3; i++) (await r.renderOnce(), await Bun.sleep(5));
    return r.captureCharFrame();
  };
  const prompt = async () => {
    const lines = (await frame()).split("\n");
    return lines
      .slice(lines.findLastIndex((l) => l.includes("Prompt")))
      .map((l) => l.slice(28))
      .join("\n");
  };
  await frame();
  return { ...r, frame, prompt };
}

for (const pane of ["prompt", "transcript", "sidebar"] as const)
  test(`a paste with the focus on the ${pane} lands in the prompt, which then has the keys`, async () => {
    const { mockInput, prompt, renderer } = await setup(pane);
    await mockInput.pasteBracketedText("pasted words");
    expect(await prompt()).toContain("pasted words");
    await mockInput.typeText(" and typed");
    const now = await prompt();
    expect(now).toContain("pasted words and typed");
    expect(now.split("pasted words")).toHaveLength(2); // once
    renderer.destroy();
  });

test("a dropped image file attaches from the conversation too", async () => {
  const { mockInput, prompt, renderer } = await setup("transcript");
  await mockInput.pasteBracketedText(
    `${process.cwd()}/test/fixtures/sample.png`,
  );
  await Bun.sleep(50);
  expect(await prompt()).toContain("sample.png");
  renderer.destroy();
});

test("the filter keeps its paste, and a dialog's paste does not reach the prompt", async () => {
  const filter = await setup("sidebar");
  filter.mockInput.pressKey("/");
  await filter.frame();
  await filter.mockInput.pasteBracketedText("zebra");
  expect(await filter.prompt()).not.toContain("zebra");
  expect(await filter.frame()).toContain("zebra");
  filter.renderer.destroy();

  const palette = await setup("transcript");
  palette.mockInput.pressKey("k", { ctrl: true });
  await palette.frame();
  await palette.mockInput.pasteBracketedText("zebra");
  palette.mockInput.pressEscape();
  await Bun.sleep(60);
  expect(await palette.prompt()).not.toContain("zebra");
  palette.renderer.destroy();
});

test("an empty paste attaches the clipboard's image; without one nothing happens", async () => {
  let clipboard: AgentImage | undefined;
  const r = await testRender(
    <Composer
      initialDraft={{ text: "" }}
      busy={null}
      focused
      onFocus={() => {}}
      onSubmit={() => true}
      onDraftChange={() => {}}
      readClipboardImage={async () => clipboard}
    />,
    { width: 80, height: 12 },
  );
  const frame = async () => {
    for (let i = 0; i < 3; i++) (await r.renderOnce(), await Bun.sleep(5));
    return r.captureCharFrame();
  };
  const empty = await frame();
  await r.mockInput.pasteBracketedText("");
  expect(await frame()).toBe(empty);
  clipboard = { name: "pasted.png", source: new Uint8Array([1]) };
  await r.mockInput.pasteBracketedText("");
  expect(await frame()).toContain("pasted.png");
  r.renderer.destroy();
});
