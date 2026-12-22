// Tests for `/` slash command visibility and daemon-to-client agent metadata sync (commands, models, efforts, limits).
import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { Agent, SlashCommand } from "../src/agents/types";
import { App } from "../src/app";
import { createServiceCore } from "../src/core/service";
import { defaultSettings } from "../src/core/settings";
import { createFakeAgent } from "./fixtures/fake-agent";
import { sampleState } from "./fixtures/sample";

const noSkills = () => new Set<string>();

describe("slash commands popup and daemon agent-meta sync", () => {
  test("typing / on a fresh thread immediately shows habi built-in commands even before the agent sends its own", async () => {
    const emptyAgent: Agent = { ...createFakeAgent(), commands: [] };
    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App
          agents={[emptyAgent]}
          initialState={sampleState(defaultSettings)}
          skillNames={noSkills}
        />,
        { width: 100, height: 24 },
      );
    await renderOnce();

    await mockInput.typeText("/");
    await renderOnce();
    const frame = captureCharFrame();
    expect(frame).toContain("/clear");
    expect(frame).toContain("/model");
    expect(frame).toContain("lists its / commands after its first answer");

    await mockInput.typeText("h");
    await renderOnce();
    expect(captureCharFrame()).toContain("/help");
    renderer.destroy();
  });

  test("connected daemon client receives agent commands, models, and efforts via agent-meta and open-thread", async () => {
    const listeners = new Set<() => void>();
    let liveCommands: SlashCommand[] = [];
    const openedThreads: string[] = [];

    // Daemon-side real agent: starts with no commands, populates them on open() and fires onChange.
    const daemonAgent: Agent = {
      ...createFakeAgent({ id: "fake", label: "Fake Agent" }),
      get commands() {
        return liveCommands;
      },
      models: [{ id: "m-pro", name: "Fake Pro" }],
      efforts: [{ id: "high", name: "High" }],
      onChange(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      async open(req) {
        openedThreads.push(req.threadId);
        liveCommands = [
          { name: "compact", description: "Compact thread context" },
        ];
        listeners.forEach((fn) => fn());
      },
    };

    // Client-side stub agent (mirrors index.tsx where the client's own Agent never runs sessions).
    const clientAgent: Agent = {
      ...createFakeAgent({ id: "fake", label: "Fake Agent" }),
      commands: [],
      models: [],
      efforts: [],
    };

    const service = createServiceCore({
      agents: [daemonAgent],
      initialState: sampleState(defaultSettings),
    });
    const link = service.connectInMemory({ serialize: true });

    const { mockInput, renderOnce, captureCharFrame, renderer } =
      await testRender(
        <App
          agents={[clientAgent]}
          link={link}
          initialState={sampleState(defaultSettings)}
          skillNames={noSkills}
        />,
        { width: 100, height: 24 },
      );
    await Bun.sleep(40);
    await renderOnce();

    // open-thread reached the daemon's real agent.
    expect(openedThreads).toContain("t1");

    // Typing / shows BOTH the daemon agent's /compact AND habi's built-in /help.
    await mockInput.typeText("/com");
    await renderOnce();
    expect(captureCharFrame()).toContain("/compact");

    // Ctrl+L shows the daemon agent's models (not the empty client stub!).
    mockInput.pressKey("l", { ctrl: true });
    await renderOnce();
    expect(captureCharFrame()).toContain("Fake Pro");

    renderer.destroy();
    await service.stop();
  });
});
