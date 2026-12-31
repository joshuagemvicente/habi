// The source control providers habi can ask for pull requests: who they are, the CLI each one needs,
// and which one a remote belongs to. Data only; pulls.ts runs the CLIs.
// As in T3 Code, habi finds a CLI and says how to get it; it never installs one.

export type SourceId = "github" | "gitlab" | "gitcafe" | "cursor-origin";

export type SourceProvider = {
  id: SourceId;
  label: string;
  /** What the provider calls a change: GitLab has merge requests. */
  request: "pull request" | "merge request";
  /** The command the user runs once, in a terminal, to sign the CLI in. */
  signIn: string;
  /** The CLI habi runs. The user installs it: `install` is how, in words, and docsUrl is its page. */
  cli: { label: string; binary: string; install: string; docsUrl: string };
  /** Whether a remote's host is this provider's, by its name. */
  hosts: (host: string) => boolean;
};

/** A host is a provider's when one of its labels is the provider's name: gitlab.example.com. */
const labelled = (host: string, ...names: string[]) =>
  host.split(".").some((label) => names.includes(label));

export const sourceProviders: readonly SourceProvider[] = [
  {
    id: "github",
    label: "GitHub",
    request: "pull request",
    signIn: "gh auth login",
    hosts: (h) =>
      h === "github.com" || h.endsWith(".ghe.com") || labelled(h, "github"),
    cli: {
      label: "GitHub CLI",
      binary: "gh",
      install: "brew install gh, or your package manager",
      docsUrl: "https://cli.github.com/",
    },
  },
  {
    id: "gitlab",
    label: "GitLab",
    request: "merge request",
    signIn: "glab auth login",
    hosts: (h) =>
      h === "gitlab.com" || h === "altssh.gitlab.com" || labelled(h, "gitlab"),
    cli: {
      label: "GitLab CLI",
      binary: "glab",
      install: "brew install glab, or your package manager",
      docsUrl: "https://gitlab.com/gitlab-org/cli",
    },
  },
  {
    id: "gitcafe",
    label: "GitCafe",
    request: "pull request",
    signIn: "cafe auth login --host https://git.cafe/api",
    hosts: (h) => h === "git.cafe" || h === "staging.git.cafe", // it has no self-hosted installs
    cli: {
      label: "GitCafe CLI",
      binary: "cafe",
      install: "curl -fsSL https://git.cafe/install.sh | sh",
      docsUrl: "https://git.cafe/",
    },
  },
  {
    id: "cursor-origin",
    label: "Cursor Origin",
    request: "pull request",
    signIn: "origin auth login",
    hosts: (h) => h === "origin.cursor.com",
    cli: {
      label: "Origin CLI",
      binary: "origin",
      install: "curl -fsSL https://downloads.cursor.com/origin/install.sh | sh",
      docsUrl: "https://cursor.com/origin",
    },
  },
];

export const findSource = (id: string) =>
  sourceProviders.find((p) => p.id === id);

/** The host of a git remote: https://host/o/r.git, ssh://git@host:22/o/r, git@host:o/r.git. "" when it has none. */
export function remoteHost(url: string): string {
  const m =
    /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^:/]+)/i.exec(url.trim()) ??
    /^(?:[^@/]*@)?([^:/]+):/.exec(url.trim());
  return m?.[1]?.toLowerCase() ?? "";
}

/** The owner/repo (GitLab: group/sub/repo) of a git remote, without ".git". "" when it has none. */
export function remoteRepo(url: string): string {
  const host = remoteHost(url);
  if (!host) return "";
  const path = url.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  return path
    .slice(path.toLowerCase().indexOf(host) + host.length)
    .replace(/^:\d+(?=\/)/, "") // ssh://host:22/o/r
    .replace(/^[:/]+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
}

/**
 * The provider of a remote, out of the ones that are on. The host's name decides; a host no provider
 * knows (a company's own server) is the one provider that is on beside GitHub, when there is one.
 * Throws what to do when the remote's provider is off.
 */
export function sourceFor(
  url: string,
  on: readonly string[] = ["github"],
): SourceProvider {
  const host = remoteHost(url);
  const named = sourceProviders.find((p) => host && p.hosts(host));
  if (named) {
    if (on.includes(named.id)) return named;
    throw new Error(
      `${named.label} is off. Turn it on in Settings › Source control.`,
    );
  }
  const others = sourceProviders.filter(
    (p) => p.id !== "github" && on.includes(p.id),
  );
  const pick =
    others.length === 1
      ? others[0]
      : sourceProviders.find((p) => on.includes(p.id));
  if (pick) return pick;
  throw new Error(
    "No source control provider is on. Turn one on in Settings › Source control.",
  );
}
