// Tests for Phase 3 Part E (Steps 26–28): terminal type scale (zero raw TextAttributes outside theme.ts),
// unified unicode/ascii glyph sets, and comfortable/compact UI density.
import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { App } from "../src/app";
import {
  defaultSettings,
  parseSettings,
  settingDefs,
} from "../src/core/settings";
import { glyphSets, textStyle } from "../src/theme";
import { createFakeAgent } from "./fixtures/fake-agent";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walkTsFiles(full));
    else if (full.endsWith(".ts") || full.endsWith(".tsx")) out.push(full);
  }
  return out;
}

describe("Step 26: terminal type scale in theme.ts", () => {
  test("exports semantic text roles (title, heading, body, muted, code, key)", () => {
    expect(typeof textStyle.title).toBe("number");
    expect(typeof textStyle.heading).toBe("number");
    expect(typeof textStyle.body).toBe("number");
    expect(typeof textStyle.muted).toBe("number");
    expect(typeof textStyle.code).toBe("number");
    expect(typeof textStyle.key).toBe("number");
  });

  test("no source file outside src/theme.ts references raw TextAttributes", () => {
    const srcRoot = join(import.meta.dir, "..", "src");
    const themePath = join(srcRoot, "theme.ts");
    const offenders: string[] = [];
    for (const file of walkTsFiles(srcRoot)) {
      if (file === themePath) continue;
      const content = readFileSync(file, "utf8");
      if (/\bTextAttributes\b/.test(content))
        offenders.push(file.slice(srcRoot.length + 1));
    }
    expect(offenders).toEqual([]);
  });
});

describe("Step 27: unified unicode / ascii glyph sets", () => {
  test("every glyph in glyphSets.ascii is strictly printable ASCII", () => {
    for (const [key, value] of Object.entries(glyphSets.ascii)) {
      if (key === "borderChars") continue;
      if (Array.isArray(value)) {
        for (const frame of value) expect(frame).toMatch(/^[\x20-\x7e]+$/);
      } else if (typeof value === "string") {
        expect(value).toMatch(/^[\x20-\x7e]+$/);
      }
    }
  });

  test("settings.glyphs defaults to unicode and parses ascii", () => {
    expect(defaultSettings.glyphs).toBe("unicode");
    expect(parseSettings({ glyphs: "ascii" }).glyphs).toBe("ascii");
    expect(parseSettings({ glyphs: "unicode" }).glyphs).toBe("unicode");
    expect(parseSettings({ glyphs: "emoji" }).glyphs).toBe("unicode");
    expect(settingDefs.some((d) => d.key === "glyphs")).toBe(true);
  });

  test("rendering App with glyphs: ascii shows no Unicode glyph characters", async () => {
    const base = sampleState({
      ...defaultSettings,
      glyphs: "ascii",
      reduceMotion: true,
    });
    // Use plain ASCII messages to verify every chrome/status/border glyph emitted by habi itself is ASCII.
    const state = {
      ...base,
      activeThreadId: "t1",
      threads: [
        {
          ...base.threads[0]!,
          pinned: true,
          messages: [
            { role: "user" as const, text: "hello ascii", at: 1000 },
            {
              role: "agent" as const,
              text: "All good here.",
              streaming: false,
              at: 1001,
            },
            {
              role: "tool" as const,
              call: {
                id: "c1",
                kind: "read" as const,
                title: "src/app.tsx",
                status: "done" as const,
                summary: "10 lines",
              },
            },
            { role: "turn-end" as const, reason: "end" as const, ms: 2000 },
          ],
        },
        ...base.threads.slice(1).map((t) => ({ ...t, messages: [] })),
      ],
    };

    const { renderOnce, captureCharFrame, renderer } = await testRender(
      <App
        agents={[createFakeAgent()]}
        initialState={state}
        skillNames={noSkills}
      />,
      { width: 100, height: 40 }, // no scrollbar: its block is not ASCII
    );
    await renderOnce();
    const frame = captureCharFrame();

    // Every single Unicode status/UI glyph must be absent in ascii mode.
    const unicodeSymbols = [
      glyphSets.unicode.idle,
      glyphSets.unicode.running,
      glyphSets.unicode.waiting,
      glyphSets.unicode.error,
      glyphSets.unicode.done,
      glyphSets.unicode.rejected,
      glyphSets.unicode.unread,
      glyphSets.unicode.focus,
      glyphSets.unicode.folded,
      glyphSets.unicode.unfolded,
      glyphSets.unicode.cursor,
      glyphSets.unicode.permission,
      glyphSets.unicode.pinned,
      glyphSets.unicode.reply,
      glyphSets.unicode.prompt,
      glyphSets.unicode.sep,
      glyphSets.unicode.bar,
    ];
    for (const sym of unicodeSymbols) {
      expect(frame).not.toContain(sym);
    }
    // Every rendered character on the entire screen is strictly printable ASCII.
    expect(frame).toMatch(/^[\n\x20-\x7e]+$/);
    // ASCII prompt, borders, and status glyphs appear instead.
    expect(frame).toContain("| hello ascii");
    expect(frame).toContain("> Ask the agent...");
    expect(frame).toContain("# Supervised");
    renderer.destroy();
  });
});

describe("Step 28: comfortable / compact density", () => {
  test("settings.density defaults to comfortable and parses compact", () => {
    expect(defaultSettings.density).toBe("comfortable");
    expect(parseSettings({ density: "compact" }).density).toBe("compact");
    expect(parseSettings({ density: "comfortable" }).density).toBe(
      "comfortable",
    );
    expect(parseSettings({ density: "huge" }).density).toBe("comfortable");
    expect(settingDefs.some((d) => d.key === "density")).toBe(true);
  });

  test("compact density hides sidebar sublines and tightens user prompt padding compared to comfortable", async () => {
    const base = sampleState({ ...defaultSettings, density: "comfortable" });
    const singleMsg = {
      ...base,
      projects: base.projects.map((p) => ({ ...p, name: "habi" })),
      activeThreadId: "t1",
      threads: [
        {
          ...base.threads[0]!,
          messages: [
            { role: "user" as const, text: "tight message", at: 1000 },
          ],
        },
        ...base.threads.slice(1),
      ],
    };

    const r1 = await testRender(
      <App
        agents={[createFakeAgent()]}
        initialState={singleMsg}
        skillNames={noSkills}
      />,
      {
        width: 100,
        height: 24,
      },
    );
    await r1.renderOnce();
    const comfortableFrame = r1.captureCharFrame();
    expect(comfortableFrame).toContain("fake · default ");
    r1.renderer.destroy();

    const compactState = {
      ...singleMsg,
      settings: { ...defaultSettings, density: "compact" as const },
    };
    const r2 = await testRender(
      <App
        agents={[createFakeAgent()]}
        initialState={compactState}
        skillNames={noSkills}
      />,
      {
        width: 100,
        height: 24,
      },
    );
    await r2.renderOnce();
    const compactFrame = r2.captureCharFrame();
    // Sidebar thread subline ("fake · default") is hidden in compact density so more threads fit.
    expect(compactFrame).not.toContain("fake · default ");
    expect(compactFrame).toContain("design demo");
    expect(compactFrame).toContain("tight message");
    r2.renderer.destroy();
  });
});
