// Code in a reply: a shaded box with its language and Copy; Copy gives the source exactly.
import { expect, test } from "bun:test";
import { RGBA } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { useState } from "react";
import { MessageView } from "../src/components/MessageView";
import { CopyContext } from "../src/hooks/useCopy";
import { ThemeProvider } from "../src/hooks/useTheme";
import { useSyntaxStyle } from "../src/hooks/useSyntaxStyle";
import { themePresets, type ThemeId } from "../src/theme";

async function setup(initial: string, themeId: ThemeId, streaming = false) {
  const copied: string[] = [];
  let set = (_: { text: string; streaming: boolean }) => {};
  function View() {
    const [m, setM] = useState({ text: initial, streaming });
    set = setM;
    const syntaxStyle = useSyntaxStyle();
    return (
      <MessageView
        block={{ kind: "message", message: { role: "agent", ...m } } as never}
        agentId="claude"
        root="/tmp"
        width={50}
        folded={false}
        selected={false}
        waitingToolId={null}
        now={0}
        syntaxStyle={syntaxStyle}
      />
    );
  }
  const copy = (text: string) => void copied.push(text);
  const ui = await testRender(
    <ThemeProvider themeId={themeId} glyphMode="unicode">
      <CopyContext.Provider value={copy}>
        <View />
      </CopyContext.Provider>
    </ThemeProvider>,
    { width: 50, height: 24, useMouse: true, autoFocus: false },
  );
  const frame = async () => {
    for (let i = 0; i < 8; i++) (await ui.renderOnce(), await Bun.sleep(10));
    return ui.captureCharFrame();
  };
  return {
    ...ui,
    copied,
    frame,
    set: (text: string, streaming = true) => set({ text, streaming }),
    copy: async (n = 0) => {
      const rows = (await frame()).split("\n");
      const at = rows.flatMap((l, y) => (/ Copy *$/.test(l) ? [y] : []))[n]!;
      await ui.mockMouse.click(rows[at]!.indexOf("Copy") + 1, at);
      return copied.at(-1);
    },
    bg: (text: string) => {
      for (const line of ui.captureSpans().lines)
        for (const s of line.spans)
          if (s.text.includes(text)) return s.bg.toInts();
    },
  };
}

const ts = 'const a = "x";\nif (a) {\n  run(a);\n}';
const md = "# Title\n\n```sh\nnpm test\n```\n\n**bold**";

for (const themeId of ["catppuccin", "catppuccin-latte"] as const)
  test(`a block has a shaded box, its language and Copy (${themeId})`, async () => {
    const t = await setup(
      [
        "Before **strong**",
        "```ts",
        ts,
        "```",
        "```sh",
        "ls -la",
        "```",
        "```",
        "plain",
        "```",
        "````markdown",
        md,
        "````",
        "After",
      ].join("\n"),
      themeId,
    );
    const f = await t.frame();
    expect(f).toContain("Before strong"); // the rest stays formatted
    const labels = f
      .split("\n")
      .flatMap((l) => l.match(/(\S+) +Copy *$/)?.[1] ?? []);
    expect(labels).toEqual(["ts", "sh", "code", "markdown"]);
    for (const source of ["# Title", "```sh", "**bold**"])
      expect(f).toContain(source);
    const shade = RGBA.fromHex(
      themePresets.find((p) => p.id === themeId)!.theme.bg.surface,
    ).toInts();
    for (const word of ["Copy", "run", "ls", "plain", "Title"])
      expect(t.bg(word)).toEqual(shade);
    expect(t.bg("After")).not.toEqual(shade);

    expect(await t.copy(0)).toBe(ts);
    expect(await t.copy(1)).toBe("ls -la");
    expect(await t.copy(3)).toBe(md);
    expect(t.copied).toHaveLength(3);
    t.renderer.destroy();
  });

test("an unfinished block grows while it streams; long lines wrap; a list keeps its block", async () => {
  const t = await setup("```ts\nconst a = 1;", "auto", true);
  expect(await t.frame()).toMatch(/ts +Copy/);
  expect(await t.copy()).toBe("const a = 1;");
  const long = `call(${"abcdefghi, ".repeat(8)}end)`;
  t.set(`\`\`\`ts\nconst a = 1;\n${long}`);
  let f = await t.frame();
  expect(f).toContain("const a = 1;");
  expect(f).toContain("end)");
  t.set(
    `\`\`\`ts\nconst a = 1;\n${long}\n\`\`\`\n- item\n  \`\`\`py\n  x = 1\n  \`\`\``,
    false,
  );
  f = await t.frame();
  expect(f).toMatch(/py +Copy/);
  expect(f.match(/Copy/g)).toHaveLength(2);
  expect(await t.copy(0)).toBe(`const a = 1;\n${long}`);
  expect(await t.copy(1)).toBe("x = 1");
  t.renderer.destroy();
});
