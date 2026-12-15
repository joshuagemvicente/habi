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
  onDraftChange: (text: string) => void;
  onSend: (text: string) => void;
}) {
  const thread = props.threads[props.activeIndex]!;
  const showSidebar = props.width >= 90;

  return (
    <box flexDirection="column" flexGrow={1}>
      <box flexDirection="row" flexGrow={1}>
        {showSidebar && (
          <Sidebar
            threads={props.threads}
            activeIndex={props.activeIndex}
            focused={props.focus === "sidebar"}
            onSelect={props.onSelectThread}
          />
        )}
        <box flexDirection="column" flexGrow={1}>
          <Transcript thread={thread} />
          <Composer
            value={props.draft}
            focused={props.focus === "prompt"}
            onChange={props.onDraftChange}
            onSubmit={props.onSend}
          />
        </box>
      </box>
      <StatusBar hints="Tab switch pane · ↑↓ pick thread · Enter send · ^L logs · ^C quit" />
    </box>
  );
}
