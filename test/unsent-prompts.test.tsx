// What the user sees and keeps when a prompt is refused, cannot be sent, or may be lost (P0: prompt delivery).
import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import type { ClientLink } from "../src/core/service";
import { createServiceCore, type ServiceCore } from "../src/core/service";
import type { Attachment } from "../src/agents/types";
import { createFakeAgent } from "./fixtures/fake-agent";
import { cuttable } from "./fixtures/links";
import { sampleState } from "./fixtures/sample";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const run of cleanups.splice(0)) await run();
});

function service() {
  const sent: { text: string; images?: Attachment[] }[] = [];
  const core = createServiceCore({
    agents: [
      {
        ...createFakeAgent(),
        prompt: (r) => (sent.push(r), new Promise<void>(() => {})), // a turn that does not end
      },
    ],
    initialState: sampleState(),
    quitTimeoutMs: 10,
  });
  cleanups.push(() => core.stop());
  return { core, sent };
}

/** One terminal on a link the test can cut; events are held back while `hold` is set, so it decides on old state. */
async function terminal(core: ServiceCore) {
  const c = cuttable(core);
  let hold = false;
  const link: ClientLink = {
    ...c.link,
    onFrame: (l) =>
      c.link.onFrame((f) => void ((hold && f.type === "event") || l(f))),
  };
  let attach: (link: ClientLink) => void = () => {};
  const ui = await testRender(
    <App
      agents={[createFakeAgent()]}
      initialState={sampleState()}
      skillNames={() => new Set<string>()}
      link={link}
      reconnect={() => new Promise((r) => (attach = r))}
    />,
    { width: 120, height: 40, useMouse: true, autoFocus: false },
  );
  cleanups.push(() => ui.renderer.destroy());
  const frame = async () => (
    await ui.renderOnce(),
    await Bun.sleep(5),
    await ui.renderOnce(),
    ui.captureCharFrame()
  );
  await frame();
  return {
    ...ui,
    ...c,
    frame,
    hold: (on: boolean) => (hold = on),
    back: (to: ServiceCore) => attach(cuttable(to).link),
    submit: async (text: string) => {
      await ui.mockInput.typeText(text);
      ui.mockInput.pressEnter();
      return frame();
    },
    click: async (label: string) => {
      const lines = ui.captureCharFrame().split("\n");
      const y = lines.findIndex((l) => l.includes(label));
      await ui.mockMouse.click(lines[y]!.indexOf(label) + 1, y);
      return frame();
    },
  };
}
const REFUSED = "Message was not sent. This thread is busy.";
const LOST = "Connection lost before confirmation.";

test("while reconnecting the status stays, Enter keeps the draft, and it goes out once connected", async () => {
  const { core, sent } = service();
  const t = await terminal(core);
  t.cut();
  let f = await t.submit("keep me");
  expect(f).toContain("Reconnecting… Your draft is safe.");
  expect(f).toContain("❯ keep me");
  t.back(core);
  f = await t.frame();
  expect(f).not.toContain("Reconnecting");
  expect(f).toContain("❯ keep me");
  t.mockInput.pressEnter();
  await core.engine.settled();
  f = await t.frame();
  expect(f).toContain("┃ keep me");
  expect(sent.map((s) => s.text)).toEqual(["keep me"]);
});

test("a refused prompt goes back into the empty box with its attachment and the reason", async () => {
  const { core, sent } = service();
  const t = await terminal(core);
  t.hold(true);
  await core.engine.send("t1", "from the other terminal");
  await t.mockInput.pasteBracketedText("x".repeat(40_000));
  const f = await t.submit("mine");
  expect(f).toContain(REFUSED);
  expect(f).toContain("❯ mine");
  expect(f).toContain("pasted text 1");
  expect(sent.map((s) => s.text)).toEqual(["from the other terminal"]);
});

test("a newer draft is never overwritten: the refused prompt waits above it, ↑ or a click puts it back", async () => {
  const { core } = service();
  const t = await terminal(core);
  t.hold(true);
  await core.engine.send("t1", "from the other terminal");
  t.lose("acks"); // the refusal arrives only with the reconnect, after the user typed on
  await t.submit("first idea");
  await t.mockInput.typeText("second idea");
  t.cut();
  t.back(core);
  let f = await t.frame();
  expect(f).toContain(REFUSED);
  expect(f).toContain("❯ second idea");
  expect(f).toContain("first idea");

  t.mockInput.pressArrow("up");
  f = await t.frame();
  expect(f).toContain("❯ first idea");
  t.mockInput.pressArrow("down");
  f = await t.frame();
  expect(f).toContain("❯ second idea"); // still there

  f = await t.click("↑ Put back");
  expect(f).toContain("❯ first idea");
  expect(f).not.toContain("second idea"); // swapped, never joined
  expect(f).not.toContain("Put back");
  expect(f).toContain("Your other draft is one ↑ away.");
  await t.click("fix login bug"); // also after a look at another thread
  await t.click("design demo");
  await t.click("Prompt");
  t.mockInput.pressArrow("up");
  expect(await t.frame()).toContain("❯ second idea");
});

test("unknown delivery warns, is not put back by itself, and Dismiss removes it", async () => {
  const first = service();
  const t = await terminal(first.core);
  t.lose("acks");
  await t.submit("did it arrive");
  t.cut();
  let f = await t.frame();
  expect(f).toContain("Checking if it was sent…  did it arrive");
  const second = service();
  t.back(second.core);
  f = await t.frame();
  expect(f).toContain(LOST);
  expect(f).toContain("Ask the agent");
  expect(second.sent).toEqual([]);
  f = await t.click("Dismiss");
  expect(f).not.toContain(LOST);
});

test("a draft keeps its attachments when the user looks at another thread", async () => {
  const { core, sent } = service();
  const t = await terminal(core);
  await t.mockInput.pasteBracketedText("x".repeat(40_000));
  await t.mockInput.typeText("look at this");
  expect(await t.frame()).toContain("pasted text 1");
  await t.click("fix login bug");
  expect(await t.frame()).not.toContain("pasted text 1");
  await t.click("design demo");
  const f = await t.frame();
  expect(f).toContain("pasted text 1");
  expect(f).toContain("❯ look at this");
  expect(sent).toEqual([]);
});
