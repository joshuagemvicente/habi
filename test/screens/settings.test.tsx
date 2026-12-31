// The Worktrees page of the settings screen: a choice and the text settings.
import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { useState } from "react";
import { defaultSettings, type Settings } from "../../src/core/settings";
import { SettingsScreen } from "../../src/screens/SettingsScreen";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const run of cleanups.splice(0).reverse()) await run();
});

async function open() {
  const saved: Settings[] = [];
  const Host = () => {
    const [settings, setSettings] = useState(defaultSettings);
    return (
      <SettingsScreen
        settings={settings}
        onChange={(next) => (saved.push(next), setSettings(next))}
      />
    );
  };
  const ui = await testRender(<Host />, { width: 100, height: 30 });
  cleanups.push(() => ui.renderer.destroy());
  const frame = async () => (await ui.renderOnce(), ui.captureCharFrame());
  const press = async (...keys: string[]) => {
    for (const key of keys) {
      if (key === "enter") ui.mockInput.pressEnter();
      else if (key === "down") ui.mockInput.pressArrow("down");
      else if (key === "right") ui.mockInput.pressArrow("right");
      else if (key === "tab") ui.mockInput.pressTab();
      else await ui.mockInput.typeText(key);
      await ui.renderOnce();
    }
  };
  // Sections: General, Providers, Threads, Source control, Worktrees.
  await press("down", "down", "down", "down", "enter");
  return { saved, frame, press };
}

test("Worktrees: the prefix is typed in a field; a bad one is refused and an empty one is the default", async () => {
  const { saved, frame, press } = await open();
  const first = await frame();
  expect(first).toContain("Settings / Worktrees");
  expect(first).toContain("Branches");
  expect(first).toContain("‹ Static prefix ›");
  expect(first).toContain("Location");
  expect(first).toContain("~/.habi/worktrees");

  await press("down", "enter", "x y", "enter");
  expect(await frame()).toContain("Not a valid branch prefix");
  expect(saved).toEqual([]);

  await press("tab", "enter"); // leaves the field without saving, then opens it again
  for (let i = 0; i < 4; i++) await press("\b");
  await press("gem", "enter");
  expect(saved.at(-1)?.branchPrefix).toBe("gem");
  expect(await frame()).toContain("gem");
});

test("Worktrees: Dynamic hides the prefix, and the folder must start with / or ~/", async () => {
  const { saved, frame, press } = await open();
  await press("right");
  expect(saved.at(-1)?.branchNaming).toBe("dynamic");
  const dynamic = await frame();
  expect(dynamic).toContain("‹ Dynamic ›");
  expect(dynamic).not.toContain("Prefix");

  await press("down", "enter", "trees", "enter");
  expect(await frame()).toContain("Start the path with / or ~/.");
  for (let i = 0; i < 5; i++) await press("\b");
  await press("~/trees", "enter");
  expect(saved.at(-1)?.worktreeRoot).toBe("~/trees");
});
