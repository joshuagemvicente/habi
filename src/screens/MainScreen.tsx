import type { FollowUp } from "../state/settings";
import { ApprovalBar } from "../components/ApprovalBar";
import type { TextareaRenderable } from "@opentui/core";
import { useRef } from "react";
import { Composer } from "../components/Composer";
import { QueueList } from "../components/QueueList";
import { Sidebar } from "../components/Sidebar";
import { StatusBar } from "../components/StatusBar";
import { Transcript } from "../components/Transcript";
import { diffStat } from "../state/transcript";
import type { SidebarRow } from "../state/sidebar";
import type { Action, FocusPane, Project, SidebarCursor, Thread } from "../state/types";

// A screen only arranges components. It holds no state: it gets everything through props.
//
// ┌ column ─────────────────────────────────┐
// │ ┌ row ────────────────────────────────┐ │
// │ │ Sidebar │ ┌ column ───────────────┐ │ │
// │ │         │ │ Transcript (grows)    │ │ │
// │ │         │ │ Composer or approval  │ │ │
// │ │         │ └───────────────────────┘ │ │
// │ └─────────────────────────────────────┘ │
// │ StatusBar (1 row, full width)           │
// └─────────────────────────────────────────┘

export function MainScreen(props: {
  width: number;
  projects: Project[];
  threads: Thread[];
  activeIndex: number;
  sidebarRows: SidebarRow[];
  sidebarCursor: SidebarCursor;
  sidebarFilter: string | null;
  sidebarMenu: { x: number; y: number } | null;
  focus: FocusPane;
  drafts: Record<string, string>; // thread id → unsent prompt
  queue: string[]; // the active thread's queued prompts
  onSidebarAction: (action: Action) => void;
  onFocus: (pane: FocusPane) => void;
  onNewThread: () => void;
  onDraftChange: (threadId: string, text: string) => void;
  onSend: (text: string) => boolean;
  onQueue: (text: string) => void;
  canSteer: boolean; // the thread's agent can steer a running turn (SPEC-v1 step 13)
  followUp: FollowUp; // the setting: what Enter does while a turn runs
  onSteer: (text: string) => void;
  onSteerQueued: (index: number) => void;
  onSendNow: (index: number) => void;
  onDeleteQueued: (index: number) => void;
  onRespond: (optionId: string) => void;
  onCyclePermission: () => void;
  onTogglePlan: () => void;
}) {
  const thread = props.threads[props.activeIndex]!;
  const input = useRef<TextareaRenderable>(null);
  const wide = props.width >= 90;
  // NOTE: under 90 columns the sidebar replaces the main column while it has focus (spec section 3).
  const showSidebar = wide || props.focus === "sidebar";
  const showMain = wide || props.focus !== "sidebar";
  const project = props.projects.find((p) => p.id === thread.projectId);
  // Enter does the setting's follow-up, Cmd/Ctrl+Enter the other; an agent that cannot steer always queues.
  const steers = (other: boolean) => props.canSteer && (props.followUp === "steer") !== other;
  const approvalCall = thread.messages.find((m) => m.role === "tool" && m.call.id === thread.approval?.toolCallId);
  const hints = props.focus === "sidebar"
    ? "↑↓ move · / filter · Enter fold · a group · r rename · m move · x delete · F1 help · Tab pane · ^C quit"
    : thread.approval
    ? wide
      ? "Tab pane · ^B threads · ^N new · F1 help · ^P mode · ↑↓ Enter choose · ^C quit"
      : "Tab pane · ↑↓ Enter choose · F1 help · ^C quit"
    : wide
      ? "Tab pane · ^B threads · ^N new · F1 help · ^P mode · ^O plan · [ ] Enter fold · F2 settings · ^C quit"
      : "Tab pane · ^B threads · ^N new · F1 help · ^C quit";

  return (
    <box flexDirection="column" flexGrow={1}>
      <box flexDirection="row" flexGrow={1}>
        {showSidebar && (
          <Sidebar
            rows={props.sidebarRows}
            cursor={props.sidebarCursor}
            filter={props.sidebarFilter}
            menu={props.sidebarMenu}
            activeThreadId={thread.id}
            threads={props.threads}
            projects={props.projects}
            width={wide ? 30 : undefined}
            focused={props.focus === "sidebar"}
            onFocus={() => props.onFocus("sidebar")}
            onAction={props.onSidebarAction}
            onNew={props.onNewThread}
          />
        )}
        {showMain && (
          <box flexDirection="column" flexGrow={1}>
            <Transcript
              key={thread.id}
              thread={thread}
              projectName={project?.name ?? "?"}
              projectPath={project?.path ?? "?"}
              width={props.width - (wide ? 30 : 0) - 2}
              focused={props.focus === "transcript"}
              onFocus={() => props.onFocus("transcript")}
            />
            {thread.approval ? (
              <ApprovalBar
                key={thread.approval.id}
                request={thread.approval}
                summary={approvalCall?.role === "tool" && approvalCall.call.diff ? diffStat(approvalCall.call.diff) : ""}
                focused={props.focus === "prompt"}
                onFocus={() => props.onFocus("prompt")}
                onRespond={props.onRespond}
              />
            ) : (
              <>
              <QueueList
                steers={thread.steers?.map((s) => s.text)}
                items={props.queue}
                width={props.width - (wide ? 30 : 0)}
                onSteer={props.canSteer && thread.status === "running" ? props.onSteerQueued : undefined}
                onSendNow={props.onSendNow}
                onEdit={(i) => {
                  input.current?.insertText(props.queue[i]!);
                  props.onDeleteQueued(i);
                  props.onFocus("prompt");
                }}
                onDelete={props.onDeleteQueued}
              />
              <Composer
                key={`composer-${thread.id}`} // not thread.id: the Transcript sibling uses that key
                initialDraft={props.drafts[thread.id] ?? ""}
                busy={thread.status !== "running" ? null : !props.canSteer ? "Enter queues" : steers(false) ? "Enter steers · ⌘/^Enter queues" : "Enter queues · ⌘/^Enter steers"}
                focused={props.focus === "prompt"}
                onFocus={() => props.onFocus("prompt")}
                onDraftChange={(text) => props.onDraftChange(thread.id, text)}
                inputRef={input}
                onSubmit={(text, other) => (thread.status === "running" ? ((steers(other) ? props.onSteer : props.onQueue)(text), true) : props.onSend(text))}
              />
              </>
            )}
          </box>
        )}
      </box>
      <StatusBar
        hints={hints}
        running={props.threads.filter((t) => t.status === "running").length}
        waiting={props.threads.filter((t) => t.status === "waiting").length}
        width={props.width}
        permission={thread.permission}
        plan={thread.plan}
        onCyclePermission={props.onCyclePermission}
        onTogglePlan={props.onTogglePlan}
      />
    </box>
  );
}
