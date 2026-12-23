import type { testRender } from "@opentui/react/test-utils";

type Ui = Pick<
  Awaited<ReturnType<typeof testRender>>,
  "mockInput" | "renderOnce" | "captureCharFrame"
>;

/** Renders until the frame has the text (or, with gone, no longer has it). */
export async function shows(ui: Ui, text: string, gone = false) {
  for (let i = 0; i < 200; i++) {
    await ui.renderOnce();
    const frame = ui.captureCharFrame();
    if (frame.includes(text) !== gone) return frame;
    await Bun.sleep(10);
  }
  throw new Error(
    `${gone ? "still" : "never"} shown: ${text}\n${ui.captureCharFrame()}`,
  );
}

/** Waits for what a turn does: it starts after git has answered. */
export async function until(ok: () => boolean) {
  for (let i = 0; i < 300 && !ok(); i++) await Bun.sleep(10);
}

/** Review ignores an Enter that comes this soon after another one. */
const readReview = () => Bun.sleep(270);

/** Goes from the chosen folder through the steps with Enter, as proposed, agrees to a dirty checkout, and starts. */
export async function acceptSteps(ui: Ui) {
  await shows(ui, "Step 2/4");
  ui.mockInput.pressEnter();
  await shows(ui, "Step 3/4");
  ui.mockInput.pressEnter();
  return startReviewed(ui);
}

export async function startReviewed(ui: Ui) {
  const review = await shows(ui, "Step 4/4");
  for (const _ of review.matchAll(/Agree first/g)) {
    await readReview();
    ui.mockInput.pressEnter();
  }
  await readReview();
  await ui.renderOnce();
  ui.mockInput.pressEnter();
  return shows(ui, "New thread · Step", true);
}

/** Ctrl+N, the first project, its current checkout: the Agent step's frame. */
export async function agentStep(ui: Ui) {
  await ui.renderOnce();
  ui.mockInput.pressTab(); // focus leaves the prompt
  ui.mockInput.pressKey("n", { ctrl: true });
  await shows(ui, "Step 1/4");
  ui.mockInput.pressTab(); // path → projects
  await ui.renderOnce();
  ui.mockInput.pressEnter();
  await shows(ui, "Step 2/4");
  ui.mockInput.pressEnter();
  return shows(ui, "Step 3/4");
}
