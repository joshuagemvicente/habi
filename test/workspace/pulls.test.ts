import { expect, test } from "bun:test";
import {
  cafeContext,
  mergeContext,
  originContext,
  matchPulls,
  isPullUrl,
  openPullRequests,
  pullContext,
  pullReference,
} from "../../src/workspace/pulls";

test("matchPulls: by number prefix or title words", () => {
  const prs = [
    { number: 12, title: "Fix login" },
    { number: 7, title: "Add dark mode" },
  ];
  expect(matchPulls(prs, "1").map((p) => p.number)).toEqual([12]);
  expect(matchPulls(prs, "DARK").map((p) => p.number)).toEqual([7]);
  expect(matchPulls(prs, "").length).toBe(2);
});

test("openPullRequests: outside a repo it throws gh's reason", async () => {
  expect(openPullRequests("/")).rejects.toThrow();
});

test("pullReference: the number, then title, URL and branches", () => {
  const pr = {
    number: 41,
    title: "Fix login",
    url: "https://github.com/o/r/pull/41",
    headRefName: "fix-login",
    baseRefName: "main",
  };
  expect(pullReference(pr)).toBe(
    "#41 (Fix login · https://github.com/o/r/pull/41 · fix-login → main)",
  );
  expect(pullReference({ number: 7, title: "Add dark mode" })).toBe(
    "#7 (Add dark mode)",
  );
});

test("pullContext: state and checks in words; only a pull request's page is a link", () => {
  const pr = {
    number: 41,
    title: "Fix login",
    url: "https://github.com/o/r/pull/41",
    state: "OPEN",
    isDraft: true,
    baseRefName: "main",
    statusCheckRollup: [
      { conclusion: "SUCCESS" },
      { conclusion: "FAILURE" },
      { state: "PENDING" },
      { state: "SUCCESS" },
    ],
  };
  expect(pullContext(pr)).toMatchObject({
    state: "draft",
    base: "main",
    checks: "1 failed, 1 running, 2 passed",
  });
  expect(() => pullContext({ ...pr, url: "file:///etc/passwd" })).toThrow();
  expect(isPullUrl("https://github.com/o/r/pull/41/../../x")).toBe(false);
});

test("isPullUrl: each provider's own page shape, and nothing else", () => {
  expect(isPullUrl("https://gitlab.com/g/sub/r/-/merge_requests/7")).toBe(true);
  expect(isPullUrl("https://git.cafe/o/r/pulls/7")).toBe(true);
  expect(isPullUrl("https://cursor.com/codebase/o/r/pull/7")).toBe(true);
  expect(isPullUrl("https://evil.dev/codebase/o/r/pull/7")).toBe(false);
  expect(isPullUrl("https://gitlab.com/g/r/-/merge_requests/7/diffs")).toBe(
    false,
  );
  expect(isPullUrl("http://gitlab.com/g/r/-/merge_requests/7")).toBe(false);
});

test("mergeContext: a GitLab merge request, its pipeline as the checks", () => {
  const mr = {
    iid: 7,
    title: "Fix login",
    web_url: "https://gitlab.com/g/r/-/merge_requests/7",
    state: "opened",
    draft: true,
    source_branch: "fix-login",
    target_branch: "main",
    head_pipeline: { status: "failed" },
  };
  expect(mergeContext(mr)).toEqual({
    number: 7,
    title: "Fix login",
    url: mr.web_url,
    base: "main",
    state: "draft",
    checks: "1 failed",
  });
  expect(
    mergeContext({ ...mr, state: "merged", head_pipeline: null }),
  ).toMatchObject({ state: "merged", checks: "" });
});

test("cafeContext, originContext: the page address and the checks of the last commit", () => {
  const checks = [
    { status: "completed", conclusion: "success" },
    { status: "completed", conclusion: "failure" },
    { status: "in_progress", conclusion: null },
  ];
  expect(
    cafeContext(
      {
        number: 3,
        title: "Add search",
        state: "open",
        draft: false,
        sourceBranch: "search",
        targetBranch: "main",
      },
      "git@git.cafe:o/r.git",
      checks,
    ),
  ).toEqual({
    number: 3,
    title: "Add search",
    url: "https://git.cafe/o/r/pulls/3",
    base: "main",
    state: "open",
    checks: "1 failed, 1 running, 1 passed",
  });
  expect(
    originContext({
      number: "12",
      title: "Add search",
      state: "closed",
      merged: true,
      head: { ref: "search" },
      base: { ref: "main" },
      webUrl: "https://cursor.com/codebase/o/r/pull/12",
    }),
  ).toMatchObject({ number: 12, state: "merged", checks: "" });
});
