import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claudeAuth,
  claudeSignInUrl,
  codexAuth,
  opencodeAuth,
  type Cli,
} from "../../src/agents/auth";

const fixture = (name: string) => join(import.meta.dir, "..", "fixtures", name);
const temp = () => mkdtempSync(join(tmpdir(), "habi-auth-"));
const cli = (
  name: string,
  env: Record<string, string> = {},
): Cli & { file: string } => {
  const file = join(temp(), "auth.json");
  return {
    command: [process.execPath, fixture(name)],
    env: { FAKE_AUTH_FILE: file, ...env },
    file,
  };
};

test("claudeSignInUrl: only https links on Claude's hosts", () => {
  expect(claudeSignInUrl("  https://claude.ai/oauth?x=1 ")).toBe(
    "https://claude.ai/oauth?x=1",
  );
  expect(claudeSignInUrl("https://console.anthropic.com/x")).toBe(
    "https://console.anthropic.com/x",
  );
  for (const line of [
    "http://claude.ai/x",
    "https://claude.ai.evil.com/x",
    "visit https://claude.ai/x",
    "https://evil.com",
  ])
    expect(claudeSignInUrl(line)).toBeUndefined();
});

describe("OpenCode", () => {
  // Answers `--version` and `auth list …` as OpenCode v2 does; `list` is what the second prints.
  const fake = (list: string): Cli => ({
    command: [
      process.execPath,
      "-e",
      `const a = process.argv.join(" ");
       if (a.includes("--version")) console.log("opencode v2.6.6");
       else if (a.includes("auth list --format json --standalone")) console.log(process.env.LIST);`,
      "--",
    ],
    env: { LIST: list },
  });

  test("status lists the connected providers, with the number of accounts", async () => {
    const list = [
      { id: "opencode-go", name: "OpenCode Go", connections: [{}, {}] },
      { id: "openai", name: "OpenAI", connections: [{}] },
    ];
    expect(
      await opencodeAuth(fake(JSON.stringify(list)), "hint").status(),
    ).toEqual({
      installed: true,
      version: "opencode v2.6.6",
      signedIn: true,
      providers: ["OpenCode Go · 2 accounts", "OpenAI"],
      user: "2 providers connected",
    });
    const none = opencodeAuth(fake("[]"), "hint");
    expect(await none.status()).toMatchObject({
      signedIn: false,
      error: "no provider connected",
    });
    const terminal = async () => 0;
    expect(none.signOut({ terminal })).rejects.toThrow("Connect a provider");
    await none.signIn("login", { link: () => {}, terminal });
    expect(await opencodeAuth(fake("oops"), "hint").status()).toMatchObject({
      installed: true,
      signedIn: false,
      error: "opencode auth list gave no JSON",
    });
  });

  test("sign-in, switch and sign-out run OpenCode's own commands; a stop or a failure is an error", async () => {
    const ran: string[] = [];
    let code = 0;
    const terminal = async (command: string[]) => (
      ran.push(command.join(" ")),
      code
    );
    const auth = opencodeAuth({ command: ["opencode"] }, "hint");
    const link = () => {};
    await auth.signIn("login", { link, terminal });
    await auth.signIn("switch", { link, terminal });
    await auth.signOut({ terminal });
    expect(ran).toEqual([
      "opencode auth login",
      "opencode auth switch",
      "opencode auth logout",
    ]);
    code = 130;
    expect(auth.signIn("login", { link, terminal })).rejects.toThrow("Stopped");
    code = 1;
    expect(auth.signOut({ terminal })).rejects.toThrow("ended with 1");
  });
});

describe("Claude Code", () => {
  test("not installed: a command that cannot start", async () => {
    expect(
      await claudeAuth({ command: [join(temp(), "no-claude")] }).status(),
    ).toEqual({ installed: false, signedIn: false });
  });

  test("status, then sign in with the pasted code, then sign out", async () => {
    const c = cli("fake-claude-cli.ts");
    const auth = claudeAuth(c);
    expect(await auth.status()).toEqual({
      installed: true,
      version: "2.1.300 (Claude Code)",
      signedIn: false,
      user: undefined,
      method: undefined,
    });
    const links: string[] = [];
    await auth.signIn("console", {
      link: (url) => links.push(url),
      code: async () => " good ",
    });
    expect(links).toEqual(["https://claude.ai/oauth/authorize?method=console"]); // the evil.example.com line is skipped
    expect(await auth.status()).toMatchObject({
      signedIn: true,
      user: "ann@example.com",
      method: "console",
    });
    await auth.signOut();
    expect((await auth.status()).signedIn).toBe(false);
  });

  test("a wrong code fails with claude's reason; Esc stops a sign-in", async () => {
    const auth = claudeAuth(cli("fake-claude-cli.ts"));
    expect(
      auth.signIn("claudeai", { link: () => {}, code: async () => "bad" }),
    ).rejects.toThrow("Invalid code");
    const stop = new AbortController();
    const signing = auth.signIn("claudeai", {
      link: () => stop.abort(),
      signal: stop.signal,
    }); // no code: the user presses Esc
    expect(signing).rejects.toThrow("Sign-in stopped.");
  });
});

describe("Codex", () => {
  test("status: signed out, then each method signs in; sign out", async () => {
    const log = join(temp(), "log");
    const c = cli("fake-codex-cli.ts", { FAKE_LOG: log });
    const auth = codexAuth(c);
    expect(await auth.status()).toEqual({
      installed: true,
      version: "codex-cli 0.177.4",
      signedIn: false,
      user: undefined,
      method: undefined,
    });
    const seen: string[] = [];
    await auth.signIn("chatgpt", {
      link: (url, code) => seen.push(`${url} ${code ?? ""}`.trim()),
    });
    expect(await auth.status()).toMatchObject({
      signedIn: true,
      user: "ann@example.com",
      method: "ChatGPT · plus",
    });
    await auth.signOut();
    await auth.signIn("chatgptDeviceCode", {
      link: (url, code) => seen.push(`${url} ${code ?? ""}`.trim()),
    });
    expect(seen).toEqual([
      "https://auth.openai.com/oauth?x=1",
      "https://auth.openai.com/device ABCD-1234",
    ]);
    await auth.signOut();
    await auth.signIn("apiKey", { link: () => {}, key: " sk-test " });
    expect(await auth.status()).toMatchObject({
      signedIn: true,
      method: "API key",
    });
    // initialize, then initialized, before any account call (as T3 Code's test asserts)
    expect(readFileSync(log, "utf8").split("\n").slice(0, 3)).toEqual([
      "initialize",
      "initialized",
      "account/read",
    ]);
  });

  test("a failed browser login gives Codex's reason; Esc cancels a pending login", async () => {
    expect(
      codexAuth(cli("fake-codex-cli.ts", { FAKE_LOGIN: "fail" })).signIn(
        "chatgpt",
        { link: () => {} },
      ),
    ).rejects.toThrow("The browser login was denied.");
    const log = join(temp(), "log");
    const stop = new AbortController();
    const auth = codexAuth(
      cli("fake-codex-cli.ts", { FAKE_LOGIN: "hang", FAKE_LOG: log }),
    );
    await expect(
      auth.signIn("chatgpt", {
        link: () => setTimeout(() => stop.abort(), 20),
        signal: stop.signal,
      }),
    ).rejects.toThrow("Sign-in stopped.");
    await Bun.sleep(50);
    expect(readFileSync(log, "utf8")).toContain("account/login/cancel");
  });

  test("an API key login needs a key", async () => {
    expect(
      codexAuth(cli("fake-codex-cli.ts")).signIn("apiKey", { link: () => {} }),
    ).rejects.toThrow("No API key.");
  });
});
