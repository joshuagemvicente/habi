import { expect, test } from "bun:test";
import { systemCopy } from "../../src/core/clipboard";

test("only on macOS, and not over SSH", () => {
  expect(systemCopy({}, "linux")).toBeNull();
  expect(systemCopy({ SSH_CONNECTION: "a b" }, "darwin")).toBeNull();
  expect(systemCopy({ SSH_TTY: "/dev/ttys1" }, "darwin")).toBeNull();
  expect(systemCopy({}, "darwin")).not.toBeNull();
});

// The ruler pasteboard, so the test leaves the user's clipboard alone.
test.if(process.platform === "darwin")(
  "pbcopy keeps accents, emoji and lines, whatever the locale",
  async () => {
    const text = "héllo ✓ 🎉\nsecond line";
    expect(await systemCopy({}, "darwin")!(text, "ruler")).toBe(true);
    const out = Bun.spawnSync(["pbpaste", "-pboard", "ruler"], {
      env: { LC_ALL: "en_US.UTF-8" },
    });
    expect(out.stdout.toString()).toBe(text);
  },
);
