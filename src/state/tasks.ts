// Child threads (SPEC-v2): the runs of a task, how they change, and what a parent reads when one ends.
import { agentCatalog } from "../agents/catalog";
import type { QueueReason, Task, TaskRun, TaskStatus, Thread } from "./types";

const limit = 4000; // as Paseo: task_status gives the rest

/**
 * How many delegated runs work at once, and how many may wait. Judgments, not measured values: they stop one bad loop
 * from using up an account. The user's own turns are neither counted nor held back.
 */
export const TASK_LIMITS = {
  runningPerThread: 4, // children of one parent thread
  runningPerAgent: 6, // one agent id, so one account as habi knows it
  runningTotal: 12, // the whole service
  queuedPerThread: 16,
  queuedTotal: 64,
} as const;

/** Why a run waits, in the words of the card, the strip and the tools. */
export const queueText: Record<QueueReason, string> = {
  "folder-busy": "waiting for the folder (another turn edits it)",
  "thread-limit": `queued (${TASK_LIMITS.runningPerThread} subagents of this thread already run)`,
  "agent-limit": `queued (${TASK_LIMITS.runningPerAgent} subagents already use this agent)`,
  "service-limit": `queued (${TASK_LIMITS.runningTotal} subagents already run)`,
};

/** A task saved by habi 0.3 has no runs: it had one. */
export const runsOf = (task: Task): TaskRun[] =>
  task.runs ?? [{ status: task.status, at: 0 }];

/** The task still works or waits: it counts for "running" lists, Esc and Stop. */
export const taskActive = (t: Pick<Thread, "task">) =>
  t.task?.status === "running" || t.task?.status === "queued";

/** The prompts that never reached the agent. */
export const unsentPrompts = (task: Task | undefined) =>
  (task?.runs ?? []).flatMap((r) =>
    r.prompt !== undefined && r.status !== "cancelled" ? [r.prompt] : [],
  );

/** The task's own status follows its runs: one that runs, else one that waits, else the last one that ended. */
const withRuns = (task: Task, runs: TaskRun[], run = task.run ?? 1): Task => {
  const status = runs.some((r) => r.status === "running")
    ? "running"
    : runs.some((r) => r.status === "queued")
      ? "queued"
      : runs[run - 1]!.status;
  return {
    ...task,
    runs,
    run,
    status,
    waitingFor: status === "queued" ? task.waitingFor : undefined,
  };
};

export const addRun = (task: Task, prompt: string, at: number): Task =>
  withRuns(task, [...runsOf(task), { status: "queued", at, prompt }]);

/** Run n goes to the agent: its prompt is in the transcript from now on, and the last result is an earlier run's. */
export const startRun = (task: Task, n: number): Task => ({
  ...withRuns(
    task,
    runsOf(task).with(n - 1, {
      status: "running",
      at: runsOf(task)[n - 1]!.at,
    }),
    n,
  ),
  result: undefined,
});

/** The running run ends. */
export function endRun(task: Task, status: TaskStatus, result: string): Task {
  if (!task.runs) return { ...task, status, result };
  const runs = task.runs.map((r) =>
    r.status === "running" ? { ...r, status } : r,
  );
  return { ...withRuns(task, runs), result };
}

/** Runs that wait will not start: the user or the parent stopped the task, or its last run failed. */
export const dropQueued = (task: Task): Task =>
  withRuns(
    task,
    runsOf(task).map((r) =>
      r.status === "queued" ? { ...r, status: "cancelled" } : r,
    ),
  );

/** habi stopped under the task. It is not the agent's failure, nothing starts again by itself, and unsent prompts stay. */
export function interruptTask(task: Task): Task {
  const before = runsOf(task);
  const at = before.findIndex(
    (r) => r.status === "running" || r.status === "queued",
  );
  if (at < 0) return task;
  const runs = before.map((r): TaskRun =>
    r.status === "running" || r.status === "queued"
      ? { ...r, status: "interrupted" }
      : r,
  );
  return {
    ...withRuns(task, runs, at + 1),
    result:
      before[at]!.status === "running"
        ? "habi stopped before this run ended. Files it changed stay changed."
        : "habi stopped before this run started. Its prompt is kept; the agent never got it.",
  };
}

const REVIEW_RULE =
  "This is a review task from habi: read and report, change nothing. Do not create, edit, move or delete files, do not " +
  "commit or push, and do not run commands that change files or outside systems. If the task seems to need a change, " +
  "describe the change in your answer instead.";
/** Between what habi adds and what the parent agent wrote. */
export const PROMPT_MARK = "\n\n---\n\n";

/**
 * The prompt a child gets. Every review child is told the rule, whatever its agent enforces, and a follow-up names its
 * writer: the parent agent must not pass for the user. The transcript shows the same text.
 */
export function taskPrompt(
  prompt: string,
  opts: { review: boolean; followUpFrom?: string; unsent?: string },
): string {
  const head = [
    ...(opts.review ? [REVIEW_RULE] : []),
    ...(opts.followUpFrom
      ? [
          `Follow-up from ${opts.followUpFrom}, the agent that gave you this task through habi. The user did not write it.`,
        ]
      : []),
  ].join("\n\n");
  const body = opts.unsent
    ? `The original task, which never reached you:\n\n${opts.unsent}\n\nThe follow-up:\n\n${prompt}`
    : prompt;
  return head ? `${head}${PROMPT_MARK}${body}` : body;
}

/** What the parent agent wrote, without habi's lines. */
export const promptBody = (text: string) =>
  text.includes(PROMPT_MARK)
    ? text.slice(text.indexOf(PROMPT_MARK) + PROMPT_MARK.length)
    : text;

/** Never splits a surrogate pair. */
export const clip = (text: string, from: number, max: number) => {
  let to = Math.min(text.length, from + max);
  if (to < text.length && (text.charCodeAt(to - 1) & 0xfc00) === 0xd800) to--;
  return text.slice(from, to);
};

/** The prompt that wakes the parent: 'Task "<title>" on <agent>/<model> <status>: <result>' (SPEC-v2 section 6). */
/** A thread that works or waits for the user: stopping the service would cancel its turn. */
export const threadWorks = (t: Thread) =>
  t.status === "running" || t.status === "waiting" || taskActive(t);

export function taskReport(child: Thread, dropped = 0): string {
  const task = child.task!;
  const agent =
    agentCatalog.find((a) => a.id === child.agentId)?.label ?? child.agentId;
  const status = task.status === "done" ? "finished" : task.status;
  let result = task.result ?? "";
  if (result.length > limit) {
    const start = clip(result, 0, limit);
    result = `${start}\n[cut at ${start.length} characters: task_status with offset ${start.length} gives the rest]`;
  }
  const notes = [
    `[taskId ${child.id}, run ${task.run ?? 1}]`,
    ...(dropped
      ? [
          `[${dropped} queued follow-up${dropped > 1 ? "s were" : " was"} not sent, because this run did not finish]`,
        ]
      : []),
  ];
  return `Task "${task.title}" on ${agent}/${child.model ?? "default model"} ${status}: ${result}\n\n${notes.join("\n")}`;
}
