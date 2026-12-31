// The sidebar: what each thread's rows say.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../src/app";
import { reducer } from "../src/state/reducer";
import { createFakeAgent } from "./fixtures/fake-agent";
import { Sidebar } from "../src/components/Sidebar";

import {
  defaultSettings,
  loadSettings,
  type Settings,
} from "../src/core/settings";
import { ThemeProvider } from "../src/hooks/useTheme";
import {
  dayOrTime,
  runTime,
  sidebarRows,
  threadState,
  twoNames,
} from "../src/state/sidebar";
import type { AppState, Thread, Workspace } from "../src/state/types";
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
        tab={state.sidebarTab}
        filter={null}
        focused={false}
        onFocus={() => {}}
        workspaces={state.workspaces}
        modelOf={(t) => ["Claude", t.model ?? "default"]}
        width={options.width ?? 40}
        columns={options.width ?? 40}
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
          `   ${["Needs you", "Working", "Failed", "New reply", "Ready", "Needs you"][i]}`,
        );
      },
    );
    await Bun.sleep(250);
    expect(await t.lines()).toEqual(lines);
    t.renderer.destroy();
  });

test("a waiting subagent shows its count beside the word, and long names are shortened in the middle", async () => {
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
        projects: base.projects.map((p) => ({
          ...p,
          name: "a-very-long-folder-name-here",
        })),
      },
    },
  );
  const lines = await t.lines();
  const at = lines.findIndex((l) => l.startsWith("   Needs"));
  expect(lines[at]).toBe("   Needs you · ⧉1");
  expect(lines[at + 1]).toMatch(/^   a-very-\S*…\S*-here$/);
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
      .filter((l) => !l || /[▾○]/.test(l));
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
    for (const y of [row, row + 1, row + 3]) {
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

test("the time: today, this year, another year; how long a turn runs; two names share the room", () => {
  const now = new Date(2026, 11, 27, 22, 0).getTime();
  expect(dayOrTime(new Date(2026, 11, 27, 21, 18).getTime(), now)).toBe(
    "21:18",
  );
  expect(dayOrTime(new Date(2026, 11, 24, 9).getTime(), now)).toBe("Dec 24");
  expect(dayOrTime(new Date(2025, 0, 3).getTime(), now)).toBe("Jan 3, 2025");
  expect([12_000, 125_000, 3_900_000].map(runTime)).toEqual([
    "12s",
    "2m",
    "1h 5m",
  ]);
  expect(twoNames("habi", "main", " · ", 20)).toBe("habi · main");
  expect(twoNames("habi", "", " · ", 20)).toBe("habi");
  for (const [a, b] of [
    ["a-very-long-folder-name", "fix/question-scroll-wide"],
    ["a-very-long-folder-name", "main"],
    ["habi", "fix/question-scroll-wide"],
  ] as const) {
    const both = twoNames(a, b, " · ", 20);
    expect(both).toHaveLength(20);
    expect(both.split(" · ")).toHaveLength(2);
  }
});

test("four lines: title; status and time; folder and branch; provider and model", async () => {
  const at = new Date();
  at.setHours(9, 5, 0, 0);
  const space = (id: string, patch: Partial<Workspace>): Workspace => ({
    id,
    root: `/x/${id}`,
    kind: "linked",
    owner: "external",
    state: "ready",
    ...patch,
  });
  const said = [{ role: "user" as const, text: "hi", at: at.getTime() }];
  const t = await setup(
    [
      thread("tree", { workspaceId: "w", messages: said, model: "Opus 5.5" }),
      thread("plain", { workspaceId: "f" }),
      thread("loose-head", { workspaceId: "d", model: "Opus 5.5" }),
      thread("runs", {
        status: "running",
        turnStartedAt: Date.now() - 125_000,
        messages: said,
      }),
    ],
    {
      width: 36,
      state: {
        projects: base.projects.map((p) => ({ ...p, name: "habi" })),
        workspaces: [
          space("w", { branch: "refs/heads/fix/question-scroll" }),
          space("f", { kind: "folder" }),
          space("d", { branch: null, head: "abc1234def" }),
        ],
      },
    },
  );
  const lines = await t.lines();
  const four = (title: string) => {
    const at = lines.findIndex((l) => l.endsWith(` ${title}`));
    return lines.slice(at + 1, at + 4).map((l) => l.trim());
  };
  expect(four("tree")).toEqual([
    "Ready · 09:05",
    "habi · fix/question-scroll",
    "Claude · Opus 5.5",
  ]);
  expect(four("plain")).toEqual(["Ready", "habi", "Claude · default"]);
  expect(four("loose-head")[1]).toBe("habi · detached at abc1234");
  expect(four("runs")[0]).toBe("Working · 2m");
  t.renderer.destroy();
});

test("w or a click shows only the threads that need you, with their headings; the last answer empties it", async () => {
  const group = (id: string) => ({ ...base.groups[0]!, id, name: id });
  const approval = { ...base.threads.find((t) => t.approval)!.approval! };
  const threads = [
    thread("quiet", {
      groupId: "work",
      messages: [{ role: "user", text: "the open one", at: 1 }],
    }),
    thread("asks", { groupId: "work", status: "waiting", approval }),
    thread("parent", { status: "running", turnStartedAt: Date.now() }),
    thread("child", { parentId: "parent", status: "waiting", approval }),
    thread("other", { groupId: "play" }),
  ];
  const ui = await testRender(
    <App
      agents={[createFakeAgent()]}
      initialState={{
        ...base,
        threads,
        groups: [{ ...group("work"), collapsed: true }, group("play")],
        activeThreadId: "quiet",
        sidebarCursor: { kind: "thread", threadId: "quiet" },
        focus: "sidebar",
      }}
    />,
    { width: 120, height: 40, useMouse: true, autoFocus: false },
  );
  const side = async () => {
    for (let i = 0; i < 3; i++) (await ui.renderOnce(), await Bun.sleep(5));
    return ui
      .captureCharFrame()
      .split("\n")
      .map((l) => l.slice(0, 35).trimEnd());
  };
  let f = await side();
  expect(f).toContain(" [All 4]  Needs you 2");
  expect(f.join()).not.toContain("asks"); // its group is folded

  ui.mockInput.pressKey("w");
  f = await side();
  expect(f).toContain("  All 4  [Needs you 2]");
  const rows = f.filter((l) => /[▾▸] |◆/.test(l) && !/Threads/.test(l));
  expect(rows).toEqual([" ▾ work  1", "   ◆ asks", " ◆ parent"]);
  expect(ui.captureCharFrame()).toContain("the open one"); // hidden in the list, still open

  const y = f.findIndex((l) => l.includes("[Needs you"));
  await ui.mockMouse.click(3, y);
  expect(await side()).toContain(" [All 4]  Needs you 2");
  await ui.mockMouse.click(14, y);
  expect(await side()).toContain("  All 4  [Needs you 2]");
  ui.renderer.destroy();
});

test("the Needs you tab without a thread says so; a new thread shows the whole list again", () => {
  const s = {
    ...base,
    sidebarTab: "needs-you" as const,
    threads: [thread("quiet")],
  };
  expect(sidebarRows(s)).toEqual([]);
  expect(reducer(s, { type: "sidebar-tab" }).sidebarTab).toBe("all");
  const waiting = {
    ...s,
    threads: [thread("asks", { status: "waiting" }), thread("quiet")],
  };
  expect(sidebarRows(waiting)).toHaveLength(1);
});

test("Nothing needs you.", async () => {
  const t = await setup([thread("quiet")], {
    state: { sidebarTab: "needs-you" },
  });
  expect((await t.lines()).join("\n")).toContain("Nothing needs you.");
  t.renderer.destroy();
});

test("Show more: the 10 threads used last, then 10 more; what must not be missed always shows; the filter searches all", async () => {
  const group = { ...base.groups[0]!, id: "work", name: "work" };
  // t0 is the newest.
  const many = Array.from({ length: 25 }, (_, i) =>
    thread(`t${i}`, {
      groupId: i % 2 ? "work" : null,
      messages: [{ role: "user", text: "x", at: 1000 - i }],
    }),
  );
  const state = (threads = many): AppState => ({
    ...base,
    threads,
    groups: [group],
    activeThreadId: "t0",
    sidebarCursor: { kind: "more" },
  });
  const ids = (s: AppState) =>
    sidebarRows(s).flatMap((r) => (r.kind === "thread" ? [r.thread.id] : []));
  const more = (s: AppState) => sidebarRows(s).find((r) => r.kind === "more");

  let s = state();
  expect(new Set(ids(s))).toEqual(new Set(many.slice(0, 10).map((t) => t.id)));
  expect(ids(s).slice(0, 5)).toEqual(["t1", "t3", "t5", "t7", "t9"]); // the order in a group stays
  expect(sidebarRows(s)[0]).toMatchObject({ kind: "group", count: 12 });
  expect(more(s)).toEqual({ kind: "more", hidden: 15 });
  s = reducer(s, { type: "sidebar-more" });
  expect(ids(s)).toHaveLength(20);
  s = reducer(s, { type: "sidebar-more" });
  expect(ids(s)).toHaveLength(25);
  expect(more(s)).toBeUndefined();

  const patched = many.map((t) => ({
    ...t,
    ...(t.id === "t24" && { status: "running" as const }),
    ...(t.id === "t23" && { pinned: true }),
    ...(t.id === "t22" && { unread: true }),
    ...(t.id === "t21" && { status: "error" as const }),
  }));
  s = { ...state(patched), activeThreadId: "t20" };
  expect(new Set(ids(s).filter((id) => Number(id.slice(1)) >= 10))).toEqual(
    new Set(["t20", "t21", "t22", "t23", "t24"]),
  );
  expect(ids({ ...state(), sidebarFilter: "t1" })).toHaveLength(11); // t1, t10 to t19
  // A folded group does not use up the 10.
  const folded = { ...state(), groups: [{ ...group, collapsed: true }] };
  expect(ids(folded)).toHaveLength(10);

  const ui = await testRender(
    <App
      agents={[createFakeAgent()]}
      initialState={{ ...state(), focus: "sidebar" }}
    />,
    { width: 120, height: 150, useMouse: true, autoFocus: false },
  );
  const frame = async () => {
    for (let i = 0; i < 3; i++) (await ui.renderOnce(), await Bun.sleep(5));
    return ui.captureCharFrame().split("\n");
  };
  let f = await frame();
  const y = f.findIndex((l) => l.includes("  Show more  15"));
  expect(y).toBeGreaterThan(0);
  ui.mockInput.pressEnter(); // the cursor is on it
  f = await frame();
  const y2 = f.findIndex((l) => l.includes("  Show more  5"));
  expect(y2).toBeGreaterThan(y);
  await ui.mockMouse.click(5, y2);
  expect((await frame()).join("\n")).not.toContain("Show more");
  ui.renderer.destroy();
});

test("dragging the right edge sets the width live, within limits; the settings keep it; no text is selected", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "habi-")), "settings.json");
  const start = async (settings: Settings, width = 140) => {
    const ui = await testRender(
      <App
        agents={[createFakeAgent()]}
        initialState={{ ...base, settings }}
        settingsPath={path}
      />,
      { width, height: 40, useMouse: true, autoFocus: false },
    );
    const columns = async () => {
      for (let i = 0; i < 3; i++) (await ui.renderOnce(), await Bun.sleep(5));
      return ui.captureCharFrame().split("\n")[1]!.search(/[│┃]/) + 1;
    };
    return { ...ui, columns };
  };
  let ui = await start(defaultSettings);
  expect(await ui.columns()).toBe(36);
  let selected = 0;
  ui.renderer.on("selection", () => selected++);

  await ui.mockMouse.pressDown(35, 10);
  await ui.mockMouse.moveTo(50, 12);
  expect(await ui.columns()).toBe(51); // before the release
  await ui.mockMouse.moveTo(3, 12);
  expect(await ui.columns()).toBe(24);
  await ui.mockMouse.moveTo(139, 12);
  expect(await ui.columns()).toBe(100);
  await ui.mockMouse.moveTo(44, 30);
  expect(await Bun.file(path).exists()).toBe(false);
  await ui.mockMouse.release(44, 30);
  expect(await ui.columns()).toBe(45);
  const kept = async () =>
    (await Bun.file(path).exists()) &&
    (await loadSettings(path)).sidebarWidth === 45;
  for (let i = 0; i < 100 && !(await kept()); i++) await Bun.sleep(10);
  expect(await kept()).toBe(true);
  expect(await ui.columns()).toBe(45);
  expect(selected).toBe(0);

  await ui.mockMouse.click(44, 20); // a click without a drag changes nothing
  await ui.mockMouse.drag(10, 10, 30, 10); // nor does a drag from inside it
  expect(await ui.columns()).toBe(45);
  ui.renderer.destroy();

  const saved = await loadSettings(path);
  expect(saved.sidebarWidth).toBe(45);
  ui = await start(saved);
  expect(await ui.columns()).toBe(45);
  ui.renderer.destroy();
  ui = await start({ ...saved, sidebarWidth: 90 }, 100); // a smaller window
  expect(await ui.columns()).toBe(60);
  ui.renderer.destroy();
});

test("the git diff pane is dragged by its left edge in the same way; the sidebar makes room for it", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "habi-")), "settings.json");
  const start = async (settings: Settings, width = 160) => {
    const ui = await testRender(
      <App
        agents={[createFakeAgent()]}
        initialState={{ ...base, settings }}
        settingsPath={path}
        gitDiff={async () => ({ files: [] })}
      />,
      { width, height: 40, useMouse: true, autoFocus: false },
    );
    const frame = async () => {
      for (let i = 0; i < 3; i++) (await ui.renderOnce(), await Bun.sleep(5));
      return ui.captureCharFrame();
    };
    const columns = async () => {
      const line = (await frame()).split("\n").find((l) => /Git diff/.test(l))!;
      return width - line.search(/[│┃] (▸ )?Git diff/);
    };
    await frame();
    ui.mockInput.pressKey("g", { ctrl: true });
    return { ...ui, frame, columns };
  };
  let ui = await start(defaultSettings);
  expect(await ui.columns()).toBe(80); // half
  expect(await ui.frame()).toContain("+ New thread");

  await ui.mockMouse.click(5, 0); // the sidebar has the keys
  expect(await ui.frame()).toContain("▸ Threads");
  let selected = 0;
  ui.renderer.on("selection", () => selected++);
  await ui.mockMouse.pressDown(80, 10);
  await ui.mockMouse.moveTo(100, 12);
  expect(await ui.columns()).toBe(60); // before the release
  await ui.mockMouse.moveTo(158, 12);
  expect(await ui.columns()).toBe(40);
  await ui.mockMouse.moveTo(2, 12);
  expect(await ui.columns()).toBe(120);
  expect(await ui.frame()).not.toContain("+ New thread");
  await ui.mockMouse.moveTo(60, 30);
  expect(await Bun.file(path).exists()).toBe(false);
  await ui.mockMouse.release(60, 30);
  expect(await ui.columns()).toBe(100);
  expect(await ui.frame()).toContain("▸ Git diff"); // the sidebar is hidden, so its keys come here
  const kept = async () =>
    (await Bun.file(path).exists()) &&
    (await loadSettings(path)).diffWidth === 100;
  for (let i = 0; i < 100 && !(await kept()); i++) await Bun.sleep(10);
  expect(await kept()).toBe(true);
  expect(selected).toBe(0);

  await ui.mockMouse.drag(90, 20, 120, 20); // a drag from inside it changes nothing
  expect(await ui.columns()).toBe(100);
  ui.mockInput.pressKey("b", { ctrl: true }); // closes the pane to show the sidebar
  expect(await ui.frame()).toContain("+ New thread");
  ui.renderer.destroy();

  ui = await start(await loadSettings(path), 120); // a smaller window
  expect(await ui.columns()).toBe(80);
  ui.renderer.destroy();
});
