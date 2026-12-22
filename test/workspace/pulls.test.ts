import { expect, test } from "bun:test";
import {
  matchPulls,
  openPullRequests,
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
