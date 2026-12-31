import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "../src/app";

// Settings › Integrations, source control: habi finds the CLIs and lists what they need. It never installs one.
test("a provider's row lists its prerequisites; Enter only turns it on or off; r checks again; o opens its docs", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "habi-source-")), "s.json");
  const have = new Set(["gh"]);
  const ran: string[] = [];
  const opened: string[] = [];
  const { mockInput, renderOnce, captureCharFrame, renderer } =
    await testRender(
      <App
        settingsPath={path}
        skillNames={() => new Set()}
        openUrl={(url) => opened.push(url)}
        sourceStatus={async (p, on) => ({
          installed: have.has(p.cli.binary),
          account: on && p.id === "github" ? "octo" : null,
        })}
        installRunner={async (method) => {
          ran.push(method.command);
          return { ok: true, code: 0, output: "" };
        }}
      />,
      { width: 140, height: 50 },
    );
  const frame = async () => (
    await Bun.sleep(40),
    await renderOnce(),
    captureCharFrame()
  );
  await renderOnce();
  (mockInput.pressKey("F2"), await frame());
  for (let i = 0; i < 3; i++) (mockInput.pressArrow("down"), await frame()); // General → Integrations
  let shown = await frame();
  expect(shown).toContain("Settings / Integrations");
  expect(shown).toContain("● signed in as octo"); // GitHub: on from the start
  expect(shown).toContain("○ off · glab not found");
  expect(shown).toContain("1. Install: brew install gh"); // the prerequisites of the chosen row only
  expect(shown).not.toContain("brew install glab");

  (mockInput.pressEnter(), await frame()); // into the rows: GitHub
  (mockInput.pressArrow("down"), await frame()); // GitLab
  shown = await frame();
  expect(shown).toContain("1. Install: brew install glab");
  expect(shown).toContain("2. Sign in: glab auth login");
  expect(shown).toContain("Docs: https://gitlab.com/gitlab-org/cli");
  mockInput.pressEnter();
  shown = await frame();
  expect(shown).toContain("● on · glab not found");
  expect((await Bun.file(path).json()).sourceControl).toEqual({ gitlab: true });

  have.add("glab"); // the user installed it in another terminal
  mockInput.pressKey("r");
  expect(await frame()).toContain("● on · not signed in");

  mockInput.pressKey("o");
  await frame();
  expect(opened).toEqual(["https://gitlab.com/gitlab-org/cli"]);

  mockInput.pressEnter();
  await frame();
  expect((await Bun.file(path).json()).sourceControl).toEqual({
    gitlab: false,
  });
  expect(ran).toEqual([]);
  renderer.destroy();
});
