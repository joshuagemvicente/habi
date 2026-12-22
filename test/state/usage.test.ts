import { describe, expect, test } from "bun:test";
import {
  contextPreview,
  fitHints,
  formatTokens,
  usageText,
} from "../../src/state/usage";

describe("formatTokens", () => {
  test("formats raw under 1k, one decimal under 10k, integer k, and M from 1M", () => {
    expect(formatTokens(500)).toBe("500");
    expect(formatTokens(1_000)).toBe("1k");
    expect(formatTokens(9_500)).toBe("9.5k");
    expect(formatTokens(50_000)).toBe("50k");
    expect(formatTokens(200_000)).toBe("200k");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(1_250_000)).toBe("1.3M");
  });
});

describe("contextPreview", () => {
  test("returns null before any usage event or on very narrow widths", () => {
    expect(contextPreview(undefined, 80)).toBeNull();
    expect(contextPreview({ used: 50_000, size: 0 }, 80)).toBeNull();
    expect(contextPreview({ used: 50_000, size: 200_000 }, 31)).toBeNull();
  });

  test("shows percentage and token counts when wide, and drops token counts when narrow", () => {
    expect(contextPreview({ used: 50_000, size: 200_000 }, 80)).toEqual({
      text: "context 25% · 50k / 200k",
      level: "normal",
    });
    expect(contextPreview({ used: 50_000, size: 200_000 }, 40)).toEqual({
      text: "context 25%",
      level: "normal",
    });
  });

  test("sets warning at 80% and error at 95%", () => {
    expect(contextPreview({ used: 158_000, size: 200_000 }, 80)?.level).toBe(
      "normal",
    );
    expect(contextPreview({ used: 160_000, size: 200_000 }, 80)?.level).toBe(
      "warning",
    );
    expect(contextPreview({ used: 188_000, size: 200_000 }, 80)?.level).toBe(
      "warning",
    );
    expect(contextPreview({ used: 190_000, size: 200_000 }, 80)?.level).toBe(
      "error",
    );
  });
});

describe("usageText", () => {
  test("omits context percentage (shown on composer) and keeps cost and busiest limit", () => {
    const now = Date.UTC(2026, 11, 20, 0, 0, 0);
    const resetsAt = new Date(now + 90 * 60_000).toISOString();
    expect(
      usageText(
        { used: 50_000, size: 200_000, cost: 0.42 },
        [
          { label: "Session", usedPercent: 62, resetsAt },
          { label: "Week", usedPercent: 20 },
        ],
        now,
      ),
    ).toBe("$0.42 · limit 62% · resets in 1h 30m");
  });
});

describe("fitHints", () => {
  test("includes only whole hints that fit within the column budget", () => {
    const hints = ["^B sidebar", "^N new", "F5 palette", "F1 help"];
    expect(fitHints(hints, 60)).toBe(
      "^B sidebar · ^N new · F5 palette · F1 help",
    );
    expect(fitHints(hints, 32)).toBe("^B sidebar · ^N new · F5 palette");
    expect(fitHints(hints, 20)).toBe("^B sidebar · ^N new");
    expect(fitHints(hints, 10)).toBe("^B sidebar");
    expect(fitHints(hints, 5)).toBe("");
  });
});
