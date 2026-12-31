// Issue trackers: what each one needs from the user, where habi keeps it, and its open issues for the # popup.
// The user pastes a personal token; there is no OAuth. All of a tracker's values (also Jira's site and e-mail)
// are one keychain entry, never a file. WARN: Bun.secrets is experimental; on Linux it needs libsecret.
// No React.
import type { SecretStore } from "../agents/providers/claude/key";
import { git } from "./git";
import { remoteHost, remoteRepo } from "./source";

export type TrackerId = "linear" | "github" | "jira";
export type Field = {
  key: "token" | "site" | "email";
  label: string;
  placeholder: string;
};
export type Tracker = {
  id: TrackerId;
  label: string;
  description: string; // the settings row
  how: string; // where the user makes the token
  fields: Field[]; // what the user has to set, in order; "token" is shown masked
};
/** What the user set for one tracker. */
export type TrackerValues = { token: string; site?: string; email?: string };

export const trackers: Tracker[] = [
  {
    id: "linear",
    label: "Linear",
    description: "The open issues assigned to you.",
    how: "Make a key in Linear: Settings › Account › Security & access › Personal API keys. Read access is enough.",
    fields: [{ key: "token", label: "API key", placeholder: "lin_api_…" }],
  },
  {
    id: "github",
    label: "GitHub Issues",
    description: "The open issues of the project's GitHub repository.",
    how: "Make a fine-grained token at github.com/settings/personal-access-tokens with Issues: Read-only on the repositories.",
    fields: [{ key: "token", label: "Token", placeholder: "github_pat_…" }],
  },
  {
    id: "jira",
    label: "Jira",
    description: "The open issues assigned to you in Jira Cloud.",
    how: "Make an API token without scopes at id.atlassian.com/manage-profile/security/api-tokens. It expires after a year at most.",
    fields: [
      { key: "site", label: "Site", placeholder: "your-team.atlassian.net" },
      { key: "email", label: "E-mail", placeholder: "you@example.com" },
      { key: "token", label: "API token", placeholder: "paste the token" },
    ],
  },
];

/** The keychain, the network and the project's remote; tests give their own. */
export type TrackerHost = {
  secrets: SecretStore;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  remote?: (cwd: string) => Promise<string>; // the URL of origin; "" = none
};

/** A host that keeps the values only while habi runs: for tests, and where no keychain is given. */
export function memoryTrackers(
  fetcher: TrackerHost["fetch"] = fetch,
): TrackerHost {
  const kept = new Map<string, string>();
  return {
    secrets: {
      get: async ({ name }) => kept.get(name) ?? null,
      set: async ({ name, value }) => void kept.set(name, value),
      delete: async ({ name }) => kept.delete(name),
    },
    fetch: fetcher,
  };
}

const SERVICE = "habi";
const entry = (id: TrackerId) => ({ service: SERVICE, name: `${id}-tracker` });

/** What is saved for a tracker; null: it is not set up (or there is no keychain). */
export async function savedTracker(
  host: TrackerHost,
  id: TrackerId,
): Promise<TrackerValues | null> {
  try {
    const values = JSON.parse((await host.secrets.get(entry(id))) ?? "null");
    return typeof values?.token === "string" ? values : null;
  } catch {
    return null;
  }
}

export const removeTracker = (host: TrackerHost, id: TrackerId) =>
  host.secrets.delete(entry(id));

/** "acme", "acme.atlassian.net" or its URL → https://acme.atlassian.net. Only https: the token goes there. */
export function jiraSite(text: string): string {
  const typed = text.trim().replace(/^https?:\/\//i, "");
  const host = typed.split("/")[0]!;
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(host))
    throw new Error("Type the Jira site, for example your-team.atlassian.net.");
  return `https://${host.includes(".") ? host : `${host}.atlassian.net`}`.toLowerCase();
}

/** One request. Throws one line that names the tracker and says why it gave no answer. */
async function ask(
  host: TrackerHost,
  name: string,
  url: string,
  init: RequestInit,
): Promise<any> {
  let response: Response;
  try {
    response = await host.fetch(url, {
      ...init,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error(`${name} did not answer. Check the network.`);
  }
  const body = await response.json().catch(() => null);
  // Each tracker's own words: Linear's errors (also with 200), GitHub's message, Jira's errorMessages.
  const said =
    body?.errors?.[0]?.message ?? body?.message ?? body?.errorMessages?.[0];
  if (response.ok && !body?.errors?.length) return body;
  const why =
    response.status === 401 || response.status === 403
      ? `refused the token${typeof said === "string" ? ` (${said})` : ""}`
      : typeof said === "string"
        ? `said: ${said}`
        : `answered ${response.status}`;
  throw new Error(`${name} ${why}.`);
}

const linear = (host: TrackerHost, v: TrackerValues, query: string) =>
  ask(host, "Linear", "https://api.linear.app/graphql", {
    method: "POST",
    // NOTE: a personal key goes in as it is; "Bearer" is for OAuth tokens only.
    headers: { Authorization: v.token, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });

const github = (host: TrackerHost, v: TrackerValues, path: string) =>
  ask(host, "GitHub", `https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${v.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2026-03-10",
    },
  });

const jira = (
  host: TrackerHost,
  v: TrackerValues,
  path: string,
  body?: unknown,
) =>
  ask(host, "Jira", `${v.site}${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Basic ${btoa(`${v.email}:${v.token}`)}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

/**
 * Asks the tracker who the values belong to, and only then saves them. Gives the account's name; throws why the
 * tracker did not take them, and then nothing is saved.
 */
export async function connectTracker(
  host: TrackerHost,
  id: TrackerId,
  typed: Record<string, string>,
): Promise<string> {
  const tracker = trackers.find((t) => t.id === id)!;
  const missing = tracker.fields.find((f) => !typed[f.key]?.trim());
  if (missing) throw new Error(`Fill in ${missing.label}.`);
  const values: TrackerValues = { token: typed.token!.trim() };
  if (id === "jira") {
    values.site = jiraSite(typed.site!);
    values.email = typed.email!.trim();
  }
  const who: string | undefined =
    id === "linear"
      ? (await linear(host, values, "{ viewer { name } }")).data?.viewer?.name
      : id === "github"
        ? (await github(host, values, "/user")).login
        : (await jira(host, values, "/rest/api/3/myself")).displayName;
  if (!who) throw new Error(`${tracker.label} did not say whose token it is.`);
  try {
    await host.secrets.set({ ...entry(id), value: JSON.stringify(values) });
  } catch (error) {
    throw new Error(
      `The keychain did not save it: ${(error as Error).message}`,
    );
  }
  return who;
}

export type Issue = {
  id: string; // as the tracker writes it: ENG-12, PROJ-5, #34
  title: string;
  url: string;
};
/** errors: one line per tracker that gave no list; the others' issues still show. */
export type IssueList = { issues: Issue[]; errors: string[] };

const LIMIT = 100;

const LINEAR_ISSUES = `{ viewer { assignedIssues(first: ${LIMIT}, orderBy: updatedAt, filter: { state: { type: { nin: ["completed", "canceled"] } } }) { nodes { identifier title url } } } }`;

/** owner/repo of a github.com remote; undefined: the project is not on GitHub. */
export const githubRepo = (remote: string) =>
  (remoteHost(remote) === "github.com" && remoteRepo(remote)) || undefined;

const origin = async (cwd: string) =>
  (await git(cwd, ["remote", "get-url", "origin"])).out;

async function issuesOf(
  host: TrackerHost,
  id: TrackerId,
  v: TrackerValues,
  cwd: string,
): Promise<Issue[]> {
  if (id === "linear") {
    const found = await linear(host, v, LINEAR_ISSUES);
    return (found.data?.viewer?.assignedIssues?.nodes ?? []).map(
      (n: { identifier: string; title: string; url: string }) => ({
        id: n.identifier,
        title: n.title,
        url: n.url,
      }),
    );
  }
  if (id === "github") {
    const repo = githubRepo(await (host.remote ?? origin)(cwd).catch(() => ""));
    if (!repo) return []; // not a GitHub project: nothing to list, and nothing wrong
    const found: {
      number: number;
      title: string;
      html_url: string;
      pull_request?: unknown;
    }[] = await github(
      host,
      v,
      `/repos/${repo}/issues?state=open&per_page=${LIMIT}`,
    );
    // GitHub lists pull requests as issues too; the # popup has those from gh.
    return found
      .filter((i) => !i.pull_request)
      .map((i) => ({ id: `#${i.number}`, title: i.title, url: i.html_url }));
  }
  // NOTE: /search/jql, not /search: Atlassian removed the old one (it answers 410).
  const found = await jira(host, v, "/rest/api/3/search/jql", {
    jql: "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC",
    fields: ["summary"],
    maxResults: LIMIT,
  });
  return (found.issues ?? []).map(
    (i: { key: string; fields?: { summary?: string } }) => ({
      id: i.key,
      title: i.fields?.summary ?? "",
      url: `${v.site}/browse/${i.key}`,
    }),
  );
}

/** The open issues of every tracker that is set up, in the trackers' order. Never throws. */
export async function openIssues(
  host: TrackerHost,
  cwd: string,
): Promise<IssueList> {
  const lists = await Promise.all(
    trackers.map(async (t): Promise<IssueList> => {
      const values = await savedTracker(host, t.id);
      if (!values) return { issues: [], errors: [] };
      return issuesOf(host, t.id, values, cwd).then(
        (issues) => ({ issues, errors: [] }),
        (error: Error) => ({ issues: [], errors: [error.message] }),
      );
    }),
  );
  return {
    issues: lists.flatMap((l) => l.issues),
    errors: lists.flatMap((l) => l.errors),
  };
}

/** What a pick puts in the prompt: the id, then the title and the page, as pullReference. */
export const issueReference = (issue: Issue) =>
  `${issue.id} (${[issue.title, issue.url].filter(Boolean).join(" · ")})`;

/** The issues whose id or title holds the query. */
export const matchIssues = (issues: Issue[], query: string) =>
  issues.filter((i) =>
    `${i.id} ${i.title}`.toLowerCase().includes(query.toLowerCase()),
  );
