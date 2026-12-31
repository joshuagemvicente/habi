import { expect, test } from "bun:test";
import {
  remoteHost,
  remoteRepo,
  sourceFor,
  sourceProviders,
} from "../../src/workspace/source";

test("remoteHost: https, ssh and scp-style remotes", () => {
  expect(remoteHost("https://github.com/o/r.git")).toBe("github.com");
  expect(remoteHost("git@gitlab.com:group/sub/r.git")).toBe("gitlab.com");
  expect(remoteHost("ssh://git@GitLab.Example.com:2222/o/r")).toBe(
    "gitlab.example.com",
  );
  expect(remoteHost("https://user:token@git.cafe/o/r")).toBe("git.cafe");
  expect(remoteHost("/srv/git/r.git")).toBe("");
});

test("sourceFor: the host's name picks the provider, out of the ones that are on", () => {
  const all = sourceProviders.map((p) => p.id);
  expect(sourceFor("git@github.com:o/r.git").id).toBe("github");
  expect(sourceFor("https://gitlab.com/g/r.git", all).id).toBe("gitlab");
  expect(sourceFor("https://gitlab.acme.dev/g/r.git", all).id).toBe("gitlab");
  expect(sourceFor("https://git.cafe/o/r", all).id).toBe("gitcafe");
  expect(sourceFor("https://origin.cursor.com/o/r.git", all).id).toBe(
    "cursor-origin",
  );
});

test("sourceFor: a provider that is off says where to turn it on", () => {
  expect(() => sourceFor("https://gitlab.com/g/r.git", ["github"])).toThrow(
    "GitLab is off. Turn it on in Settings › Source control.",
  );
  expect(() => sourceFor("https://github.com/o/r", [])).toThrow(
    "GitHub is off",
  );
});

test("sourceFor: a host no provider knows is the one provider on beside GitHub, else GitHub", () => {
  expect(sourceFor("git@code.acme.dev:o/r.git", ["github", "gitlab"]).id).toBe(
    "gitlab",
  );
  expect(sourceFor("git@code.acme.dev:o/r.git", ["github"]).id).toBe("github");
  expect(
    sourceFor("git@code.acme.dev:o/r.git", ["github", "gitlab", "gitcafe"]).id,
  ).toBe("github");
  expect(() => sourceFor("git@code.acme.dev:o/r.git", [])).toThrow(
    "No source control provider is on",
  );
});

test("remoteRepo: the path of the remote, without .git", () => {
  expect(remoteRepo("https://github.com/o/r.git")).toBe("o/r");
  expect(remoteRepo("git@gitlab.com:group/sub/r.git")).toBe("group/sub/r");
  expect(remoteRepo("ssh://git@git.cafe:2222/o/r")).toBe("o/r");
  expect(remoteRepo("https://user:token@origin.cursor.com/o/r.git/")).toBe(
    "o/r",
  );
  expect(remoteRepo("/srv/git/r.git")).toBe("");
});
