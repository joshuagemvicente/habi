import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import type { ToolCall } from "../../src/agents/types";
import { MessageView } from "../../src/components/MessageView";
import { useSyntaxStyle } from "../../src/hooks/useSyntaxStyle";

const calls: ToolCall[] = [
  { id: "a", kind: "read", title: "/p/a.ts", status: "done" },
  { id: "b", kind: "execute", title: "cd /p; ls\npwd", status: "done" },
  { id: "c", kind: "search", title: "theme", status: "done" },
];

type Props = Partial<Parameters<typeof MessageView>[0]>;
function Group(props: Props & { calls: ToolCall[] }) {
  return (
    <MessageView
      block={{ kind: "run", index: 0, calls: props.calls }}
      agentId="fake"
      root="/p"
      width={60}
      folded
      selected={false}
      waitingToolId={null}
      now={0}
      syntaxStyle={useSyntaxStyle()}
      {...props}
    />
  );
}

const draw = async (calls: ToolCall[], props: Props = {}) => {
  const width = props.width ?? 60;
  const ui = await testRender(<Group calls={calls} {...props} />, {
    width,
    height: 12,
  });
  await ui.renderOnce();
  const lines = ui.captureCharFrame().split("\n");
  act(() => ui.renderer.destroy());
  return lines.map((l) => l.trimEnd()).filter(Boolean);
};

test("a finished group is one line, with its failures; a narrow one is cut at its end", async () => {
  expect(await draw(calls)).toEqual([
    "  ▸ Explored 1 file, 1 search · ran 1 command: ls",
  ]);
  const failed = calls.map((c) => ({ ...c, status: "failed" as const }));
  expect(await draw(failed, { width: 40 })).toEqual([
    "  ▸ Explored 1 file, 1 sear… · 3 failed",
  ]);
});

test("a live group shows its newest step; one that waits for approval comes first", async () => {
  expect((await draw(calls, { active: true }))[1]).toContain(
    "✓ Searched for theme",
  );
  const waiting = calls.map((c) =>
    c.id === "b" ? { ...c, status: "pending" as const } : c,
  );
  const [summary, step] = await draw(waiting, { waitingToolId: "b" });
  expect(summary).toContain("▸ Exploring 1 file");
  expect(step).toMatch(/◆ Run \$ ls … +waiting/);
});

test("an open group lists every step, and a cut command whole", async () => {
  expect(await draw(calls, { folded: false })).toEqual([
    "  ▾ Explored 1 file, 1 search · ran 1 command: ls",
    "    ✓ Read a.ts",
    "    ✓ Ran $ ls …",
    "      cd /p; ls",
    "      pwd",
    "    ✓ Searched for theme",
  ]);
});
