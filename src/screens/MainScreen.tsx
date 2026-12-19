import type { FollowUp } from "../state/settings";
import { ApprovalBar } from "../components/ApprovalBar";
import type { TextareaRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useMemo, useRef } from "react";
import { Composer } from "../components/Composer";
import { QueueList } from "../components/QueueList";
import { Sidebar } from "../components/Sidebar";
import { StatusBar } from "../components/StatusBar";
import { Transcript } from "../components/Transcript";
import { agentCatalog } from "../agents/catalog";
import type { AgentImage, Attachment, FormAnswer, SlashCommand } from "../agents/types";
import type { PullRequest } from "../state/pulls";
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
  agentOff?: boolean; // the open thread's agent is off
  alert?: string;
  onPickEffort: () => void; // a bare /effort (SPEC-phase2 step 18)
  onResume: () => void; // a bare /resume (SPEC-phase2 step 13)
  usage?: string; // the status bar's context, cost and limit (SPEC-phase2 step 16) // shown in the status bar in place of the key hints, e.g. the quit warning
  projects: Project[];
  threads: Thread[];
  activeIndex: number;
  sidebarRows: SidebarRow[];
  sidebarCursor: SidebarCursor;
  sidebarFilter: string | null;
  sidebarMenu: { x: number; y: number } | null;
  queuePick: number | null; // the queued prompt picked with ↑ from an empty prompt
  focus: FocusPane | null; // null: a dialog over the screen has the keys
  drafts: Record<string, string>; // thread id → unsent prompt
  queue: string[]; // the active thread's queued prompts
  onSidebarAction: (action: Action) => void;
  onFocus: (pane: FocusPane) => void;
  onCursorDiff: (toolCallId: string | undefined) => void; // the edit under the transcript's block cursor, for F3
  commands: SlashCommand[]; // the thread's agent's / commands
  onSlashOpen: (open: boolean) => void;
  onNewThread: () => void;
  onDraftChange: (threadId: string, text: string) => void;
  onSend: (text: string, images?: Attachment[]) => boolean;
  onQueue: (text: string) => void;
  canSteer: boolean; // the thread's agent can steer a running turn (SPEC-v1 step 13)
  followUp: FollowUp; // the setting: what Enter does while a turn runs
  onSteer: (text: string) => void;
  onSteerQueued: (index: number) => void;
  onSendNow: (index: number) => void;
  onDeleteQueued: (index: number) => void;
  /** threadId: the thread the shown approval belongs to, this thread or one of its children. */
  onRespond: (threadId: string, optionId: string, answer?: FormAnswer) => void;
  onCyclePermission: () => void;
  onTogglePlan: () => void;
  model: string; // the thread's model name, shown in the status bar
  onPickModel: () => void;
  onClear: () => void; // a bare /clear: a fresh thread on the same folder and agent (as T3 Code); the old one stays
  pulls?: (cwd: string) => Promise<PullRequest[]>; // the # popup's loader
  files?: (cwd: string) => Promise<string[]>; // the @ popup's loader
  skillNames?: (cwd: string) => Set<string>; // state/skills.ts
}) {
  const thread = props.threads[props.activeIndex]!;
  const input = useRef<TextareaRenderable>(null);
  const wide = props.width >= 90;
  // NOTE: under 90 columns the sidebar replaces the main column while it has focus (spec section 3).
  const showSidebar = wide || props.focus === "sidebar";
  const showMain = wide || props.focus !== "sidebar";
  const project = props.projects.find((p) => p.id === thread.projectId);
  const { pulls } = props;
  // PERF: the first thread of a project scans the skill folders (about 30 ms); later ones use the cache.
  const { skillNames } = props;
  const skills = useMemo(() => (project && skillNames ? skillNames(project.path) : undefined), [skillNames, project?.path]);
  const { files } = props;
  const loadFiles = useMemo(() => (files && project ? () => files(project.path) : undefined), [files, project?.path]);
  const loadPulls = useMemo(() => (pulls && project ? () => pulls(project.path) : undefined), [pulls, project?.path]); // stable: Composer loads when it changes
  // Enter does the setting's follow-up, Cmd/Ctrl+Enter the other; an agent that cannot steer always queues.
  const steers = (other: boolean) => props.canSteer && (props.followUp === "steer") !== other;
  // This thread's approval first, then its children's, in a list; the bar shows the first (SPEC-v2 section 7).
  const asking = [thread, ...props.threads.filter((t) => t.parentId === thread.id)].filter((t) => t.approval);
  const asker = asking[0];
  const approval = asker?.approval ?? null;
  const approvalCall = asker?.messages.find((m) => m.role === "tool" && m.call.id === approval?.toolCallId);
  const from = asker && asker !== thread ? `${agentCatalog.find((a) => a.id === asker.agentId)?.label ?? asker.agentId} · "${asker.task?.title ?? asker.title}"` : "";
  const pick = props.queuePick !== null && props.queuePick < props.queue.length ? props.queuePick : null;
  const canSteerQueued = props.canSteer && thread.status === "running";
  const editQueued = (i: number) => {
    input.current?.insertText(props.queue[i]!);
    props.onDeleteQueued(i);
    props.onSidebarAction({ type: "queue-pick", index: null });
    props.onFocus("prompt");
  };
  // The queue rows from the keyboard: ↑ from an empty prompt picks the last; the picked row takes these keys.
  useKeyboard((key) => {
    if (props.focus !== "prompt" || approval || !props.queue.length) return;
    const to = (index: number | null) => (key.preventDefault(), props.onSidebarAction({ type: "queue-pick", index }));
    if (pick === null) return key.name === "up" && !input.current?.plainText ? to(props.queue.length - 1) : undefined;
    if (key.name === "up" || key.name === "k") return to(Math.max(0, pick - 1));
    if (key.name === "down" || key.name === "j") return to(pick + 1 < props.queue.length ? pick + 1 : null);
    if (key.name === "return") return (key.preventDefault(), props.onSendNow(pick));
    if (key.name === "s" && canSteerQueued) return (key.preventDefault(), props.onSteerQueued(pick));
    if (key.name === "e") return (key.preventDefault(), editQueued(pick));
    if (key.name === "x" || key.name === "delete" || key.name === "backspace") return (key.preventDefault(), props.onDeleteQueued(pick));
    if (key.name !== "escape") props.onSidebarAction({ type: "queue-pick", index: null }); // any other key goes back to the prompt (Esc: app.tsx)
  });
  const hints = props.focus === "sidebar"
    ? "↑↓ move · / filter · Enter fold · a group · r rename · m move · x delete · F1 help · Tab pane · ^C quit"
    : pick !== null
    ? `↑↓ move · Enter send now · ${canSteerQueued ? "s steer · " : ""}e edit · x delete · Esc back to the prompt`
    : approval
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
              tasks={props.threads.filter((t) => t.parentId === thread.id)}
              onOpenTask={(threadId) => props.onSidebarAction({ type: "thread-select", threadId })}
              onOpenImage={(image) => props.onSidebarAction({ type: "route", route: { name: "image", image } })}
              onCursorDiff={props.onCursorDiff}
              parent={props.threads.find((t) => t.id === thread.parentId)}
              onOpenParent={() => thread.parentId && props.onSidebarAction({ type: "thread-select", threadId: thread.parentId })}
            />
            {asker && approval ? (
              <ApprovalBar
                key={approval.id}
                request={approval}
                from={from}
                more={asking.length - 1}
                summary={approvalCall?.role === "tool" && approvalCall.call.diff ? diffStat(approvalCall.call.diff) : ""}
                focused={props.focus === "prompt"}
                onFocus={() => props.onFocus("prompt")}
                onRespond={(optionId, answer) => props.onRespond(asker.id, optionId, answer)}
              />
            ) : (
              <>
              <QueueList
                steers={thread.steers?.map((s) => s.text)}
                items={props.queue}
                width={props.width - (wide ? 30 : 0)}
                picked={pick}
                onSteer={canSteerQueued ? props.onSteerQueued : undefined}
                onSendNow={props.onSendNow}
                onEdit={editQueued}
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
                // As T3 Code, likha runs two commands itself: a bare /model opens its picker (with no argument the SDK shows
                // nothing), and /clear starts a fresh thread (the adapter refuses /clear: it would change the session id).
                onSubmit={(text, other, images) =>
                  !images.length && text.trim() === "/model" ? (props.onPickModel(), true)
                  : !images.length && text.trim() === "/effort" ? (props.onPickEffort(), true)
                  : !images.length && text.trim() === "/resume" ? (props.onResume(), true)
                  : !images.length && text.trim() === "/clear" ? (props.onClear(), true)
                  // A queued or steered prompt is text only, so images wait in the composer until the turn ends.
                  : thread.status === "running" ? !images.length && ((steers(other) ? props.onSteer : props.onQueue)(text), true)
                  : props.onSend(text, images)}
                commands={props.commands}
                agentLabel={agentCatalog.find((a) => a.id === thread.agentId)?.label}
                onSlashOpen={props.onSlashOpen}
                loadPulls={loadPulls}
                loadFiles={loadFiles}
                skills={skills}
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
        model={props.model}
        onPickModel={props.onPickModel}
        agentOff={props.agentOff}
        alert={props.alert}
        usage={props.usage}
      />
    </box>
  );
}
