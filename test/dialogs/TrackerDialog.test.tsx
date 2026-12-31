import { testRender } from "@opentui/react/test-utils";
import { expect, test } from "bun:test";
import { TrackerDialog } from "../../src/dialogs/TrackerDialog";
import { trackers } from "../../src/workspace/issues";

const tracker = (id: string) => trackers.find((t) => t.id === id)!;

async function open(
  id: string,
  onSave: (values: Record<string, string>) => Promise<string>,
  saved?: { token: string; site?: string; email?: string },
) {
  const log: string[] = [];
  const ui = await testRender(
    <TrackerDialog
      tracker={tracker(id)}
      saved={saved}
      onSave={onSave}
      onClose={() => log.push("close")}
      width={100}
    />,
    { width: 100, height: 30 },
  );
  const show = async () => (
    await Bun.sleep(20),
    await ui.renderOnce(),
    ui.captureCharFrame()
  );
  return { ui, log, show };
}

test("Linear asks only for the key, never shows it, and says who it connected as", async () => {
  let got: Record<string, string> = {};
  const { ui, show } = await open("linear", async (v) => ((got = v), "Ann"));
  let frame = await show();
  expect(frame).toContain("API key");
  expect(frame).not.toContain("Site");
  await ui.mockInput.typeText("lin_secret");
  frame = await show();
  expect(frame).not.toContain("lin_secret");
  expect(frame).toContain("••••••••••");
  ui.mockInput.pressEnter();
  frame = await show();
  expect(got.token).toBe("lin_secret");
  expect(frame).toContain("Connected as Ann.");
  ui.renderer.destroy();
});

test("Jira has three fields; Tab moves between them; a refusal shows its reason", async () => {
  let got: Record<string, string> = {};
  const { ui, show, log } = await open("jira", async (v) => {
    got = v;
    throw new Error("Jira refused the token.");
  });
  await ui.mockInput.typeText("acme");
  ui.mockInput.pressTab();
  await ui.mockInput.typeText("ann@example.com");
  ui.mockInput.pressTab();
  await ui.mockInput.typeText("tok");
  ui.mockInput.pressEnter();
  const frame = await show();
  expect(got).toEqual({ site: "acme", email: "ann@example.com", token: "tok" });
  expect(frame).toContain("Jira refused the token.");
  expect(frame).toContain("acme");
  ui.mockInput.pressEscape();
  await show();
  expect(log).toEqual(["close"]);
  ui.renderer.destroy();
});

test("A tracker that is set up opens with its site and e-mail, and without its token", async () => {
  const { ui, show } = await open("jira", async () => "Ann", {
    token: "old-token",
    site: "https://acme.atlassian.net",
    email: "ann@example.com",
  });
  const frame = await show();
  expect(frame).toContain("acme.atlassian.net");
  expect(frame).toContain("ann@example.com");
  expect(frame).not.toContain("old-token");
  expect(frame).toContain("saved");
  ui.renderer.destroy();
});
