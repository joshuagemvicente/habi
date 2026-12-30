// Ctrl+L lists every installed agent's models, also those of an agent no thread has used.
import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { NOT_SIGNED_IN, type Agent, type Model } from "../src/agents/types";
import { App } from "../src/app";
import { createFakeAgent } from "./fixtures/fake-agent";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();

test("lists load beside each other, one that fails says why, and the cursor stays on its row", async () => {
  const s = sampleState();
  const make = (id: string, label: string) => {
    const models: Model[] = [];
    let answer = { ok: () => {}, fail: (_: Error) => {} };
    const waiting = new Promise<void>(
      (ok, fail) => (answer = { ok: () => ok(), fail }),
    );
    let changed = () => {};
    const agent: Agent = Object.defineProperties(
      createFakeAgent({ id, label, tickMs: 1 }),
      {
        models: { get: () => models },
        listModels: { value: () => waiting },
        onChange: { value: (l: () => void) => ((changed = l), () => {}) },
      },
    );
    return {
      agent,
      fail: answer.fail,
      list: (...names: string[]) => {
        models.push(...names.map((n) => ({ id: n.toLowerCase(), name: n })));
        changed();
        answer.ok();
      },
    };
  };
  const [codex, gemini, open] = [
    make("codex", "Codex"),
    make("gemini", "Gemini CLI"),
    make("opencode", "OpenCode"),
  ];
  const r = await testRender(
    <App
      agents={[
        createFakeAgent({ tickMs: 1 }),
        codex.agent,
        gemini.agent,
        open.agent,
      ]}
      initialState={{
        ...s,
        threads: s.threads.map((t) => ({
          ...t,
          status: "idle" as const,
          approval: null,
        })),
      }}
      skillNames={noSkills}
    />,
    { width: 120, height: 44 },
  );
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await r.renderOnce(), await Bun.sleep(5));
    return r.captureCharFrame();
  };
  await frame();
  r.mockInput.pressKey("l", { ctrl: true });
  let f = await frame();
  for (const label of ["Codex", "Gemini CLI", "OpenCode"])
    expect(f).toContain(`${label} · Loading models…`);

  // Codex hangs; the others are not held up by it.
  gemini.fail(new Error(NOT_SIGNED_IN));
  f = await frame();
  expect(f).toContain("Sign in to see its models");
  expect(f).toContain("Codex · Loading models…");
  for (let i = 0; i < 9; i++) r.mockInput.pressArrow("down"); // the last row: OpenCode's
  codex.list("Astra", "Sol", "Luna"); // three rows above the cursor
  f = await frame();
  expect(f).toContain("Astra");
  expect(f).toContain("OpenCode · Loading models…");
  open.fail(new Error("no network"));
  expect(await frame()).toContain("OpenCode · no network");
  if (process.env.SHOW) console.log(r.captureCharFrame());
  r.mockInput.pressEnter();
  expect(await frame()).toContain("Switched agent: Fake -> OpenCode");
  r.renderer.destroy();
});

test("searching agy finds Antigravity", async () => {
  const s = sampleState();
  const r = await testRender(
    <App
      agents={[
        createFakeAgent({ tickMs: 1 }),
        createFakeAgent({ id: "antigravity", label: "Antigravity", tickMs: 1 }),
      ]}
      initialState={{
        ...s,
        threads: s.threads.map((t) => ({
          ...t,
          status: "idle" as const,
          approval: null,
        })),
      }}
      skillNames={noSkills}
    />,
    { width: 120, height: 40 },
  );
  await r.renderOnce();
  r.mockInput.pressKey("l", { ctrl: true });
  await r.renderOnce();
  await r.mockInput.typeText("agy");
  await r.renderOnce();
  const f = r.captureCharFrame();
  expect(f).toContain("Antigravity");
  expect(f).not.toContain("Nothing matches.");
  r.renderer.destroy();
});

test("switching from a Full access agent to Antigravity switches permission to Auto", async () => {
  const s = sampleState();
  const agy = {
    ...createFakeAgent({ id: "antigravity", label: "Antigravity", tickMs: 1 }),
    permissions: ["supervised", "auto-edits", "auto"] as (
      "supervised" | "auto-edits" | "auto" | "full"
    )[],
    models: [{ id: "gemini-3", name: "Gemini 3" }],
  };
  const r = await testRender(
    <App
      agents={[createFakeAgent({ tickMs: 1 }), agy]}
      initialState={{
        ...s,
        threads: s.threads.map((t) => ({
          ...t,
          status: "idle" as const,
          approval: null,
          permission: "full" as const,
        })),
      }}
      skillNames={noSkills}
    />,
    { width: 120, height: 40 },
  );
  const frame = async () => {
    for (let i = 0; i < 4; i++) (await r.renderOnce(), await Bun.sleep(5));
    return r.captureCharFrame();
  };
  expect(await frame()).toContain("Full access");
  r.mockInput.pressKey("l", { ctrl: true });
  await frame();
  await r.mockInput.typeText("Gemini 3");
  await frame();
  r.mockInput.pressEnter();
  const after = await frame();
  expect(after).toContain("Switched agent: Fake -> Antigravity");
  expect(after).toContain("Auto");
  expect(after).not.toContain("Full access");
  r.renderer.destroy();
});
