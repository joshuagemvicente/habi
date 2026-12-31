import { expect, test } from "bun:test";
import {
  connectTracker,
  githubRepo,
  issueReference,
  jiraSite,
  matchIssues,
  memoryTrackers,
  openIssues,
  removeTracker,
  savedTracker,
} from "../../src/workspace/issues";

type Call = { url: string; init?: RequestInit };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

/** A host whose network is `answer`; calls holds what was asked. */
function host(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  const h = memoryTrackers(async (url, init) => {
    calls.push({ url, init });
    return answer({ url, init });
  });
  h.remote = async () => "git@github.com:o/r.git";
  return { h, calls };
}
const header = (call: Call, name: string) =>
  (call.init!.headers as Record<string, string>)[name];

test("jiraSite: a name, a host or a URL gives the https site", () => {
  expect(jiraSite("acme")).toBe("https://acme.atlassian.net");
  expect(jiraSite(" Acme.atlassian.net/ ")).toBe("https://acme.atlassian.net");
  expect(jiraSite("http://acme.atlassian.net/jira/x")).toBe(
    "https://acme.atlassian.net",
  );
  expect(() => jiraSite("")).toThrow();
  expect(() => jiraSite("a b")).toThrow();
});

test("githubRepo: only a github.com remote", () => {
  expect(githubRepo("git@github.com:o/r.git\n")).toBe("o/r");
  expect(githubRepo("https://github.com/o/r.js")).toBe("o/r.js");
  expect(githubRepo("https://gitlab.com/o/r.git")).toBeUndefined();
  expect(githubRepo("")).toBeUndefined();
});

test("connectTracker: Linear sends the bare key, and saves it once Linear names the user", async () => {
  const { h, calls } = host(() => json({ data: { viewer: { name: "Ann" } } }));
  expect(await connectTracker(h, "linear", { token: " lin_1 " })).toBe("Ann");
  expect(header(calls[0]!, "Authorization")).toBe("lin_1");
  expect(await savedTracker(h, "linear")).toEqual({ token: "lin_1" });
  expect(await removeTracker(h, "linear")).toBe(true);
  expect(await savedTracker(h, "linear")).toBeNull();
});

test("connectTracker: a refused token says so and saves nothing", async () => {
  const { h } = host(() => json({ message: "Bad credentials" }, 401));
  expect(connectTracker(h, "github", { token: "x" })).rejects.toThrow(
    "GitHub refused the token (Bad credentials).",
  );
  expect(await savedTracker(h, "github")).toBeNull();
  // Linear's errors come with 200 too.
  const linear = host(() => json({ errors: [{ message: "No access" }] }));
  expect(connectTracker(linear.h, "linear", { token: "x" })).rejects.toThrow(
    "Linear said: No access.",
  );
});

test("connectTracker: Jira needs the site and e-mail too, and uses basic auth", async () => {
  const { h, calls } = host(() => json({ displayName: "Ann B" }));
  expect(connectTracker(h, "jira", { token: "t" })).rejects.toThrow(
    "Fill in Site.",
  );
  expect(calls.length).toBe(0);
  expect(
    await connectTracker(h, "jira", {
      site: "acme",
      email: "ann@example.com",
      token: "t",
    }),
  ).toBe("Ann B");
  expect(calls[0]!.url).toBe("https://acme.atlassian.net/rest/api/3/myself");
  expect(header(calls[0]!, "Authorization")).toBe(
    `Basic ${btoa("ann@example.com:t")}`,
  );
  expect(await savedTracker(h, "jira")).toEqual({
    token: "t",
    site: "https://acme.atlassian.net",
    email: "ann@example.com",
  });
});

test("openIssues: nothing set up asks nothing", async () => {
  const { h, calls } = host(() => json({}));
  expect(await openIssues(h, "/x")).toEqual({ issues: [], errors: [] });
  expect(calls.length).toBe(0);
});

test("openIssues: each tracker's issues, without GitHub's pull requests; a failed one gives its reason", async () => {
  const { h, calls } = host(({ url }) =>
    url.includes("linear")
      ? json({
          data: {
            viewer: {
              name: "Ann",
              assignedIssues: {
                nodes: [
                  {
                    identifier: "ENG-12",
                    title: "Fix login",
                    url: "https://l/12",
                  },
                ],
              },
            },
          },
        })
      : url.endsWith("/user")
        ? json({ login: "ann" })
        : url.includes("github")
          ? json([
              { number: 3, title: "Crash", html_url: "https://g/3" },
              {
                number: 4,
                title: "A PR",
                html_url: "https://g/4",
                pull_request: {},
              },
            ])
          : url.endsWith("/myself")
            ? json({ displayName: "Ann" })
            : json({ errorMessages: ["Token expired"] }, 401),
  );
  await connectTracker(h, "linear", { token: "k" });
  await connectTracker(h, "github", { token: "k" });
  await connectTracker(h, "jira", { site: "acme", email: "a@b.c", token: "k" });
  expect(await openIssues(h, "/x")).toEqual({
    issues: [
      { id: "ENG-12", title: "Fix login", url: "https://l/12" },
      { id: "#3", title: "Crash", url: "https://g/3" },
    ],
    errors: ["Jira refused the token (Token expired)."],
  });
  expect(calls.map((c) => c.url)).toContain(
    "https://api.github.com/repos/o/r/issues?state=open&per_page=100",
  );
  const search = calls.find((c) => c.url.endsWith("/rest/api/3/search/jql"))!;
  expect(search.init!.method).toBe("POST");
  expect(JSON.parse(String(search.init!.body)).jql).toContain("currentUser()");
});

test("openIssues: a project that is not on GitHub has no GitHub issues, and that is no error", async () => {
  const { h, calls } = host(() => json({ login: "ann" }));
  await connectTracker(h, "github", { token: "k" });
  h.remote = async () => "";
  expect(await openIssues(h, "/x")).toEqual({ issues: [], errors: [] });
  expect(calls.length).toBe(1); // only the connect
});

test("openIssues: Jira's issue gets its page on the site", async () => {
  const { h } = host(({ url }) =>
    url.endsWith("/myself")
      ? json({ displayName: "Ann" })
      : json({ issues: [{ key: "PROJ-5", fields: { summary: "Ship it" } }] }),
  );
  await connectTracker(h, "jira", { site: "acme", email: "a@b.c", token: "k" });
  expect((await openIssues(h, "/x")).issues).toEqual([
    {
      id: "PROJ-5",
      title: "Ship it",
      url: "https://acme.atlassian.net/browse/PROJ-5",
    },
  ]);
});

test("a network failure names the tracker", async () => {
  const h = memoryTrackers(async () => {
    throw new Error("ECONNREFUSED");
  });
  expect(connectTracker(h, "linear", { token: "k" })).rejects.toThrow(
    "Linear did not answer. Check the network.",
  );
});

test("issueReference and matchIssues", () => {
  const issues = [
    { id: "ENG-12", title: "Fix login", url: "https://l/12" },
    { id: "#3", title: "Crash on start", url: "https://g/3" },
  ];
  expect(issueReference(issues[0]!)).toBe("ENG-12 (Fix login · https://l/12)");
  expect(matchIssues(issues, "eng").map((i) => i.id)).toEqual(["ENG-12"]);
  expect(matchIssues(issues, "CRASH").map((i) => i.id)).toEqual(["#3"]);
  expect(matchIssues(issues, "3").map((i) => i.id)).toEqual(["#3"]);
  expect(matchIssues(issues, "").length).toBe(2);
});
