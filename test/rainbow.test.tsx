// "ultrathink" and "ultracode" in a Claude thread: one colour per letter, in the prompt and in the sent message.
import { expect, test } from "bun:test";
import type { TextareaRenderable } from "@opentui/core";
import { RGBA } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { createRef, useState } from "react";
import { App } from "../src/app";
import { Composer } from "../src/components/Composer";
import { ThemeProvider } from "../src/hooks/useTheme";
import { rainbowSpans } from "../src/state/rainbow";
import { RAINBOW, themePresets, themes, type ThemeId } from "../src/theme";
import { createFakeAgent } from "./fixtures/fake-agent";
import { sampleState } from "./fixtures/sample";

test("rainbowSpans: whole words in any case, not a part of a /command", () => {
  const words = (text: string, taken?: { start: number; end: number }[]) => [
    ...new Set(rainbowSpans(text, "dark", taken).map((s) => s.start)),
  ];
  expect(words("ultrathink")).toHaveLength(10);
  expect(words("Do it, ULTRACODE.")).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15]);
  expect(words("ultrathinking ultracoder megaultracode")).toEqual([]);
  expect(words("/ultracode", [{ start: 0, end: 10 }])).toEqual([]);
});

test("each colour is readable on every theme's backgrounds", () => {
  const light = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05;
  };
  for (const t of [
    ...Object.values(themes),
    ...themePresets.map((p) => p.theme),
  ])
    for (const bg of [t.bg.base, t.bg.user])
      for (const fg of RAINBOW[t.mode]) {
        const [a, b] = [light(fg), light(bg)];
        expect(Math.max(a, b) / Math.min(a, b)).toBeGreaterThanOrEqual(4.5);
      }
});

type Ui = Awaited<ReturnType<typeof testRender>>;
/** The colours of the word's letters where it shows last, or [] when it is one span of one colour. */
const letters = (ui: Ui, word: string) => {
  for (const { spans } of ui.captureSpans().lines.toReversed()) {
    const cells = spans.flatMap((s) =>
      [...s.text].map((char) => ({ char, fg: s.fg.toInts().join() })),
    );
    const at = cells
      .map((c) => c.char)
      .join("")
      .indexOf(word);
    if (at >= 0) return cells.slice(at, at + word.length).map((c) => c.fg);
  }
  throw new Error(`"${word}" does not show`);
};
const rainbow = (mode: "dark" | "light", n: number) =>
  Array.from({ length: n }, (_, i) =>
    RGBA.fromHex(RAINBOW[mode][i % RAINBOW[mode].length]!)
      .toInts()
      .join(),
  );

for (const [themeId, mode] of [
  ["catppuccin", "dark"],
  ["catppuccin-latte", "light"],
] as [ThemeId, "dark" | "light"][])
  test(`the prompt: edited letter by letter; plain without Claude (${mode})`, async () => {
    const box = createRef<TextareaRenderable>();
    let setClaude = (_: boolean) => {};
    function View() {
      const [claude, set] = useState(true);
      setClaude = set;
      return (
        <Composer
          initialDraft={{ text: "" }}
          inputRef={box}
          busy={null}
          claude={claude}
          focused
          onFocus={() => {}}
          onSubmit={() => true}
          onDraftChange={() => {}}
          history={[]}
          loadPulls={async () => []}
        />
      );
    }
    const ui = await testRender(
      <ThemeProvider themeId={themeId} glyphMode="unicode">
        <View />
      </ThemeProvider>,
      { width: 80, height: 10 },
    );
    const draw = async () => {
      for (let i = 0; i < 3; i++) (await ui.renderOnce(), await Bun.sleep(5));
    };
    await draw();
    await ui.mockInput.typeText("ultrathin");
    await draw();
    expect(new Set(letters(ui, "ultrathin")).size).toBe(1);
    await ui.mockInput.typeText("k 日本 Ultracode");
    await draw();
    expect(letters(ui, "ultrathink")).toEqual(rainbow(mode, 10));
    expect(letters(ui, "Ultracode")).toEqual(rainbow(mode, 9));

    setClaude(false);
    await draw();
    expect(new Set(letters(ui, "Ultracode")).size).toBe(1);
    setClaude(true);
    await draw();
    expect(letters(ui, "Ultracode")).toEqual(rainbow(mode, 9));

    ui.mockInput.pressBackspace(); // one letter, not the word
    await draw();
    expect(box.current!.plainText).toBe("ultrathink 日本 Ultracod");
    expect(new Set(letters(ui, "Ultracod")).size).toBe(1);
    ui.renderer.destroy();
  });

for (const id of ["claude", "codex"] as const)
  test(`a sent message of a thread that uses ${id}`, async () => {
    const s = sampleState();
    const threads = s.threads.map((t) => ({
      ...t,
      agentId: id,
      model: undefined,
    }));
    const ui = await testRender(
      <App
        agents={[createFakeAgent({ id, tickMs: 1 })]}
        initialState={{ ...s, threads }}
      />,
      { width: 120, height: 40 },
    );
    await ui.renderOnce();
    await ui.mockInput.typeText("ultrathink about it");
    ui.mockInput.pressEnter();
    for (let i = 0; i < 100; i++) {
      await ui.renderOnce();
      if (/ultrathink about it +\d+:\d+/.test(ui.captureCharFrame())) break;
      await Bun.sleep(10);
    }
    const colors = letters(ui, "ultrathink");
    if (id === "claude") expect(colors).toEqual(rainbow("dark", 10));
    else expect(new Set(colors).size).toBe(1);
    ui.renderer.destroy();
  });
