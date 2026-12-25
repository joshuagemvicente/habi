// New Thread and /workspace in the whole app at 80x24, with a real service, real git and stand-in agents.
import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import {
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { App, emptyState } from "../../src/app";
import { defaultSettings, type Settings } from "../../src/core/settings";
import {
  createServiceCore,
  type ServiceCoreOptions,
} from "../../src/core/service";
import { gitWrite } from "../../src/workspace/git";
import { createFakeAgent } from "../fixtures/fake-agent";
import { shows, startReviewed } from "../fixtures/new-thread";
import { makeRepo, put, sh, tempDir } from "../fixtures/repo";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const run of cleanups.splice(0).reverse()) await run();
});

const frames = process.env.HABI_FRAMES; // a folder: the frames named here are written to it
const keep = (name: string, frame: string) =>
  frames && writeFileSync(join(frames, `${name}.txt`), frame);

async function open(
  options: {
    settings?: Partial<Settings>;
    workspaces?: ServiceCoreOptions["workspaces"];
    folder?: (repo: string) => string;
    pull?: () => Promise<never>;
  } = {},
) {
  const home = tempDir();
  const repo = makeRepo(join(home, "atlas"));
  const folder = options.folder?.(repo) ?? repo;
  const settings = {
    ...defaultSettings,
    worktreeRoot: join(home, "worktrees"),
    ...options.settings,
  };
  const agents = [
    createFakeAgent({ id: "claude", label: "Claude Code", tickMs: 1 }),
    createFakeAgent({ id: "codex", label: "Codex", tickMs: 1 }),
  ];
  const initialState = emptyState(settings, folder);
  const core = createServiceCore({
    agents,
    initialState,
    workspaces: options.workspaces,
  });
  const ui = await testRender(
    <App
      agents={agents}
      initialState={initialState}
      link={core.connectInMemory({ serialize: true })}
      skillNames={() => new Set<string>()}
      pull={options.pull}
    />,
    { width: 80, height: 24, useMouse: true },
  );
  cleanups.push(
    () => rmSync(home, { recursive: true }),
    () => core.stop(),
    () => ui.renderer.destroy(),
  );
  await ui.renderOnce();
  const press = async (key: string) => {
    if (key === "enter") ui.mockInput.pressEnter();
    else if (key === "tab") ui.mockInput.pressTab();
    else if (key === "back") ui.mockInput.pressTab({ shift: true });
    else if (key === "esc") {
      ui.mockInput.pressEscape();
      await Bun.sleep(50); // a lone Esc is held briefly in case a sequence follows
    } else ui.mockInput.pressArrow(key as "up" | "down");
    await Bun.sleep(5);
    await ui.renderOnce();
  };
  const keys = async (...list: string[]) => {
    for (const key of list) await press(key);
  };
  /** Ctrl+N, then the first project. */
  const toWorkspace = async () => {
    ui.mockInput.pressKey("n", { ctrl: true });
    await shows(ui, "Step 1/4");
    await keys("tab", "enter");
    return shows(ui, "Step 2/4");
  };
  const state = () => core.engine.getState();
  const type = async (text: string) => {
    await ui.mockInput.typeText(text);
    await ui.renderOnce();
  };
  /** Runs an action of /workspace. */
  const pick = async (label: string) => {
    for (let i = 0; i < 12; i++) await keys("up");
    const rows = ui.captureCharFrame().split("\n");
    const first = rows.findIndex((l) =>
      /Choose another worktree|Switch branch/.test(l),
    );
    const to = rows.findIndex((l) => l.includes(label));
    for (let i = first; i < to; i++) await keys("down");
    await keys("enter");
  };
  return { home, repo, ui, core, state, keys, type, toWorkspace, pick };
}
const long = (text: string) => text.repeat(9);

test("a new branch in a new worktree, with keys only; Enter held down does not go past the review", async () => {
  const { ui, repo, state, keys, type, toWorkspace } = await open({
    folder: (r) => join(r, "packages/api"),
  });
  ui.mockInput.pressKey("n", { ctrl: true });
  keep("1-where", await shows(ui, "Step 1/4"));
  await keys("esc");
  keep("2-workspace", await toWorkspace());
  expect(ui.captureCharFrame()).toMatch(/Branch +main · clean/);
  await keys("down", "down", "enter");
  await shows(ui, "New name");
  await keys("tab"); // the base is proposed; on to the name
  for (let i = 0; i < 11; i++) ui.mockInput.pressBackspace();
  await type("feature/search");
  keep("3-new-worktree", ui.captureCharFrame());
  await keys("enter", "enter");
  const agentStep = await shows(ui, "Step 3/4");
  keep("4-agent", agentStep);
  expect(agentStep).toContain("After starting, use Ctrl+L to switch agents.");
  // Held: many Enters without a pause.
  for (let i = 0; i < 12; i++) await keys("enter");
  const review = await shows(ui, "Step 4/4");
  keep("5-review", review);
  expect(state().operations).toEqual([]);
  expect(review).toContain("New worktree · separate files");
  expect(review).toMatch(/Base ref +HEAD · [0-9a-f]{7}/);
  expect(review).toContain("Create new · feature/search");
  expect(review).toMatch(/Upstream +none/);
  expect(review).toContain("Claude Code");
  expect(review).toContain("This checkout stays on main.");
  expect(review).toContain("Uncommitted and ignored files stay");
  expect(review).toContain("[ Create worktree and start thread ]");
  // The whole path is one step away.
  await Bun.sleep(270);
  await keys("tab", "enter");
  const details = await shows(ui, "Working dir");
  keep("6-details", details);
  expect(details.replace(/[\s┃│]/g, "")).toContain(repo + "\n".trim());
  await keys("esc");
  await shows(ui, "[ Details ]");
  const shown = await startReviewed(ui);
  keep("7-thread", shown);
  expect(shown).toMatch(/New thread .* feature\/search/);
  const [thread] = state().threads;
  const [workspace] = state().workspaces;
  expect(thread).toMatchObject({ agentId: "claude", subdir: "packages/api" });
  expect(sh(workspace!.root, "branch", "--show-current")).toBe(
    "feature/search",
  );
  expect(sh(repo, "branch", "--show-current")).toBe("main");
});

test("Tab, Shift+Tab and Esc keep the choices; F2 and back too; a taken name comes back to its field", async () => {
  const { ui, repo, state, keys, type, toWorkspace } = await open();
  sh(repo, "branch", "taken");
  await toWorkspace();
  await keys("down", "down", "enter", "tab");
  for (let i = 0; i < 11; i++) ui.mockInput.pressBackspace();
  await type("taken");
  await keys("tab", "back"); // away and back to the name
  ui.mockInput.pressKey("F2");
  await shows(ui, "Settings");
  await keys("esc");
  expect(await shows(ui, "New name")).toContain("taken");
  await keys("tab", "tab", "enter", "enter");
  await shows(ui, "Step 4/4");
  await keys("esc", "esc");
  expect(await shows(ui, "New name")).toContain("taken");
  await keys("back", "back", "enter", "enter"); // the last field: Continue
  await shows(ui, "Step 4/4");
  await Bun.sleep(270);
  await keys("enter");
  const refused = await shows(ui, "taken already exists");
  keep("8-taken-name", refused);
  expect(refused).toContain("New name");
  ui.mockInput.pressBackspace(); // the name has the keys
  await ui.renderOnce();
  expect(ui.captureCharFrame()).toMatch(/New name +take /);
  expect(state().threads).toEqual([]);
  await keys("esc", "esc", "esc");
  await shows(ui, "Step", true);
});

test("an existing branch: one in use offers its worktree; a dirty checkout must be agreed to", async () => {
  const { ui, home, repo, state, keys, type, toWorkspace } = await open();
  const linked = join(home, `linked-${long("folder")}`);
  sh(repo, "worktree", "add", "-q", "-b", `side/${long("long")}`, linked);
  put(linked, "a.txt", "changed\n");
  await toWorkspace();
  await keys("down", "down", "enter", "back", "enter"); // Create new → Use existing
  await shows(ui, "Use existing");
  await keys("tab", "enter");
  await shows(ui, "Local branches");
  await type("side");
  await keys("enter");
  const used = await shows(ui, "is checked out at");
  keep("9-branch-in-use", used);
  await keys("tab", "enter"); // Use this worktree
  await shows(ui, "Step 3/4");
  await keys("enter");
  const review = await shows(ui, "Agree first");
  keep("10-dirty-review", review);
  expect(review).toContain("1 unstaged");
  expect(review).toContain("Start in existing worktree");
  // Start cannot be pressed before the agreement.
  await Bun.sleep(270);
  await keys("tab", "enter");
  expect(await shows(ui, "Agree to the checkout's state first")).toBeString();
  await keys("back");
  await startReviewed(ui);
  expect(state().workspaces).toMatchObject([
    { root: linked, owner: "external" },
  ]);
  expect(sh(repo, "worktree", "list").split("\n")).toHaveLength(2);
});

test("an agent that is off is dim and leads to the settings; the click only highlights first", async () => {
  const { ui, keys, toWorkspace, state } = await open({
    settings: { providers: [{ id: "codex", enabled: false }] as never },
  });
  await toWorkspace();
  await keys("enter");
  const frame = await shows(ui, "Off in Settings");
  expect(frame).not.toContain("to switch agents"); // there is only one
  const row = frame.split("\n").findIndex((l) => l.includes("Codex"));
  await ui.mockMouse.click(5, row);
  await ui.renderOnce();
  expect(ui.captureCharFrame()).toContain("Step 3/4");
  await ui.mockMouse.click(5, row);
  await shows(ui, "Settings");
  await keys("esc");
  await shows(ui, "Step 3/4");
  expect(state().threads).toEqual([]);
});

test("creation can be cancelled, tried again, and left: nothing is selected behind the user's back", async () => {
  let release = () => {};
  let hold = true;
  const { ui, keys, toWorkspace, state } = await open({
    workspaces: {
      write: async (cwd, args, o) => {
        if (hold)
          await new Promise<void>((done) => {
            release = done;
            if (o?.signal?.aborted) done();
            o?.signal?.addEventListener("abort", () => done());
          });
        return gitWrite(cwd, args, o);
      },
    },
  });
  await toWorkspace();
  await keys("down", "down", "enter", "back", "back", "enter", "enter");
  await shows(ui, "Step 4/4");
  await Bun.sleep(270);
  await keys("enter");
  keep("11-progress", await shows(ui, "Git makes the worktree"));
  await keys("enter"); // Cancel
  keep("12-cancelled", await shows(ui, "Try again"));
  expect(state().threads).toEqual([]);
  await keys("enter");
  await shows(ui, "Git makes the worktree");
  await keys("esc");
  await shows(ui, "Step", true);
  hold = false;
  release();
  for (let i = 0; i < 200 && !state().threads.length; i++) await Bun.sleep(10);
  expect(state().threads).toHaveLength(1);
  await ui.renderOnce();
  expect(ui.captureCharFrame()).toContain("Run coding agents in your terminal");
});

test("a folder without git: only this folder, and why", async () => {
  const { ui, keys, toWorkspace, state } = await open({
    folder: (repo) => {
      const plain = join(repo, "..", "notes");
      mkdirSync(plain);
      return plain;
    },
  });
  const frame = await toWorkspace();
  keep("13-no-git", frame);
  expect(frame).toContain("Current folder");
  // The message wraps, so compare it without line breaks and borders.
  expect(frame.replace(/[\s┃]+/g, " ")).toContain(
    "This project has no Git repository, so it cannot have worktrees. To add them, run git init in it and make a first commit.",
  );
  expect(frame).not.toContain("New worktree");
  await keys("enter", "enter");
  expect(await shows(ui, "Step 4/4")).toContain("[ Start in current folder ]");
  await startReviewed(ui);
  expect(state().workspaces).toMatchObject([{ kind: "folder" }]);
});

test("/workspace: context, an outside switch, a switch, and a pull request lookup that fails", async () => {
  const { ui, repo, keys, type, toWorkspace, state, pick } = await open({
    pull: async () => {
      throw new Error("gh is not signed in.");
    },
  });
  sh(repo, "branch", "other");
  await toWorkspace();
  await keys("enter", "enter");
  await startReviewed(ui);
  sh(repo, "checkout", "-qb", "outside");
  await type("hello");
  await keys("enter");
  await shows(ui, "changed externally: main → outside");
  for (let i = 0; i < 5; i++) ui.mockInput.pressBackspace();
  await type("/workspace");
  await keys("enter", "enter"); // the first one takes the command from the popup
  const frame = await shows(ui, "Continue on outside");
  keep("14-workspace", await shows(ui, "clean"));
  expect(frame).toContain("not made by habi");
  await keys("enter");
  await shows(ui, "Continue on", true);
  expect(state().workspaces[0]!.changed).toBeUndefined();

  await pick("Look up the pull request");
  await shows(ui, "gh is not signed in.");
  await pick("Switch branch");
  await shows(ui, "Local branches");
  await type("other");
  await keys("enter");
  keep("15-switch-review", await shows(ui, "outside → other"));
  await Bun.sleep(270);
  await keys("enter");
  await shows(ui, "Switch branch");
  for (
    let i = 0;
    i < 300 && state().workspaces[0]!.branch !== "refs/heads/other";
    i++
  )
    await Bun.sleep(10);
  expect(sh(repo, "branch", "--show-current")).toBe("other");
});

test("a worktree that is gone: the thread stays readable, says so, and goes on in another one", async () => {
  const { ui, home, repo, keys, type, toWorkspace, state } = await open();
  await toWorkspace();
  await keys("down", "down", "enter", "back", "back", "enter", "enter");
  await startReviewed(ui);
  renameSync(state().workspaces[0]!.root, join(home, "away"));
  await type("hello");
  await keys("enter");
  keep("16-unavailable", await shows(ui, "is not available"));
  for (let i = 0; i < 5; i++) ui.mockInput.pressBackspace();
  await type("/workspace");
  await keys("enter", "enter"); // the first one takes the command from the popup
  keep("17-unavailable-workspace", await shows(ui, "Check again"));
  await shows(ui, "Look up"); // git is read through the main checkout
  await keys("down", "enter");
  await shows(ui, "(main checkout)");
  await keys("enter");
  keep("18-reattach", await shows(ui, "Move this thread"));
  await Bun.sleep(270);
  await keys("enter");
  await shows(ui, "Main checkout");
  const [thread] = state().threads;
  expect(
    state().workspaces.find((w) => w.id === thread!.workspaceId)!.root,
  ).toBe(repo);
  expect(existsSync(join(home, "away", "a.txt"))).toBe(true);
});

test("a worktree habi made: its thread moves out, then it is removed after a review; the branch stays", async () => {
  const { ui, repo, keys, type, toWorkspace, state, pick } = await open();
  await toWorkspace();
  await keys("down", "down", "enter", "back", "back", "enter", "enter");
  await startReviewed(ui);
  const made = state().workspaces[0]!;
  await type("/workspace");
  await keys("enter", "enter"); // the first one takes the command from the popup
  await shows(ui, "1 thread uses it");
  await pick("Choose another worktree");
  await shows(ui, "(main checkout)");
  await keys("enter");
  await shows(ui, "Move this thread");
  await Bun.sleep(270);
  await keys("enter");
  await shows(ui, "habi did not make it");
  await pick("All workspaces");
  await shows(ui, "made by habi");
  await keys("up", "up", "enter"); // the first one is the oldest: the worktree
  await shows(ui, "Worktree · made by habi");
  await shows(ui, "clean");
  await pick("Remove Habi worktree");
  keep("19-remove", await shows(ui, made.branch!.slice("refs/heads/".length)));
  expect(existsSync(made.root)).toBe(true); // not before the review is accepted
  await Bun.sleep(270);
  await keys("up", "enter"); // Back is first
  for (let i = 0; i < 300 && existsSync(made.root); i++) await Bun.sleep(10);
  expect(existsSync(made.root)).toBe(false);
  expect(sh(repo, "branch", "--format=%(refname)")).toContain(made.branch!);
});
