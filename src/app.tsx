import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { MainScreen } from "./screens/MainScreen";
import { seedThreads } from "./state/seed";
import type { FocusPane, Message } from "./state/types";

// App owns the state, the global keys and quitting. Screens and components only display.
// Later (spec step 3) the state moves into src/state/store.tsx.

export function App() {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const [threads, setThreads] = useState(seedThreads);
  const [active, setActive] = useState(0);
  const [focus, setFocus] = useState<FocusPane>("prompt");
  const [draft, setDraft] = useState("");
  const streaming = useRef<ReturnType<typeof setInterval> | null>(null);

  // NOTE: the single exit path: later this also stops every running agent process.
  const quit = () => {
    if (streaming.current) clearInterval(streaming.current);
    renderer.destroy();
  };

  // NOTE: OpenTUI has no automatic Tab order: the app decides what is focused.
  useKeyboard((key) => {
    if (key.name === "tab") setFocus((f) => (f === "prompt" ? "sidebar" : "prompt"));
    if (key.ctrl && key.name === "l") renderer.console.toggle();
    if (key.ctrl && key.name === "c") quit();
  });

  useEffect(() => () => { if (streaming.current) clearInterval(streaming.current); }, []);

  const append = (index: number, update: (msgs: Message[]) => Message[]) =>
    setThreads((ts) => ts.map((t, i) => (i === index ? { ...t, messages: update(t.messages) } : t)));

  // HACK: fake agent inline, streams word by word. Replaced by agents/mock.ts in spec step 2.
  const send = (text: string) => {
    if (!text.trim() || streaming.current) return;
    const index = active;
    append(index, (m) => [...m, { role: "user", text }, { role: "agent", text: "" }]);
    setDraft("");
    const words = `You said "${text}". A real agent reply will stream in here.`.split(" ");
    let i = 0;
    streaming.current = setInterval(() => {
      const word = words[i++];
      if (word === undefined) {
        clearInterval(streaming.current!);
        streaming.current = null;
        return;
      }
      append(index, (m) => m.map((msg, j) => (j === m.length - 1 ? { ...msg, text: `${msg.text} ${word}`.trim() } : msg)));
    }, 80);
  };

  if (width < 80 || height < 24) {
    return <text>likha needs 80x24 (now {width}x{height})</text>;
  }

  return (
    <MainScreen
      width={width}
      threads={threads}
      activeIndex={active}
      focus={focus}
      draft={draft}
      onSelectThread={setActive}
      onDraftChange={setDraft}
      onSend={send}
    />
  );
}
