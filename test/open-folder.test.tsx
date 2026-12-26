// habi started in a folder opens that folder in this terminal, and changes nothing in the others.
import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { App, emptyState } from "../src/app";
import { createServiceCore, type ServiceCore } from "../src/core/service";
import { createServiceClient } from "../src/core/service-client";
import { defaultSettings } from "../src/core/settings";
import { createFakeAgent } from "./fixtures/fake-agent";
import { cuttable } from "./fixtures/links";
import { acceptSteps } from "./fixtures/new-thread";
import { sampleState } from "./fixtures/sample";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const run of cleanups.splice(0)) await run();
});
const folder = () => realpathSync(mkdtempSync("/tmp/habi-open-"));
function start() {
  const core = createServiceCore({
    agents: [createFakeAgent()],
    initialState: sampleState(),
  });
  cleanups.push(() => core.stop());
  return core;
}
const client = (core: ServiceCore, openPath?: string, notes: string[] = []) =>
  createServiceClient({
    link: core.connectInMemory({ serialize: true }),
    initialState: emptyState(defaultSettings, openPath),
    openPath,
    onNotify: (m) => void notes.push(m),
  });
const paths = (core: ServiceCore) =>
  core.engine.getState().projects.map((p) => p.path);

test("a new folder is registered once, also from two terminals and through a symlink; no other thread is opened", async () => {
  const core = start();
  const dir = folder();
  const link = join(folder(), "link");
  symlinkSync(dir, link);
  const clients = [client(core, dir), client(core, dir), client(core, link)];
  await Bun.sleep(1);
  expect(paths(core).filter((p) => p === dir || p === link)).toEqual([dir]);
  for (const c of clients) expect(c.getState().activeThreadId).toBeNull();
});

test("a known folder opens its latest thread here; the other terminal stays where it is", async () => {
  const core = start();
  const dir = folder();
  const other = client(core);
  other.dispatch({ type: "thread-select", threadId: "t2" });
  core.engine.dispatch({
    type: "project-add",
    project: { id: "known", name: "known", path: dir },
  });
  for (const id of ["k1", "k2"])
    core.engine.dispatch({
      type: "thread-create",
      id,
      projectId: "known",
      agentId: "fake",
    });
  const here = client(core, dir);
  await Bun.sleep(1);
  expect(here.getState().activeThreadId).toBe("k2");
  expect(other.getState().activeThreadId).toBe("t2");
});

test("on the start page, another terminal's new thread is not opened here", async () => {
  const core = start();
  const here = client(core, folder());
  await Bun.sleep(1);
  client(core).dispatch({
    type: "thread-create",
    id: "theirs",
    projectId: "p1",
    agentId: "fake",
  });
  expect(here.getState().threads.some((t) => t.id === "theirs")).toBe(true);
  expect(here.getState().activeThreadId).toBeNull();
});

test("a folder that is gone is refused with a reason, and nothing is added", async () => {
  const core = start();
  const before = paths(core);
  const notes: string[] = [];
  client(core, "/tmp/habi-no-such-folder", notes);
  await Bun.sleep(1);
  expect(paths(core)).toEqual(before);
  expect(notes).toEqual(["not a folder: /tmp/habi-no-such-folder"]);
});

test("a link lost before the answer: the folder is asked for again after the reconnect", async () => {
  const core = start();
  const dir = folder();
  const first = cuttable(core);
  first.lose("requests");
  createServiceClient({
    link: first.link,
    initialState: emptyState(defaultSettings, dir),
    openPath: dir,
    reconnect: async () => cuttable(core).link,
  });
  expect(paths(core)).not.toContain(dir);
  first.cut();
  await Bun.sleep(5);
  expect(paths(core)).toContain(dir);
});

test("the start page shows the folder; Ctrl+N offers it first; Ctrl+B goes to the other threads", async () => {
  const core = start();
  const dir = folder();
  const ui = await testRender(
    <App
      agents={[createFakeAgent()]}
      initialState={emptyState(defaultSettings, dir)}
      openPath={dir}
      skillNames={() => new Set<string>()}
      link={core.connectInMemory({ serialize: true })}
    />,
    { width: 120, height: 36 },
  );
  cleanups.push(() => ui.renderer.destroy());
  const frame = async () => (
    await Bun.sleep(30),
    await ui.renderOnce(),
    ui.captureCharFrame()
  );
  let f = await frame();
  expect(f).toContain("Run coding agents in your terminal");
  expect(f).toContain(dir);
  expect(f).toMatch(/Ctrl\+B +other threads/);
  ui.mockInput.pressKey("n", { ctrl: true });
  await frame();
  ui.mockInput.pressTab();
  await frame();
  ui.mockInput.pressEnter();
  f = await acceptSteps(ui);
  expect(f).toContain("New thread · fake · habi-open-");
});

test("Ctrl+B on the start page opens the thread list", async () => {
  const core = start();
  const dir = folder();
  const ui = await testRender(
    <App
      agents={[createFakeAgent()]}
      initialState={emptyState(defaultSettings, dir)}
      openPath={dir}
      skillNames={() => new Set<string>()}
      link={core.connectInMemory({ serialize: true })}
    />,
    { width: 120, height: 36 },
  );
  cleanups.push(() => ui.renderer.destroy());
  await ui.renderOnce();
  await Bun.sleep(30);
  await ui.renderOnce();
  ui.mockInput.pressKey("b", { ctrl: true });
  await Bun.sleep(30);
  await ui.renderOnce();
  expect(ui.captureCharFrame()).toContain("▸ Threads");
});
