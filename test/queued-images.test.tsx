// A prompt with an image waits in the queue while a turn runs, shows its block there, and Edit gives it back whole.
import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import { createFakeAgent } from "./fixtures/fake-agent";
import { sampleState } from "./fixtures/sample";

test("an image waits in the queue without a Steer button; Edit brings it back; then it is sent", async () => {
  const mock = createFakeAgent({ tickMs: 1 });
  let end = () => {}; // the first turn lasts until the test ends it
  const held = new Promise<void>((r) => (end = r));
  const sent: { text: string; images?: unknown[] }[] = [];
  const agent: typeof mock = {
    ...mock,
    prompt: async (r, e) => {
      sent.push({ text: r.text, images: r.images });
      if (sent.length === 1) await held;
      return mock.prompt(r, e);
    },
  };
  const ui = await testRender(
    <App agents={[agent]} initialState={sampleState()} />,
    {
      width: 120,
      height: 40,
      useMouse: true,
      autoFocus: false,
    },
  );
  const until = async (ok: (f: string) => boolean) => {
    let f = "";
    for (let i = 0; i < 300; i++) {
      await ui.renderOnce();
      if (ok((f = ui.captureCharFrame()))) return f;
      await Bun.sleep(10);
    }
    throw new Error(`never shown:\n${f}`);
  };
  await ui.renderOnce();
  await ui.mockInput.typeText("first");
  ui.mockInput.pressEnter();
  await until((f) => f.includes("Enter steers"));

  await ui.mockInput.pasteBracketedText(
    `${process.cwd()}/test/fixtures/sample.png`,
  );
  await until((f) => f.includes("Enter queues · attachments cannot steer"));
  await ui.mockInput.typeText("look");
  ui.mockInput.pressEnter();
  let f = await until((f) => f.includes("queued 1  [Image #1]look"));
  const row = f.split("\n").findIndex((l) => l.includes("queued 1"));
  const line = f.split("\n")[row]!;
  expect(line).not.toContain("Steer");
  expect(line).toContain("Send now");

  await ui.mockMouse.click(line.indexOf("Edit") + 1, row);
  f = await until((f) => !f.includes("queued 1"));
  expect(f).toContain("[Image #1]look");
  ui.mockInput.pressEnter(); // still running: back in the queue
  await until((f) => f.includes("queued 1  [Image #1]look"));
  expect(sent).toHaveLength(1);
  end();
  await until(() => sent.length > 1);
  expect(sent[1]!.text).toBe("[Image #1]look");
  expect(sent[1]!.images).toHaveLength(1);
  ui.renderer.destroy();
});
