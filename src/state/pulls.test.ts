import { expect, test } from "bun:test";
import { matchPulls, openPullRequests } from "./pulls";

test("matchPulls: by number prefix or title words", () => {
  const prs = [{ number: 12, title: "Fix login" }, { number: 7, title: "Add dark mode" }];
  expect(matchPulls(prs, "1").map((p) => p.number)).toEqual([12]);
  expect(matchPulls(prs, "DARK").map((p) => p.number)).toEqual([7]);
  expect(matchPulls(prs, "").length).toBe(2);
});

test("openPullRequests: outside a repo it throws gh's reason", async () => {
  expect(openPullRequests("/")).rejects.toThrow();
});
