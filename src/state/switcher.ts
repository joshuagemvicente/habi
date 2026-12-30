// Pure data, fuzzy matching, and row assembly for the threads & projects quick-switcher. No React.
import { shortPath } from "../workspace/launch";
import { branchLabel } from "../workspace/context";
import { threadState, type ThreadState } from "./sidebar";
import { lastActivity } from "./summary";
import { taskActive } from "./tasks";
import type { Group, Project, Thread, Workspace } from "./types";

export type SwitchTab = "all" | "threads" | "projects";

export const ALL_THREADS_LIMIT = 6;

const STATE_WORDS: Record<ThreadState, string> = {
  "needs-you": "Needs you",
  working: "Working",
  failed: "Failed",
  new: "New reply",
  ready: "Ready",
};

export type SwitchThreadItem = {
  kind: "thread";
  id: string;
  thread: Thread;
  state: ThreadState;
  stateWord: string;
  projectName: string;
  projectPath: string;
  branch: string;
  groupName?: string;
  agentLabel: string;
  active: boolean;
  updatedAt?: number;
  childCount: number;
  childWaiting: boolean;
};

export type SwitchProjectItem = {
  kind: "project";
  id: string;
  project: Project;
  shortPath: string;
  threadCount: number;
  running: number;
  waiting: number;
  lastAt: number;
};

export type SwitchRow =
  | { kind: "heading"; id: string; label: string }
  | SwitchThreadItem
  | SwitchProjectItem
  | { kind: "all-threads"; id: string; total: number; hidden: number }
  | { kind: "new-in-project"; id: string; project: Project }
  | { kind: "open-folder"; id: string };

export type SwitchSelectable = Exclude<SwitchRow, { kind: "heading" }>;

export const isSelectable = (row: SwitchRow): row is SwitchSelectable =>
  row.kind !== "heading";

/** Subsequence match: every character of `needle` appears in `haystack` in order. Returns span tightness (>0) or 0. */
function subsequenceScore(needle: string, haystack: string): number {
  let at = 0;
  let first = -1;
  for (let i = 0; i < needle.length; i++) {
    const found = haystack.indexOf(needle[i]!, at);
    if (found === -1) return 0;
    if (first === -1) first = found;
    at = found + 1;
  }
  const span = at - first;
  return span === needle.length
    ? 12
    : Math.max(4, Math.round((needle.length / span) * 10));
}

/** Word-start check in lowercase text (start of string or preceded by a separator). */
const isWordStart = (text: string, index: number) =>
  index === 0 || /[\s/_\-.·:]/.test(text[index - 1]!);

/** Scores how well every whitespace-separated token in `query` matches `primary` (ranked higher) and `secondary`. 0 = no match. */
export function matchScore(
  query: string,
  primary: string,
  secondary: string,
): number {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return 1;
  const p = primary.toLowerCase();
  const s = secondary.toLowerCase();
  const combined = `${p} ${s}`;
  let total = 0;
  for (const token of tokens) {
    const pi = p.indexOf(token);
    if (pi !== -1) {
      total += pi === 0 ? 50 : isWordStart(p, pi) ? 40 : 28;
      continue;
    }
    const si = s.indexOf(token);
    if (si !== -1) {
      total += isWordStart(s, si) ? 20 : 14;
      continue;
    }
    const pf = subsequenceScore(token, p);
    if (pf) {
      total += pf;
      continue;
    }
    const cf = subsequenceScore(token, combined);
    if (cf) {
      total += Math.max(2, Math.floor(cf / 2));
      continue;
    }
    return 0;
  }
  return total;
}

export type SwitchInput = {
  threads: Thread[];
  projects: Project[];
  workspaces: Workspace[];
  groups: Group[];
  activeThreadId: string | null;
  modelOf: (thread: Thread) => [provider: string, model: string];
  tab: SwitchTab;
  scopedProjectId: string | null;
  query: string;
};

export type SwitchResult = {
  rows: SwitchRow[];
  threadTotal: number;
  projectTotal: number;
  scopedProject?: Project;
};

export function buildSwitchRows(input: SwitchInput): SwitchResult {
  const {
    threads,
    projects,
    workspaces,
    groups,
    activeThreadId,
    modelOf,
    tab,
    scopedProjectId,
    query,
  } = input;
  const trimmed = query.trim();
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const workspaceById = new Map(workspaces.map((w) => [w.id, w]));
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const active = threads.find((t) => t.id === activeThreadId);
  const openId = active?.parentId ?? active?.id;

  const topThreads = threads.filter((t) => !t.parentId);
  const orderIndex = new Map(topThreads.map((t, i) => [t.id, i]));

  const threadItems: SwitchThreadItem[] = topThreads.map((t) => {
    const project = projectById.get(t.projectId);
    const ws = t.workspaceId ? workspaceById.get(t.workspaceId) : undefined;
    const group = t.groupId ? groupById.get(t.groupId) : undefined;
    const state = threadState(t, threads);
    const [provider, model] = modelOf(t);
    const children = threads.filter(
      (c) => c.parentId === t.id && taskActive(c),
    );
    return {
      kind: "thread",
      id: `thread:${t.id}`,
      thread: t,
      state,
      stateWord: STATE_WORDS[state],
      projectName: project?.name ?? "?",
      projectPath: project?.path ?? "",
      branch: ws ? branchLabel(ws) : "",
      groupName: group?.name,
      agentLabel:
        model && model !== "default" ? `${provider} · ${model}` : provider,
      active: t.id === openId,
      updatedAt: lastActivity(t),
      childCount: children.length,
      childWaiting: children.some((c) => c.status === "waiting"),
    };
  });

  const compareThreads = (a: SwitchThreadItem, b: SwitchThreadItem) => {
    const aNeed = a.state === "needs-you" ? 1 : 0;
    const bNeed = b.state === "needs-you" ? 1 : 0;
    if (aNeed !== bNeed) return bNeed - aNeed;
    const aAt = a.updatedAt ?? -1;
    const bAt = b.updatedAt ?? -1;
    if (aAt !== bAt) return bAt - aAt;
    return (
      (orderIndex.get(b.thread.id) ?? 0) - (orderIndex.get(a.thread.id) ?? 0)
    );
  };

  const filterThreads = (items: SwitchThreadItem[]) => {
    if (!trimmed) return [...items].sort(compareThreads);
    return items
      .map((item) => ({
        item,
        score: matchScore(
          trimmed,
          item.thread.title,
          [
            item.projectName,
            item.branch,
            item.groupName ?? "",
            item.agentLabel,
            item.stateWord,
          ].join(" "),
        ),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || compareThreads(a.item, b.item))
      .map((x) => x.item);
  };

  const projectItems: SwitchProjectItem[] = projects.map((project) => {
    const ownTop = topThreads.filter((t) => t.projectId === project.id);
    const ownAll = threads.filter((t) => t.projectId === project.id);
    const running = ownAll.filter((t) => t.status === "running").length;
    const waiting = ownAll.filter((t) => t.status === "waiting").length;
    const lastAt = ownTop.reduce(
      (max, t) => Math.max(max, lastActivity(t) ?? 0),
      0,
    );
    return {
      kind: "project",
      id: `project:${project.id}`,
      project,
      shortPath: shortPath(project.path),
      threadCount: ownTop.length,
      running,
      waiting,
      lastAt,
    };
  });

  const compareProjects = (a: SwitchProjectItem, b: SwitchProjectItem) => {
    if (a.waiting > 0 !== b.waiting > 0) return b.waiting - a.waiting;
    if (a.running > 0 !== b.running > 0) return b.running - a.running;
    if (a.lastAt !== b.lastAt) return b.lastAt - a.lastAt;
    return a.project.name.localeCompare(b.project.name);
  };

  const filterProjects = (items: SwitchProjectItem[]) => {
    if (!trimmed) return [...items].sort(compareProjects);
    return items
      .map((item) => {
        const branches = threadItems
          .filter((t) => t.thread.projectId === item.project.id && t.branch)
          .map((t) => t.branch)
          .join(" ");
        return {
          item,
          score: matchScore(
            trimmed,
            item.project.name,
            `${item.shortPath} ${item.project.path} ${branches}`,
          ),
        };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || compareProjects(a.item, b.item))
      .map((x) => x.item);
  };

  // Drilled into a single project: "+ New thread in <project>" + all of that project's threads.
  const scopedProject = scopedProjectId
    ? projectById.get(scopedProjectId)
    : undefined;
  if (scopedProject) {
    const own = filterThreads(
      threadItems.filter((t) => t.thread.projectId === scopedProject.id),
    );
    const rows: SwitchRow[] = [];
    if (
      !trimmed ||
      matchScore(trimmed, `New thread in ${scopedProject.name}`, "new create") >
        0
    ) {
      rows.push({
        kind: "new-in-project",
        id: `new:${scopedProject.id}`,
        project: scopedProject,
      });
    }
    if (own.length) {
      rows.push({
        kind: "heading",
        id: "h:project-threads",
        label: `Threads in ${scopedProject.name} (${own.length})`,
      });
      rows.push(...own);
    }
    return {
      rows,
      threadTotal: topThreads.length,
      projectTotal: projects.length,
      scopedProject,
    };
  }

  const matchedThreads = filterThreads(threadItems);
  const matchedProjects = filterProjects(projectItems);
  const rows: SwitchRow[] = [];

  if (tab === "threads") {
    rows.push(...matchedThreads);
  } else if (tab === "projects") {
    rows.push(...matchedProjects);
    if (
      !trimmed ||
      matchScore(trimmed, "Open another folder", "browse add") > 0
    ) {
      rows.push({ kind: "open-folder", id: "action:open-folder" });
    }
  } else {
    // "all": show recent/matching threads + projects together so both are immediately reachable.
    if (matchedThreads.length) {
      rows.push({ kind: "heading", id: "h:threads", label: "Threads" });
      if (!trimmed && matchedThreads.length > ALL_THREADS_LIMIT) {
        rows.push(...matchedThreads.slice(0, ALL_THREADS_LIMIT));
        rows.push({
          kind: "all-threads",
          id: "action:all-threads",
          total: matchedThreads.length,
          hidden: matchedThreads.length - ALL_THREADS_LIMIT,
        });
      } else {
        rows.push(...matchedThreads);
      }
    }
    if (matchedProjects.length || !trimmed) {
      rows.push({ kind: "heading", id: "h:projects", label: "Projects" });
      rows.push(...matchedProjects);
      if (
        !trimmed ||
        matchScore(trimmed, "Open another folder", "browse add") > 0
      ) {
        rows.push({ kind: "open-folder", id: "action:open-folder" });
      }
    }
  }

  return {
    rows,
    threadTotal: topThreads.length,
    projectTotal: projects.length,
  };
}
