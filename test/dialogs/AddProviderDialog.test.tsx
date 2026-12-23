import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import type { AgentInstance } from "../../src/agents/instance";
import {
  AddProviderDialog,
  idFromName,
  parseEnv,
} from "../../src/dialogs/AddProviderDialog";

test("the id comes from the name; env is KEY=value words", () => {
  expect(idFromName("  Claude Personal! ")).toBe("claude_personal");
  expect(parseEnv("A=1  B=x=y")).toEqual({ A: "1", B: "x=y" });
  expect(parseEnv("")).toEqual({});
  expect(parseEnv("A=1 nope")).toBe('"nope" is not KEY=value');
});

async function open(taken: string[] = ["claude", "codex"]) {
  const added: [AgentInstance, boolean][] = [];
  const log: string[] = [];
  const ui = await testRender(
    <AddProviderDialog
      taken={taken}
      onAdd={async (i, s) => void added.push([i, s])}
      onClose={() => log.push("close")}
      width={100}
    />,
    { width: 100, height: 20, kittyKeyboard: true },
  );
  const frame = async () => (
    await Bun.sleep(20),
    await ui.renderOnce(),
    ui.captureCharFrame()
  );
  const type = async (text: string) => (
    await ui.mockInput.typeText(text),
    frame()
  );
  return { ...ui, frame, type, added, log };
}

test("page 1 picks Codex, page 2 fills the fields; Enter adds it with the id and CODEX_HOME's folder", async () => {
  const ui = await open();
  expect(await ui.frame()).toContain("▸ Claude");
  ui.mockInput.pressArrow("right");
  expect(await ui.frame()).toContain("▸ Codex");
  ui.mockInput.pressEnter();
  let frame = await ui.frame();
  expect(frame).toContain("(CODEX_HOME)");
  await ui.type("Codex Work");
  expect(await ui.frame()).toContain("id codex_work");
  (ui.mockInput.pressTab(), await ui.frame());
  await ui.type("~/.codex_work");
  (ui.mockInput.pressTab(), await ui.frame());
  (ui.mockInput.pressTab(), await ui.frame()); // binary stays empty
  await ui.type("OPENAI_BASE_URL=https://gw");
  ui.mockInput.pressEnter();
  await ui.frame();
  expect(ui.added).toEqual([
    [
      {
        id: "codex_work",
        agent: "codex",
        name: "Codex Work",
        configDir: "~/.codex_work",
        binary: undefined,
        env: { OPENAI_BASE_URL: "https://gw" },
      },
      false,
    ],
  ]);
  ui.renderer.destroy();
});

test("an id in use is an error and nothing is added; Ctrl+Enter adds and signs in; Esc goes back one page", async () => {
  const ui = await open(["claude", "codex", "claude_work"]);
  await ui.frame();
  ui.mockInput.pressEnter();
  await ui.frame();
  await ui.type("Claude Work");
  ui.mockInput.pressEnter();
  expect(await ui.frame()).toContain("The id claude_work is in use.");
  expect(ui.added).toEqual([]);
  await ui.type("2");
  ui.mockInput.pressEnter({ ctrl: true });
  await ui.frame();
  expect(ui.added.map(([i, s]) => [i.id, i.agent, s])).toEqual([
    ["claude_work2", "claude", true],
  ]);
  ui.mockInput.pressEscape();
  await Bun.sleep(60);
  expect(await ui.frame()).not.toContain("2 Name");
  expect(ui.log).toEqual([]);
  ui.mockInput.pressEscape();
  (await Bun.sleep(60), await ui.frame());
  expect(ui.log).toEqual(["close"]);
  ui.renderer.destroy();
});
