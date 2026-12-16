import {
  useKeyboard,
  useRenderer,
  useTerminalDimensions,
} from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { basename } from "node:path";
import { permissionModes } from "./agents/types";
import { MainScreen } from "./screens/MainScreen";
import { NewThreadScreen } from "./screens/NewThreadScreen";
import { seedProjects, seedThreads } from "./state/seed";
import type { FocusPane, Message, Route, Thread } from "./state/types";

// App owns the state, the global keys and quitting. Screens and components only display.
// Later (spec step 3) the state moves into src/state/store.tsx.

export function App() {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const [projects, setProjects] = useState(seedProjects);
  const [threads, setThreads] = useState(seedThreads);
  const [route, setRoute] = useState<Route>({ name: "main" });
  const [active, setActive] = useState(0);
  const [focus, setFocus] = useState<FocusPane>("prompt");
  const drafts = useRef<Record<string, string>>({}); // thread id → unsent prompt
  const streaming = useRef<ReturnType<typeof setInterval> | null>(null);

  // NOTE: the single exit path: later this also stops every running agent process.
  const quit = () => {
    if (streaming.current) clearInterval(streaming.current);
    renderer.destroy();
  };

  // NOTE: OpenTUI has no automatic Tab order: the app decides what is focused.
  // HACK: keys inline until keys.ts (spec step 4) holds both keymaps.
  const order: FocusPane[] = ["prompt", "sidebar", "transcript"];
  const newThread = () => setRoute({ name: "new-thread" });
  const createThread = (projectId: string) => {
    setThreads((ts) => [
      ...ts,
      {
        id: crypto.randomUUID(),
        title: "New thread",
        agentId: "mock",
        projectId,
        status: "idle",
        messages: [],
        approval: null,
        unread: false,
        turnStartedAt: null,
        permission: "supervised",
      },
    ]);
    setActive(threads.length);
    setFocus("prompt");
    setRoute({ name: "main" });
  };
  // A folder already known reuses its project; a new one becomes a project named after its last path part.
  const openFolder = (path: string) => {
    const known = projects.find((p) => p.path === path);
    if (known) return createThread(known.id);
    const project = { id: crypto.randomUUID(), name: basename(path), path };
    setProjects((ps) => [...ps, project]);
    createThread(project.id);
  };

  useKeyboard((key) => {
    const handled = () => key.preventDefault();
    if (key.ctrl && key.name === "c") return quit();
    if (key.name === "f12") return (handled(), renderer.console.toggle());
    // Every route other than main goes back to main on Esc (spec section 5.4, rule 1).
    if (route.name !== "main")
      return key.name === "escape"
        ? (handled(), setRoute({ name: "main" }))
        : undefined;
    if (key.name === "tab") {
      handled();
      return setFocus(
        (f) =>
          order[
            (order.indexOf(f) + (key.shift ? -1 : 1) + order.length) %
              order.length
          ]!,
      );
    }
    if (key.ctrl && key.name === "b") return (handled(), setFocus("sidebar"));
    if (key.ctrl && key.name === "n") return (handled(), newThread());
    if (key.ctrl && key.name === "p") return (handled(), cyclePermission());
  });

  useEffect(
    () => () => {
      if (streaming.current) clearInterval(streaming.current);
    },
    [],
  );

  const update = (index: number, change: (t: Thread) => Thread) =>
    setThreads((ts) => ts.map((t, i) => (i === index ? change(t) : t)));

  const cyclePermission = () =>
    update(active, (t) => {
      const at = permissionModes.findIndex((m) => m.id === t.permission);
      return { ...t, permission: permissionModes[(at + 1) % permissionModes.length]!.id };
    });
  const selectThread = (index: number) => {
    setActive(index);
    update(index, (t) => ({ ...t, unread: false }));
  };

  // HACK: fake agent inline, streams word by word. Replaced by agents/mock.ts in spec step 2.
  const send = (text: string) => {
    const thread = threads[active]!;
    if (!text.trim() || streaming.current || thread.status === "running" || thread.status === "waiting") return false;
    const index = active;
    const start = Date.now();
    update(index, (t) => ({
      ...t,
      // A new thread is named after its first prompt (spec section 4).
      title: t.messages.length === 0 ? text.slice(0, 40) : t.title,
      status: "running",
      turnStartedAt: start,
      messages: [...t.messages, { role: "user", text, at: start }, { role: "agent", text: "", streaming: true, at: start }],
    }));
    const words = `You said "${text}". A real agent reply will stream in here.`.split(" ");
    let i = 0;
    streaming.current = setInterval(() => {
      const word = words[i++];
      const done = word === undefined;
      if (done) {
        clearInterval(streaming.current!);
        streaming.current = null;
      }
      update(index, (t) => {
        const messages = t.messages.map((m, j): Message =>
          j === t.messages.length - 1 && m.role === "agent"
            ? { ...m, text: done ? m.text : `${m.text} ${word}`.trim(), streaming: !done }
            : m,
        );
        if (!done) return { ...t, messages };
        const end: Message = { role: "turn-end", reason: "end", ms: Date.now() - start };
        return { ...t, status: "idle", turnStartedAt: null, messages: [...messages, end] };
      });
    }, 80);
    return true;
  };

  // HACK: answers the approval here until the mock agent does (spec step 8): the tool call ends
  // done or rejected and the turn finishes.
  const respond = (optionId: string) =>
    update(active, (t) => {
      if (!t.approval) return t;
      const allowed = t.approval.options.find((o) => o.id === optionId)?.kind === "allow";
      const toolId = t.approval.toolCallId;
      const messages = t.messages.map((m): Message =>
        m.role === "tool" && m.call.id === toolId ? { ...m, call: { ...m.call, status: allowed ? "done" : "rejected" } } : m,
      );
      const end: Message = { role: "turn-end", reason: "end", ms: Date.now() - (t.turnStartedAt ?? Date.now()) };
      return { ...t, approval: null, status: "idle", turnStartedAt: null, messages: [...messages, end] };
    });

  if (width < 80 || height < 24) {
    return (
      <text>
        likha needs 80x24 (now {width}x{height})
      </text>
    );
  }

  if (route.name === "new-thread") {
    return (
      <NewThreadScreen
        projects={projects}
        onPick={createThread}
        onOpenFolder={openFolder}
      />
    );
  }

  return (
    <MainScreen
      width={width}
      projects={projects}
      threads={threads}
      activeIndex={active}
      focus={focus}
      drafts={drafts.current}
      onSelectThread={selectThread}
      onFocus={setFocus}
      onNewThread={newThread}
      onDraftChange={(id, text) => (drafts.current[id] = text)}
      onSend={send}
      onRespond={respond}
      onCyclePermission={cyclePermission}
    />
  );
}
