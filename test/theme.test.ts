import { describe, expect, test } from "bun:test";
import { resolveTheme, themeOptions, themePresets, themes } from "../src/theme";

describe("themes", () => {
  test("provides 10 curated developer/vibecoder presets plus Auto", () => {
    expect(themePresets).toHaveLength(10);
    expect(themeOptions).toHaveLength(11);
    expect(themeOptions[0]!.id).toBe("auto");
    const ids = new Set(themeOptions.map((t) => t.id));
    expect(ids.size).toBe(11);
  });

  test("auto follows terminal dark or light mode; presets resolve their own palette", () => {
    expect(resolveTheme("auto", "dark")).toBe(themes.dark);
    expect(resolveTheme("auto", "light")).toBe(themes.light);
    for (const preset of themePresets) {
      expect(resolveTheme(preset.id, "dark")).toBe(preset.theme);
      expect(resolveTheme(preset.id, "light")).toBe(preset.theme);
      // Every colour token is a valid 6-digit hex colour
      const all = [
        ...Object.values(preset.theme.bg),
        ...Object.values(preset.theme.text),
        ...Object.values(preset.theme.border),
        ...Object.values(preset.theme.status),
      ];
      for (const hex of all) expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});
