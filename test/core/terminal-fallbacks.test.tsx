// Step 19 tests: one app/component test for each missing terminal feature fallback (SPEC-phase3 section 5).
import { describe, expect, test } from "bun:test";
import { setRendererCapabilities } from "@opentui/core/testing";
import { testRender } from "@opentui/react/test-utils";
import { App } from "../../src/app";
import { defaultSettings, parseSettings } from "../../src/core/settings";
import { AppProvider, useActions } from "../../src/state/store";
import { createFakeAgent } from "../fixtures/fake-agent";
import { shows, until } from "../fixtures/new-thread";
import { sampleState } from "../fixtures/sample";
import type { Agent } from "../../src/agents/types";

const noSkills = () => new Set<string>();

describe("Step 19: terminal feature fallbacks", () => {
  test("hyperlinks fallback: shows URL as text when OSC 8 hyperlinks are unsupported", async () => {
    const base = sampleState(defaultSettings);
    const state = {
      ...base,
      activeThreadId: "t1",
      threads: [
        {
          ...base.threads[0]!,
          messages: [
            { role: "user" as const, text: "link please", at: 1000 },
            {
              role: "agent" as const,
              text: "Read [the guide](https://example.com/guide) now.",
              streaming: false,
              at: 1001,
            },
          ],
        },
        ...base.threads.slice(1),
      ],
    };

    const { renderOnce, captureCharFrame, renderer } = await testRender(
      <App
        agents={[createFakeAgent()]}
        initialState={state}
        skillNames={noSkills}
      />,
      { width: 100, height: 24 },
    );

    const noLinks = setRendererCapabilities(renderer, { hyperlinks: false });
    renderer.emit("capabilities", noLinks);
    await renderOnce();
    expect(captureCharFrame()).toContain(
      "the guide (https://example.com/guide)",
    );

    const withLinks = setRendererCapabilities(renderer, { hyperlinks: true });
    renderer.emit("capabilities", withLinks);
    await renderOnce();
    expect(captureCharFrame()).not.toContain("(https://example.com/guide)");
    renderer.destroy();
  });

  test("inline image fallback: shows image name, dimensions, and open-on-o hint without <image> when graphics are unsupported", async () => {
    const base = sampleState(defaultSettings);
    const imgPath = "/tmp/fake-screenshot.png";
    const state = {
      ...base,
      activeThreadId: "t1",
      threads: [
        {
          ...base.threads[0]!,
          messages: [
            { role: "user" as const, text: "show image", at: 1000 },
            {
              role: "image" as const,
              image: {
                name: "diagram.png",
                source: imgPath,
                width: 800,
                height: 600,
              },
            },
          ],
        },
        ...base.threads.slice(1),
      ],
    };
    const opened: string[] = [];
    const { renderOnce, captureCharFrame, renderer, mockInput } =
      await testRender(
        <App
          agents={[createFakeAgent()]}
          initialState={state}
          skillNames={noSkills}
          openUrl={(u) => opened.push(u)}
        />,
        { width: 100, height: 24 },
      );

    const noGfx = setRendererCapabilities(renderer, {
      kitty_graphics: false,
      sixel: false,
      multiplexer: "none",
    });
    renderer.emit("capabilities", noGfx);
    await renderOnce();

    const frame = captureCharFrame();
    expect(frame).toContain("diagram.png");
    expect(frame).toContain("800×600");
    expect(frame).toContain("o: open");

    // Open ImageScreen via transcript focus -> ] -> o: shows fallback text, and pressing o opens externally.
    mockInput.pressTab();
    mockInput.pressTab();
    await renderOnce();
    await mockInput.typeText("]");
    await renderOnce();
    await mockInput.typeText("o");
    await renderOnce();

    const screen = captureCharFrame();
    expect(screen).toContain("Inline images are not supported");
    expect(screen).toContain(imgPath);
    await mockInput.typeText("o");
    await renderOnce();
    expect(opened).toEqual([imgPath]);
    renderer.destroy();
  });

  test("kitty keyboard fallback: shows ^X hint and Ctrl+X queues while Enter steers when kitty_keyboard is false", async () => {
    let finishTurn!: () => void;
    const baseAgent = createFakeAgent({ tickMs: 1 });
    const steerable: Agent = {
      ...baseAgent,
      canSteer: true,
      prompt(_req, emit) {
        return new Promise<void>((resolve) => {
          finishTurn = () => {
            emit({ type: "done", reason: "end" });
            resolve();
          };
        });
      },
      async steer() {
        return true;
      },
    };
    const base = sampleState(defaultSettings);
    const state = {
      ...base,
      activeThreadId: "t1",
      threads: [
        { ...base.threads[0]!, messages: [] },
        ...base.threads.slice(1),
      ],
    };

    const { renderOnce, captureCharFrame, renderer, mockInput } =
      await testRender(
        <App agents={[steerable]} initialState={state} skillNames={noSkills} />,
        { width: 100, height: 24 },
      );

    const noKitty = setRendererCapabilities(renderer, {
      kitty_keyboard: false,
    });
    renderer.emit("capabilities", noKitty);
    await renderOnce();

    // Start a running turn.
    await mockInput.typeText("first task");
    mockInput.pressEnter();

    // Title should advertise ^X queues (since default followUp is "steer").
    await shows(
      { mockInput, renderOnce, captureCharFrame },
      "Enter steers · ^X queues",
    );

    // Type a follow-up and press Ctrl+X: should queue it instead of steering.
    await mockInput.typeText("queued via ctrl-x");
    await renderOnce();
    mockInput.pressKey("x", { ctrl: true });
    await renderOnce();

    expect(captureCharFrame()).toContain("queued via ctrl-x");
    finishTurn();
    renderer.destroy();
  });

  test("notification fallback: rings bell or stays silent based on notifyFallback when notifications are unsupported", async () => {
    const bells: number[] = [];
    const oscNotices: string[] = [];

    function Trigger() {
      const actions = useActions();
      return (
        <text
          onMouseDown={() => {
            actions.send("t4", "bg turn");
          }}
        >
          trigger
        </text>
      );
    }

    const base = sampleState({ ...defaultSettings, notifyFallback: "bell" });
    const { renderOnce, renderer, mockMouse } = await testRender(
      <AppProvider
        agents={[createFakeAgent({ tickMs: 1 })]}
        initialState={base}
        settingsPath={null}
        db={null}
        onBell={() => bells.push(Date.now())}
      >
        <Trigger />
      </AppProvider>,
      { width: 60, height: 6 },
    );

    // Spy on renderer.triggerNotification.
    const origNotify = renderer.triggerNotification.bind(renderer);
    renderer.triggerNotification = ((msg: string) => {
      oscNotices.push(msg);
      return origNotify(msg);
    }) as typeof renderer.triggerNotification;

    const noNotif = setRendererCapabilities(renderer, { notifications: false });
    renderer.emit("capabilities", noNotif);
    await renderOnce();

    // Trigger background turn on t4 (active is t1): should ring bell, not OSC notification.
    await mockMouse.click(1, 0);
    await until(() => bells.length > 0);
    expect(bells.length).toBe(1);
    expect(oscNotices.length).toBe(0);

    // With notifyFallback: "none", neither bell nor OSC fires.
    const bellsNone: number[] = [];
    const {
      renderOnce: render2,
      renderer: r2,
      mockMouse: m2,
    } = await testRender(
      <AppProvider
        agents={[createFakeAgent({ tickMs: 1 })]}
        initialState={sampleState({
          ...defaultSettings,
          notifyFallback: "none",
        })}
        settingsPath={null}
        db={null}
        onBell={() => bellsNone.push(Date.now())}
      >
        <Trigger />
      </AppProvider>,
      { width: 60, height: 6 },
    );
    r2.emit(
      "capabilities",
      setRendererCapabilities(r2, { notifications: false }),
    );
    await render2();
    await m2.click(1, 0);
    await Bun.sleep(150);
    expect(bellsNone.length).toBe(0);

    renderer.destroy();
    r2.destroy();
  });

  test("notifyFallback setting parses bell and none, defaulting to bell", () => {
    expect(defaultSettings.notifyFallback).toBe("bell");
    expect(parseSettings({ notifyFallback: "none" }).notifyFallback).toBe(
      "none",
    );
    expect(parseSettings({ notifyFallback: "bell" }).notifyFallback).toBe(
      "bell",
    );
    expect(parseSettings({ notifyFallback: "invalid" }).notifyFallback).toBe(
      "bell",
    );
  });
});
