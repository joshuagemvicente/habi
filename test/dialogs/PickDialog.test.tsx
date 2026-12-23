import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import { PickDialog } from "../../src/dialogs/PickDialog";

type Props = Parameters<typeof PickDialog>[0];
const models = ["Anthropic", "OpenAI", "Go"].flatMap((group) =>
  Array.from({ length: 30 }, (_, i) => ({
    id: `${group}/${i}`,
    group: `OpenCode · ${group}`,
    name: `Model ${i}`,
  })),
);

async function open(extra: Partial<Props> = {}) {
  const picked: (string | null)[] = [];
  const ui = await testRender(
    <PickDialog
      title="Models"
      verb="select"
      choices={models}
      current="OpenAI/15"
      onPick={(id) => picked.push(id)}
      dialogWidth={80}
      search="Search models…"
      {...extra}
    />,
    { width: 80, height: 24 },
  );
  const frame = async () => (
    await Bun.sleep(20),
    await ui.renderOnce(),
    ui.captureCharFrame()
  );
  return { ...ui, frame, picked };
}

test("a long list scrolls: the title, the hint, the chosen row and its heading always show", async () => {
  const ui = await open();
  const whole = (frame: string) => {
    for (const text of [" Models ", "↑↓ choose", "Search models…", "╰"])
      expect(frame).toContain(text);
  };
  let frame = await ui.frame();
  whole(frame);
  expect(frame).toContain("Model 15  (now)");
  expect(frame).toContain("OpenCode · OpenAI"); // its own row is far above
  for (let i = 0; i < 12; i++) ui.mockInput.pressKey("\x1b[6~"); // PgDn, to the end
  frame = await ui.frame();
  whole(frame);
  expect(frame).toContain("Model 29");
  expect(frame).toContain("OpenCode · Go");
  ui.mockInput.pressEnter();
  await ui.frame();
  expect(ui.picked).toEqual(["Go/29"]);
  ui.renderer.destroy();
});

test("typing filters by every word, in the heading or the name; j and k are letters", async () => {
  const ui = await open({
    choices: [
      { id: "a", group: "Recent", name: "Kimi", shortcut: true },
      { id: "a", group: "OpenCode · Go", name: "Kimi" },
      { id: "b", group: "OpenCode · Zen", name: "Kimi" },
    ],
    current: "a",
  });
  await ui.frame();
  await ui.mockInput.typeText("kimi zen");
  let frame = await ui.frame();
  expect(frame).toContain("OpenCode · Zen");
  expect(frame).not.toContain("OpenCode · Go");
  expect(frame).not.toContain("Recent");
  ui.mockInput.pressEnter();
  await ui.frame();
  expect(ui.picked).toEqual(["b"]);

  await ui.mockInput.typeText("zz");
  frame = await ui.frame();
  expect(frame).toContain("Nothing matches.");
  ui.mockInput.pressEnter();
  await ui.frame();
  expect(ui.picked).toEqual(["b"]);
  ui.renderer.destroy();
});

test("without a search field, j and k move", async () => {
  const ui = await open({ search: undefined });
  await ui.frame();
  ui.mockInput.pressKey("j");
  await ui.frame();
  ui.mockInput.pressEnter();
  await ui.frame();
  expect(ui.picked).toEqual(["OpenAI/16"]);
  ui.renderer.destroy();
});
