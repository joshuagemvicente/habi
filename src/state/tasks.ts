// Child threads (SPEC-v2): what a parent reads when a child's task ends.
import { agentCatalog } from "../agents/catalog";
import type { Thread } from "./types";

const limit = 4000; // as Paseo: the rest stays in the child thread

/** The prompt that wakes the parent: 'Task "<title>" on <agent>/<model> <status>: <result>' (SPEC-v2 section 6). */
export function taskReport(child: Thread): string {
  const task = child.task!;
  const agent =
    agentCatalog.find((a) => a.id === child.agentId)?.label ?? child.agentId;
  const status = task.status === "done" ? "finished" : task.status;
  let result = task.result ?? "";
  if (result.length > limit)
    result = `${result.slice(0, limit)}\n[cut at ${limit} characters: read the rest in the thread "${child.title}"]`;
  return `Task "${task.title}" on ${agent}/${child.model ?? "default model"} ${status}: ${result}`;
}
