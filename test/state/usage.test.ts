import type { Limit } from "../../src/agents/types";
import { describe, expect, test } from "bun:test";
import {
  contextPreview,
  fitHints,
  formatTokens,
  usageParts,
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

describe("usageParts", () => {
  const now = Date.UTC(2026, 11, 20);
  const after = (hours: number) =>
    new Date(now + hours * 3_600_000).toISOString();
  // As claude-agent-acp and codex-acp report them (quota/status_update).
  const claude: Limit[] = [
    {
      label: "Weekly limit",
      pool: "plan",
      window: "P7D",
      usedPercent: 41,
      resetsAt: after(77),
    },
    {
      label: "5-hour limit",
      pool: "plan",
      window: "PT5H",
      usedPercent: 25,
      resetsAt: after(2),
    },
    {
      label: "Weekly limit",
      pool: "seven_day_opus",
      window: "P7D",
      usedPercent: 97,
      resetsAt: after(77),
    },
    { label: "Monthly spend limit", pool: "extra_usage", usedPercent: 99 },
  ];
  const codex: Limit[] = [
    {
      label: "5h limit",
      pool: "codex",
      window: "PT5H",
      usedPercent: 81.4,
      resetsAt: after(0.5),
    },
    {
      label: "Weekly limit",
      pool: "codex",
      window: "P7D",
      usedPercent: 95,
      resetsAt: after(24),
    },
    {
      label: "Weekly limit",
      pool: "codex_other",
      window: "P7D",
      usedPercent: 100,
    },
  ];
  const text = (limits?: Limit[], room?: number, cost?: number) =>
    usageParts(
      cost === undefined ? undefined : { used: 1, size: 2, cost },
      limits,
      room,
      now,
    )
      .map((p) => p.text)
      .join(" · ");

  test("the account's two limits by their window, not a model's own weekly one", () => {
    expect(text(claude)).toBe("5h 25% (2h 0m) · week 41% (3d)");
    expect(text(codex)).toBe("5h 81% (30m) · week 95% (1d)");
    expect(text(claude, undefined, 0.42)).toBe(
      "$0.42 · 5h 25% (2h 0m) · week 41% (3d)",
    );
  });

  test("from 80% a warning, from 95% an error", () => {
    const levels = (l: Limit[]) =>
      usageParts(undefined, l, 99, now).map((p) => p.level);
    expect(levels(claude)).toEqual(["normal", "normal"]);
    expect(levels(codex)).toEqual(["warning", "error"]);
  });

  test("with little room the reset times go first, then the lower limit, then all", () => {
    expect(text(claude, 33)).toBe("5h 25% (2h 0m) · week 41% (3d)");
    expect(text(claude, 32)).toBe("5h 25% · week 41%");
    expect(text(claude, 19)).toBe("week 41%");
    expect(text(claude, 5)).toBe("");
  });

  test("one limit shows one, none shows none, and one without a window has its name", () => {
    expect(text([claude[0]!])).toBe("week 41% (3d)");
    expect(text([])).toBe("");
    expect(text([{ label: "Daily quota", usedPercent: 12 }])).toBe(
      "Daily quota 12%",
    );
    expect(text([{ label: "Credits", pool: "credits" }])).toBe("");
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
