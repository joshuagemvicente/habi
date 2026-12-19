// The # popup's list: the project's open pull requests, from the GitHub CLI. No React.
import { $ } from "bun";

export type PullRequest = { number: number; title: string };

/** Open (so not merged) pull requests of the repo at cwd, newest first. Throws a one-line reason when gh cannot answer. */
export async function openPullRequests(cwd: string): Promise<PullRequest[]> {
  const run = await $`gh pr list --state open --limit 100 --json number,title`.cwd(cwd).quiet().nothrow();
  if (run.exitCode !== 0) throw new Error(run.stderr.toString().trim().split("\n")[0] || "gh pr list failed");
  return JSON.parse(run.stdout.toString()) as PullRequest[];
}

/** The pull requests whose number starts with the query or whose title holds it. */
export const matchPulls = (prs: PullRequest[], query: string) =>
  prs.filter((pr) => String(pr.number).startsWith(query) || pr.title.toLowerCase().includes(query.toLowerCase()));
