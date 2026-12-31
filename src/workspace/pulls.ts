// The # popup's list and the workspace screen's lookup: the project's pull requests (GitLab: merge requests),
// from the CLI of the remote's source control provider (source.ts). No React.
import { findInstalledBinary } from "../agents/install";
import {
  findSource,
  remoteHost,
  remoteRepo,
  sourceFor,
  type SourceProvider,
} from "./source";

export type PullRequest = {
  number: number;
  title: string;
  url?: string;
  headRefName?: string;
  baseRefName?: string;
};

/** Runs a provider's CLI and gives what it printed. Throws one line: not installed, not signed in, or the CLI's reason. */
async function cli(
  p: SourceProvider,
  args: string[],
  cwd?: string,
  stdin?: string,
): Promise<string> {
  const { binary } = p.cli;
  const path = findInstalledBinary(binary).path;
  if (!path)
    throw new Error(
      `The ${p.cli.label} (${binary}) is not installed. To install it: ${p.cli.install}`,
    );
  const run = Bun.spawn([path, ...args], {
    cwd,
    env: {
      ...process.env,
      GH_PROMPT_DISABLED: "1",
      GLAB_NO_PROMPT: "1", // WARN: neither CLI may wait for a key habi cannot give
      NO_PROMPT: "1",
      GIT_TERMINAL_PROMPT: "0",
      NO_COLOR: "1",
      CAFE_NO_UPDATE_CHECK: "1",
    },
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  const [out, err, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  if (run.signalCode) throw new Error(`${p.label} did not answer in time.`);
  if (code !== 0)
    throw new Error(
      /auth login|not logged|authenticat|unauthorized|401/i.test(err)
        ? `${binary} is not signed in. Run ${p.signIn} in another terminal, then try again.`
        : err.trim().split("\n")[0] || `${binary} ${args[0]} failed`,
    );
  return out;
}

const notSignedIn = (p: SourceProvider) =>
  new Error(
    `${p.cli.binary} is not signed in. Run ${p.signIn} in another terminal, then try again.`,
  );

/**
 * GitCafe and Cursor Origin answer over HTTPS, with the token their CLI holds. GET only.
 * WARN: the token goes to the provider's own host and nowhere else: a redirect to another origin is refused.
 */
async function api<T>(
  p: SourceProvider,
  url: string,
  token: string,
): Promise<T> {
  if (!token) throw notSignedIn(p);
  const origin = new URL(url).origin;
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    }).catch(() => {
      throw new Error(`${p.label} did not answer.`);
    });
    const to =
      res.status >= 300 && res.status < 400 && res.headers.get("location");
    if (to) {
      url = new URL(to, url).href;
      if (new URL(url).origin !== origin) break;
      continue;
    }
    if (res.status === 401) throw notSignedIn(p);
    if (res.status === 404)
      throw new Error(`${p.label} does not know this repository.`);
    if (!res.ok) throw new Error(`${p.label} answered ${res.status}.`);
    return (await res.json()) as T;
  }
  throw new Error(`${p.label} sent habi to another address.`);
}

const git = async (cwd: string, ...args: string[]) => {
  const run = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "ignore",
  });
  const out = await new Response(run.stdout).text();
  return (await run.exited) === 0 ? out.trim() : "";
};

/** The branch checked out at cwd. Throws when there is none: no branch has a pull request then. */
async function branchAt(cwd: string) {
  const branch = await git(cwd, "branch", "--show-current");
  if (!branch) throw new Error("No branch is checked out.");
  return branch;
}

/** The provider of the repo at cwd and its remote: origin, or the first one. A folder with no remote is GitHub's, so gh says why. */
async function sourceAt(cwd: string, on?: readonly string[]) {
  const first = (await git(cwd, "remote")).split("\n")[0];
  const url =
    (await git(cwd, "remote", "get-url", "origin")) ||
    (first ? await git(cwd, "remote", "get-url", first) : "");
  return { p: url ? sourceFor(url, on) : findSource("github")!, url };
}

/** Open (so not merged) pull requests of the repo at cwd, newest first. Throws a one-line reason when the provider's CLI cannot answer. */
export async function openPullRequests(
  cwd: string,
  on?: readonly string[],
): Promise<PullRequest[]> {
  const { p, url } = await sourceAt(cwd, on);
  return listers[p.id](p, cwd, url);
}

/** The pull request of the branch checked out at cwd, asked from its provider once. Throws why it is not known. */
export async function branchPull(
  cwd: string,
  on?: readonly string[],
): Promise<PullContext> {
  const { p, url } = await sourceAt(cwd, on);
  return viewers[p.id](p, cwd, url);
}

type Lister = (
  p: SourceProvider,
  cwd: string,
  remote: string,
) => Promise<PullRequest[]>;
type Viewer = (
  p: SourceProvider,
  cwd: string,
  remote: string,
) => Promise<PullContext>;
type Account = (p: SourceProvider) => Promise<string | null>;

/** A GitLab merge request, as glab prints the API's answer. */
type MergeRequest = {
  iid: number;
  title: string;
  web_url: string;
  state: string; // opened, closed, merged, locked
  draft?: boolean;
  work_in_progress?: boolean; // draft, before GitLab 14
  source_branch: string;
  target_branch: string;
  head_pipeline?: { status?: string } | null;
};

/** A merge request in habi's words: "opened" is open, and its one pipeline is its checks. */
export function mergeContext(mr: MergeRequest): PullContext {
  const status = mr.head_pipeline?.status ?? "";
  return pullContext({
    number: mr.iid,
    title: mr.title,
    url: mr.web_url,
    state: mr.state === "opened" ? "OPEN" : mr.state,
    isDraft: mr.draft ?? mr.work_in_progress,
    baseRefName: mr.target_branch,
    statusCheckRollup: status
      ? [
          {
            state: /^(success|skipped|manual)$/.test(status)
              ? "SUCCESS"
              : /^(failed|canceled)$/.test(status)
                ? "FAILURE"
                : "PENDING",
          },
        ]
      : [],
  });
}

/** A check of a commit, as GitCafe and Cursor Origin give it; pullContext counts it like one of GitHub's. */
type Check = { status?: string | null; conclusion?: string | null };
const rollup = (checks: Check[]) =>
  checks.map((c) => ({
    conclusion: c.status === "completed" ? c.conclusion?.toUpperCase() : "",
    state: "PENDING",
  }));

/** A GitCafe pull request (GET /api/repos/{owner}/{repo}/pulls). It has no page address of its own: habi builds it. */
type CafePull = {
  number: number;
  title: string;
  state: string; // open, closed, merged
  draft?: boolean;
  sourceBranch: string;
  targetBranch: string;
  headOid?: string | null;
};
const cafeUrl = (remote: string, number: number) =>
  `https://${remoteHost(remote)}/${remoteRepo(remote)}/pulls/${number}`;
const cafeApi = (remote: string) =>
  `https://${remoteHost(remote)}/api/repos/${remoteRepo(remote)}`;
/** CAFE_TOKEN, or the token of the cafe login: its git credential helper prints it as "password=…". */
const cafeToken = async (p: SourceProvider, host: string) =>
  process.env.CAFE_TOKEN ||
  (/^password=(.+)$/m.exec(
    await cli(
      p,
      ["auth", "http", "credential", "--host", `https://${host}/api`, "get"],
      undefined,
      `protocol=https\nhost=${host}\n\n`,
    ),
  )?.[1] ??
    "");

/** A Cursor Origin pull request (GET https://api.cursor.com/v1/origin/repos/{owner}/{repo}/pulls). */
type OriginPull = {
  number: number | string;
  title: string;
  state: string;
  draft?: boolean;
  merged?: boolean;
  mergedAt?: string | null;
  head: { ref: string; sha?: string | null };
  base: { ref: string };
  webUrl: string;
};
const originApi = (remote: string) =>
  `https://api.cursor.com/v1/origin/repos/${remoteRepo(remote).split("/").map(encodeURIComponent).join("/")}`;
const originToken = async (p: SourceProvider) =>
  (await cli(p, ["auth", "token"])).trim();

export function cafeContext(
  pull: CafePull,
  remote: string,
  checks: Check[] = [],
): PullContext {
  return pullContext({
    number: pull.number,
    title: pull.title,
    url: cafeUrl(remote, pull.number),
    state: pull.state,
    isDraft: pull.draft,
    baseRefName: pull.targetBranch,
    statusCheckRollup: rollup(checks),
  });
}

export function originContext(
  pull: OriginPull,
  checks: Check[] = [],
): PullContext {
  return pullContext({
    number: Number(pull.number),
    title: pull.title,
    url: pull.webUrl,
    state: pull.merged || pull.mergedAt ? "merged" : pull.state,
    isDraft: pull.draft,
    baseRefName: pull.base.ref,
    statusCheckRollup: rollup(checks),
  });
}

const listers: Record<SourceProvider["id"], Lister> = {
  github: async (p, cwd) =>
    JSON.parse(
      await cli(
        p,
        [
          "pr",
          "list",
          "--state",
          "open",
          "--limit",
          "100",
          "--json",
          "number,title,url,headRefName,baseRefName",
        ],
        cwd,
      ),
    ) as PullRequest[],
  // glab lists open merge requests by default.
  gitlab: async (p, cwd) =>
    (
      JSON.parse(
        await cli(
          p,
          ["mr", "list", "--per-page", "100", "--output", "json"],
          cwd,
        ),
      ) as MergeRequest[]
    ).map((mr) => ({
      number: mr.iid,
      title: mr.title,
      url: mr.web_url,
      headRefName: mr.source_branch,
      baseRefName: mr.target_branch,
    })),
  gitcafe: async (p, _cwd, remote) =>
    (
      await api<{ items: CafePull[] }>(
        p,
        `${cafeApi(remote)}/pulls?state=open&limit=100&sort=newest`,
        await cafeToken(p, remoteHost(remote)),
      )
    ).items.map((pull) => ({
      number: pull.number,
      title: pull.title,
      url: cafeUrl(remote, pull.number),
      headRefName: pull.sourceBranch,
      baseRefName: pull.targetBranch,
    })),
  "cursor-origin": async (p, _cwd, remote) =>
    (
      await api<{ pullRequests: OriginPull[] }>(
        p,
        `${originApi(remote)}/pulls?state=open&pageSize=100&sortBy=updated`,
        await originToken(p),
      )
    ).pullRequests.map((pull) => ({
      number: Number(pull.number),
      title: pull.title,
      url: pull.webUrl,
      headRefName: pull.head.ref,
      baseRefName: pull.base.ref,
    })),
};

const viewers: Record<SourceProvider["id"], Viewer> = {
  github: async (p, cwd) =>
    pullContext(
      JSON.parse(
        await cli(
          p,
          [
            "pr",
            "view",
            "--json",
            "number,title,url,state,isDraft,baseRefName,statusCheckRollup",
          ],
          cwd,
        ),
      ),
    ),
  // With no number, glab shows the merge request of the branch that is checked out.
  gitlab: async (p, cwd) =>
    mergeContext(
      JSON.parse(await cli(p, ["mr", "view", "--output", "json"], cwd)),
    ),
  // The newest pull request of the branch, in any state, then the checks of its last commit.
  gitcafe: async (p, cwd, remote) => {
    const branch = await branchAt(cwd);
    const token = await cafeToken(p, remoteHost(remote));
    const base = cafeApi(remote);
    const query = new URLSearchParams({
      sourceBranches: JSON.stringify([branch]),
      limit: "20",
      sort: "newest",
    });
    const pull = (
      await api<{ items: CafePull[] }>(p, `${base}/pulls?${query}`, token)
    ).items.find((x) => x.sourceBranch === branch);
    if (!pull) throw new Error(`No pull request for the branch ${branch}.`);
    const checks = pull.headOid
      ? await api<{ items: Check[] }>(
          p,
          `${base}/commits/${encodeURIComponent(pull.headOid)}/checks`,
          token,
        ).then(
          (c) => c.items,
          () => [],
        )
      : [];
    return cafeContext(pull, remote, checks);
  },
  "cursor-origin": async (p, cwd, remote) => {
    const branch = await branchAt(cwd);
    const token = await originToken(p);
    const base = originApi(remote);
    const query = new URLSearchParams({
      head: branch,
      state: "all",
      pageSize: "20",
      sortBy: "updated",
    });
    const pull = (
      await api<{ pullRequests: OriginPull[] }>(
        p,
        `${base}/pulls?${query}`,
        token,
      )
    ).pullRequests.find((x) => x.head.ref === branch);
    if (!pull) throw new Error(`No pull request for the branch ${branch}.`);
    const checks = pull.head.sha
      ? await api<{ checkRuns: Check[] }>(
          p,
          `${base}/commits/${encodeURIComponent(pull.head.sha)}/check-runs`,
          token,
        ).then(
          (c) => c.checkRuns,
          () => [],
        )
      : [];
    return originContext(pull, checks);
  },
};

const accounts: Record<SourceProvider["id"], Account> = {
  // "gh api user" would reach the network; the status names the account from its own file.
  github: async (p) =>
    /account (\S+)/.exec(await cli(p, ["auth", "status"]))?.[1] ?? "",
  // glab writes its status to stderr and exits 0 only when a host is signed in.
  gitlab: async (p) => (await cli(p, ["auth", "status"]), ""),
  gitcafe: async (p) =>
    (
      JSON.parse(
        await cli(p, [
          "--host",
          "https://git.cafe/api",
          "--no-input",
          "--no-update-check",
          "auth",
          "status",
          "--json",
        ]),
      ) as { data?: { username?: string } }
    ).data?.username ?? "",
  "cursor-origin": async (p) => {
    const status = JSON.parse(await cli(p, ["auth", "status", "--json"])) as {
      authenticated?: boolean;
      tokenValid?: boolean;
      account?: { email?: string };
    };
    return status.authenticated && status.tokenValid !== false
      ? (status.account?.email ?? "")
      : null;
  },
};

export type SourceStatus = {
  installed: boolean;
  /** Who the CLI is signed in as: "" when it does not say a name, null when it is not signed in (or was not asked). */
  account: string | null;
};

/** Whether a provider's CLI is there and, for one that is on, signed in. */
export async function sourceStatus(
  p: SourceProvider,
  on: boolean,
): Promise<SourceStatus> {
  const { installed } = findInstalledBinary(p.cli.binary);
  return {
    installed,
    account: installed && on ? await accounts[p.id](p).catch(() => null) : null,
  };
}

/** What a pick puts in the prompt: the number, and the title, URL and branches, so the agent knows the PR (as T3 Code). */
export function pullReference(pr: PullRequest): string {
  const branches =
    pr.headRefName && pr.baseRefName
      ? `${pr.headRefName} → ${pr.baseRefName}`
      : "";
  return `#${pr.number} (${[pr.title, pr.url, branches].filter(Boolean).join(" · ")})`;
}

/** The pull requests whose number starts with the query or whose title holds it. */
export const matchPulls = (prs: PullRequest[], query: string) =>
  prs.filter(
    (pr) =>
      String(pr.number).startsWith(query) ||
      pr.title.toLowerCase().includes(query.toLowerCase()),
  );

/** A pull request as its provider had it when it was asked. */
export type PullContext = {
  number: number;
  title: string;
  url: string;
  base: string;
  state: string; // open, draft, merged, closed
  checks: string; // "3 passed, 1 failed"; "" = none
};

/**
 * Only a pull request's own page is opened, whatever the answer holds: …/owner/repo/pull/7 (GitCafe: /pulls/7),
 * GitLab's …/group/sub/repo/-/merge_requests/7, Cursor Origin's cursor.com/codebase/owner/repo/pull/7.
 */
export const isPullUrl = (url: string) =>
  /^https:\/\/[a-z0-9.-]+(\/[\w.-]+){2}\/pulls?\/\d+$/i.test(url) ||
  /^https:\/\/[a-z0-9.-]+(\/[\w.-]+){2,}\/-\/merge_requests\/\d+$/i.test(url) ||
  /^https:\/\/(www\.)?cursor\.com\/codebase(\/[\w.-]+){2}\/pull\/\d+$/i.test(
    url,
  );

export function pullContext(pr: {
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft?: boolean;
  baseRefName: string;
  statusCheckRollup?: { conclusion?: string; state?: string }[] | null;
}): PullContext {
  if (!isPullUrl(pr.url))
    throw new Error("The provider gave no pull request page.");
  const results = (pr.statusCheckRollup ?? []).map((c) => {
    const end = c.conclusion || c.state || "";
    return /^(SUCCESS|NEUTRAL|SKIPPED)$/.test(end)
      ? "passed"
      : /^(FAILURE|ERROR|CANCELLED|TIMED_OUT|ACTION_REQUIRED|STARTUP_FAILURE)$/.test(
            end,
          )
        ? "failed"
        : "running";
  });
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    base: pr.baseRefName,
    state: pr.isDraft && pr.state === "OPEN" ? "draft" : pr.state.toLowerCase(),
    checks: ["failed", "running", "passed"]
      .map((r) => [results.filter((x) => x === r).length, r] as const)
      .filter(([n]) => n)
      .map(([n, r]) => `${n} ${r}`)
      .join(", "),
  };
}
