// The sidebar: what each thread's rows say.
import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { Sidebar } from "../src/components/Sidebar";

import { ThemeProvider } from "../src/hooks/useTheme";
import { sidebarRows, threadState } from "../src/state/sidebar";
import type { AppState, Thread } from "../src/state/types";
import type { GlyphMode } from "../src/theme";
import { sampleState } from "./fixtures/sample";

const base = sampleState();
const thread = (id: string, patch: Partial<Thread> = {}): Thread => ({
  ...base.threads[0]!,
  id,
  title: id,
  messages: [],
  groupId: null,
  status: "idle",
  unread: false,
  ...patch,
});

async function setup(
  threads: Thread[],
  options: {
    glyphs?: GlyphMode;
    reduceMotion?: boolean;
    density?: "compact" | "comfortable";
    width?: number;
    state?: Partial<AppState>;
  } = {},
) {
  const state: AppState = { ...base, threads, ...options.state };
  const ui = await testRender(
    <ThemeProvider themeId="catppuccin" glyphMode={options.glyphs ?? "unicode"}>
      <Sidebar
        rows={sidebarRows(state)}
        cursor={{ kind: "thread", threadId: threads[0]!.id }}
        activeThreadId={threads[0]!.id}
        threads={threads}
        projects={state.projects}
        filter={null}
        focused={false}
        onFocus={() => {}}
        width={options.width ?? 40}
        onAction={() => {}}
        onNew={() => {}}
        density={options.density}
        reduceMotion={options.reduceMotion}
      />
    </ThemeProvider>,
    { width: options.width ?? 40, height: 50 },
  );
  const lines = async () => {
    await ui.renderOnce();
    return ui
      .captureCharFrame()
      .split("\n")
      .map((l) => l.replace(/[│|┃]\s*$/, "").trimEnd());
  };
  return { ...ui, lines };
}

const every = () => [
  thread("asks", { status: "waiting", unread: true }),
  thread("runs", { status: "running", unread: true }),
  thread("broke", { status: "error", unread: true }),
  thread("answered", { unread: true }),
  thread("quiet"),
  thread("parent", { status: "running" }),
  thread("child", { status: "waiting", parentId: "parent" }),
];

test("a thread's state: the first of Needs you, Working, Failed, New reply, Ready; a waiting subagent counts for its parent", () => {
  const threads = every();
  expect(threads.map((t) => threadState(t, threads))).toEqual([
    "needs-you",
    "working",
    "failed",
    "new",
    "ready",
    "needs-you",
    "needs-you",
  ]);
});

for (const [glyphs, marks] of [
  ["unicode", "◆◐✕●○◆"],
  ["ascii", "!*x*o!"],
] as const)
  test(`each state shows its mark and its word; Reduce motion stands still (${glyphs})`, async () => {
    const t = await setup(every(), { glyphs, reduceMotion: true });
    const lines = await t.lines();
    const at = (title: string) =>
      lines.findIndex((l) => l.endsWith(` ${title}`));
    ["asks", "runs", "broke", "answered", "quiet", "parent"].forEach(
      (title, i) => {
        expect(lines[at(title)]).toBe(` ${[...marks][i]} ${title}`);
        expect(lines[at(title) + 1]).toStartWith(
          `   ${["Needs you", "Working", "Failed", "New reply", "Ready", "Needs you"][i]} `,
        );
      },
    );
    await Bun.sleep(250);
    expect(await t.lines()).toEqual(lines);
    t.renderer.destroy();
  });

test("a long folder name gives way: the word and the subagent count stay whole", async () => {
  const { projects } = base;
  const t = await setup(
    [
      thread("parent"),
      thread("child", {
        parentId: "parent",
        status: "waiting",
        task: { status: "running", title: "x", mode: "edit" } as never,
      }),
    ],
    {
      width: 28,
      state: {
        projects: projects.map((p) => ({
          ...p,
          name: "a-very-long-folder-name",
        })),
      },
    },
  );
  const line = (await t.lines()).find((l) => l.includes("Needs"))!;
  expect(line).toStartWith("   Needs you · ");
  expect(line).toEndWith(" · ⧉1");
  t.renderer.destroy();
});

test("without Reduce motion the mark of a working thread turns, also in compact, where a thread is one line", async () => {
  const t = await setup([thread("runs", { status: "running" })], {
    density: "compact",
  });
  const mark = async () =>
    (await t.lines()).find((l) => l.endsWith(" runs"))!.trim()[0]!;
  const seen = new Set<string>();
  for (let i = 0; i < 6; i++) (seen.add(await mark()), await Bun.sleep(110));
  expect(seen.size).toBeGreaterThan(2);
  expect((await t.lines()).join("\n")).not.toContain("Working");
  t.renderer.destroy();
});

test("a heading per group with its count, its threads indented, an empty line between groups; ungrouped at the bottom", async () => {
  const group = (id: string, position: number) => ({
    ...base.groups[0]!,
    id,
    name: id,
    collapsed: false,
    position,
  });
  const threads = [
    thread("loose"),
    thread("one", { groupId: "work" }),
    thread("two", { groupId: "work" }),
    thread("three", { groupId: "play" }),
  ];
  for (const width of [28, 60]) {
    const t = await setup(threads, {
      width,
      state: { groups: [group("work", 0), group("play", 1)] },
    });
    const lines = await t.lines();
    const titles = lines
      .slice(lines.findIndex((l) => l.includes("work")))
      .filter((l) => !l.includes("Ready"));
    expect(titles.slice(0, 8)).toEqual([
      " ▾ work  2",
      "   ○ one",
      "   ○ two",
      "",
      " ▾ play  1",
      "   ○ three",
      "",
      " ○ loose",
    ]);
    // The selected thread's rows are highlighted over the whole width.
    const row = lines.findIndex((l) => l.endsWith("○ loose"));
    for (const y of [row, row + 1]) {
      const cells = t
        .captureSpans()
        .lines[y]!.spans.flatMap((s) =>
          [...s.text].map(() => s.bg.toInts().join()),
        );
      expect(new Set(cells.slice(1, width - 2)).size).toBe(1);
      expect(cells[1]).not.toBe(cells[0]);
    }
    t.renderer.destroy();
  }
});
