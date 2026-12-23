// What a tool call did, in plain words: the rows and group summaries of the activity feed. No React.
// Agents send only a kind and a title of their own wording, so both are read here ("Read file '/x'", "playwright: click").
import { homedir } from "node:os";
import type { ToolCall } from "../agents/types";
import { fileDiffs } from "./transcript";

/** Not started or refused, in progress, over. */
type Verb = readonly [base: string, live: string, past: string];
type Group =
  | "file"
  | "folder"
  | "search"
  | "page"
  | "command"
  | "edit"
  | "tool"
  | "task"
  | "other";

export type Activity = {
  verb: string; // "Read", "Running"; the agent's own title when habi does not know the call
  target: string; // "src/app.tsx", "$ git status"; may be empty
  group: Group;
  full?: string; // the whole command, when target hides a part of it
};

const READ: Verb = ["Read", "Reading", "Read"];
const VIEW: Verb = ["View", "Viewing", "Viewed"];
const LIST: Verb = ["List", "Listing", "Listed"];
const EDIT: Verb = ["Edit", "Editing", "Edited"];
const RUN: Verb = ["Run", "Running", "Ran"];
const SEARCH: Verb = ["Search for", "Searching for", "Searched for"];
const SEARCH_FILES: Verb = [
  "Search files",
  "Searching files",
  "Searched files",
];
const SEARCH_WEB: Verb = [
  "Search the web",
  "Searching the web",
  "Searched the web",
];
const OPEN: Verb = ["Open", "Opening", "Opened"];
const FETCH: Verb = ["Fetch", "Fetching", "Fetched"];
const USE: Verb = ["Use", "Using", "Used"];
const DELEGATE: Verb = ["Delegate", "Delegating", "Delegated"];
const EXPLORE: Verb = ["Explore", "Exploring", "Explored"];

const isLive = (call: ToolCall) =>
  call.status === "pending" || call.status === "running";

const unquote = (text: string) => text.replace(/^(['"`])(.*)\1$/s, "$2");

/** A path inside the project without the project's folder; one in the home folder with ~. */
function shortPath(path: string, root: string): string {
  const p = unquote(path.trim());
  if (p === root) return ".";
  if (p.startsWith(`${root}/`)) return p.slice(root.length + 1);
  const home = homedir();
  return p === home || p.startsWith(`${home}/`)
    ? `~${p.slice(home.length)}`
    : p;
}

const CD = /^cd ("[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:;|&&|\n)\s*(?=\S)/;
const MCP = /^([\w.-]+): ([\w.-]+)$/; // "playwright: browser_click"

/** One tool call. root: the folder the thread works in. */
export function activity(call: ToolCall, root: string): Activity {
  const title = call.title.trim();
  const as = (group: Group, verb: Verb, target: string, full?: string) => ({
    group,
    verb: verb[
      call.status === "running"
        ? 1
        : call.status === "pending" || call.status === "rejected"
          ? 0
          : 2
    ],
    target,
    full,
  });

  // An agent may report an MCP call as a command.
  const mcp =
    call.kind === "execute" || call.kind === "other" ? MCP.exec(title) : null;
  if (mcp?.[1] === "habi" && mcp[2] === "delegate_task")
    return as("task", DELEGATE, "a task");
  if (mcp) return as("tool", USE, `${mcp[1]} · ${mcp[2]}`);

  switch (title && call.kind) {
    case "read": {
      const list = /^List files(?: in (.+))?$/s.exec(title);
      if (list) return as("folder", LIST, shortPath(list[1] ?? root, root));
      const image = /^View image (.+)$/is.exec(title);
      if (image) return as("file", VIEW, shortPath(image[1]!, root));
      return as(
        "file",
        READ,
        shortPath(title.replace(/^(?:Read file|Read|File) /, ""), root),
      );
    }
    case "edit": {
      const paths = call.diff ? fileDiffs(call.diff).map((f) => f.path) : [];
      const named = title.replace(/^(?:Write|Edit|File) /, "");
      const first = shortPath(
        paths[0] || (named === "Editing files" ? "files" : named),
        root,
      );
      const more = paths.length - 1;
      return as(
        "edit",
        EDIT,
        more > 0
          ? `${first} and ${more} more file${more > 1 ? "s" : ""}`
          : first,
      );
    }
    case "search": {
      const web = /^Web search: (.+)$/s.exec(title);
      if (web) return as("search", SEARCH_WEB, web[1]!);
      const page = /^Open page: (.+)$/s.exec(title);
      if (page)
        return as("page", OPEN, page[1]!.replace(/^https?:\/\/(www\.)?/, ""));
      const wanted = title.replace(/^Search for /, "");
      return /^\S*\*\S*$/.test(wanted)
        ? as("search", SEARCH_FILES, shortPath(wanted, root))
        : as("search", SEARCH, wanted);
    }
    case "fetch":
      return as(
        "page",
        FETCH,
        title.replace(/^Fetch /, "").replace(/^https?:\/\/(www\.)?/, ""),
      );
    case "execute": {
      const cd = CD.exec(title);
      const command = cd ? title.slice(cd[0].length) : title;
      const [line, ...rest] = command.split("\n");
      const elsewhere = cd && unquote(cd[1]!) !== root;
      return as(
        "command",
        RUN,
        `$ ${line}${rest.length ? " …" : ""}`,
        rest.length || elsewhere ? title : undefined,
      );
    }
    default:
      return { group: "other", verb: title || "Used a tool", target: "" };
  }
}

const count = (n: number, one: string, many = `${one}s`) =>
  n ? [`${n} ${n === 1 ? one : many}`] : [];

/** The programs of some commands, as "git, bun, sed +2". */
function programs(commands: Activity[]): string {
  const names = new Set(
    commands.flatMap((c) => {
      // Not a variable set before the program, nor the program's folder.
      const name = /^\$ (?:\w+=\S* )*([\w./~-]+)(?=\s|;|$)/.exec(c.target)?.[1];
      return name ? [name.split("/").at(-1)!] : [];
    }),
  );
  const more = names.size - 3;
  const text =
    [...names].slice(0, 3).join(", ") + (more > 0 ? ` +${more}` : "");
  return text && `: ${text}`;
}

/** A group of calls (no edits: they stay out of groups) in one line: "Explored 4 files, 8 searches · ran 3 commands: git, bun". live: more may come. */
export function activitySummary(
  calls: ToolCall[],
  root: string,
  live = calls.some(isLive),
): string {
  const did = calls
    .filter((c) => c.status !== "rejected")
    .map((c) => activity(c, root));
  const of = (group: Group) => did.filter((a) => a.group === group);
  const form = (verb: Verb) => verb[live ? 1 : 2].toLowerCase();
  const unique = (group: Group) =>
    new Set(of(group).map((a) => a.target.split(" · ")[0]));

  const explored = [
    ...count(unique("file").size, "file"),
    ...count(unique("folder").size, "folder"),
    ...count(of("search").length, "search", "searches"),
    ...count(unique("page").size, "page"),
  ];
  const searches = of("search").length;
  const onlySearched = explored.length === 1 && searches > 0;
  const parts = [
    ...(onlySearched
      ? count(searches, "time").map(
          (n) => `${form(["", "Searching", "Searched"])} ${n}`,
        )
      : explored.length
        ? [`${form(EXPLORE)} ${explored.join(", ")}`]
        : []),
    ...count(of("command").length, "command").map(
      (n) => `${form(RUN)} ${n}${programs(of("command"))}`,
    ),
    ...(of("tool").length
      ? [`${form(USE)} ${[...unique("tool")].join(", ")}`]
      : []),
    ...count(of("task").length, "task").map((n) => `${form(DELEGATE)} ${n}`),
    ...count(of("other").length, "other step"),
  ];
  const text = parts.join(" · ") || count(calls.length, "step")[0]!;
  return text[0]!.toUpperCase() + text.slice(1);
}

/** The newest title an agent gives its thinking: a line that is only **bold**. */
export const thoughtHeading = (text: string): string | undefined =>
  [...text.matchAll(HEADING)].at(-1)?.[1];

/** Thinking as plain text: its headings without the ** marks. */
export const thoughtText = (text: string) => text.replace(HEADING, "$1");

const HEADING = /^[ \t]*\*\*([^*\n]+)\*\*[ \t]*$/gm;
