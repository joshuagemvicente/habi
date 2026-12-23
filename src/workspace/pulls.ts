// The # popup's list: the project's open pull requests, from the GitHub CLI. No React.
import { $ } from "bun";

export type PullRequest = {
  number: number;
  title: string;
  url?: string;
  headRefName?: string;
  baseRefName?: string;
};

/** Open (so not merged) pull requests of the repo at cwd, newest first. Throws a one-line reason when gh cannot answer. */
export async function openPullRequests(cwd: string): Promise<PullRequest[]> {
  const run =
    await $`gh pr list --state open --limit 100 --json number,title,url,headRefName,baseRefName`
      .cwd(cwd)
      .quiet()
      .nothrow();
  if (run.exitCode !== 0)
    throw new Error(
      run.stderr.toString().trim().split("\n")[0] || "gh pr list failed",
    );
  return JSON.parse(run.stdout.toString()) as PullRequest[];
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

/** A pull request as GitHub had it when it was asked. */
export type PullContext = {
  number: number;
  title: string;
  url: string;
  base: string;
  state: string; // open, draft, merged, closed
  checks: string; // "3 passed, 1 failed"; "" = none
};

/** Only a pull request's own page is opened, whatever the answer holds. */
export const isPullUrl = (url: string) =>
  /^https:\/\/[a-z0-9.-]+\/[\w.-]+\/[\w.-]+\/pull\/\d+$/i.test(url);

/** The pull request of the branch checked out at cwd, asked from GitHub once. Throws why it is not known. */
export async function branchPull(cwd: string): Promise<PullContext> {
  let run;
  try {
    run = Bun.spawn(
      [
        "gh",
        "pr",
        "view",
        "--json",
        "number,title,url,state,isDraft,baseRefName,statusCheckRollup",
      ],
      {
        cwd,
        env: {
          ...process.env,
          GH_PROMPT_DISABLED: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 20_000,
      },
    );
  } catch {
    throw new Error("The GitHub CLI (gh) is not installed.");
  }
  const [out, err, code] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
    run.exited,
  ]);
  if (run.signalCode) throw new Error("GitHub did not answer in time.");
  if (code !== 0)
    throw new Error(
      /auth login|not logged|authentication/i.test(err)
        ? "gh is not signed in. Run gh auth login in another terminal, then try again."
        : err.trim().split("\n")[0] || "gh pr view failed",
    );
  return pullContext(JSON.parse(out));
}

export function pullContext(pr: {
  number: number;
  title: string;
  url: string;
  state: string;
  isDraft?: boolean;
  baseRefName: string;
  statusCheckRollup?: { conclusion?: string; state?: string }[] | null;
}): PullContext {
  if (!isPullUrl(pr.url)) throw new Error("gh gave no pull request page.");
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
