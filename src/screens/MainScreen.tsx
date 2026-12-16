import { Composer } from "../components/Composer";
import { Sidebar } from "../components/Sidebar";
import { StatusBar } from "../components/StatusBar";
import { Transcript } from "../components/Transcript";
import type { FocusPane, Thread } from "../state/types";

// A screen only arranges components. It holds no state: it gets everything through props.
//
// ┌ column ─────────────────────────────────┐
// │ ┌ row ────────────────────────────────┐ │
// │ │ Sidebar │ ┌ column ───────────────┐ │ │
// │ │         │ │ Transcript (grows)    │ │ │
// │ │         │ │ Composer (3 rows)     │ │ │
// │ │         │ └───────────────────────┘ │ │
// │ └─────────────────────────────────────┘ │
// │ StatusBar (1 row, full width)           │
// └─────────────────────────────────────────┘

export function MainScreen(props: {
  width: number;
  threads: Thread[];
  activeIndex: number;
  focus: FocusPane;
  draft: string;
  onSelectThread: (index: number) => void;
  onFocus: (pane: FocusPane) => void;
  onDraftChange: (text: string) => void;
  onSend: (text: string) => void;
}) {
  const thread = props.threads[props.activeIndex]!;
  const wide = props.width >= 90;
  // NOTE: under 90 columns the sidebar replaces the main column while it has focus (spec section 3).
  const showSidebar = wide || props.focus === "sidebar";
  const showMain = wide || props.focus !== "sidebar";
  const hints = wide
    ? "Tab pane · ^B threads · ^N/^P thread · F12 logs · ^C quit"
    : "Tab pane · ^B threads · ^C quit";

  return (
    <box flexDirection="column" flexGrow={1}>
      <box flexDirection="row" flexGrow={1}>
        {showSidebar && (
          <Sidebar
            threads={props.threads}
            activeIndex={props.activeIndex}
            width={wide ? 30 : undefined}
            focused={props.focus === "sidebar"}
            onFocus={() => props.onFocus("sidebar")}
            onSelect={props.onSelectThread}
          />
        )}
        {showMain && (
          <box flexDirection="column" flexGrow={1}>
            <Transcript
              thread={thread}
              focused={props.focus === "transcript"}
              onFocus={() => props.onFocus("transcript")}
            />
            <Composer
              value={props.draft}
              focused={props.focus === "prompt"}
              onFocus={() => props.onFocus("prompt")}
              onChange={props.onDraftChange}
              onSubmit={props.onSend}
            />
          </box>
        )}
      </box>
      <StatusBar hints={hints} />
    </box>
  );
}
