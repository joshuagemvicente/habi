import { AGENT_BUSY } from "../../src/core/protocol";
import { testRender } from "@opentui/react/test-utils";
import { describe, expect, test } from "bun:test";
import type { AuthStatus, ProviderAuth, SignInIO } from "../../src/agents/auth";
import {
  ProviderDialog,
  type ProviderDialogProps,
} from "../../src/dialogs/ProviderDialog";

/** An in-memory agent: sign-ins succeed unless the code is "bad"; the link methods wait for the code. */
function fakeAuth(kind: "claude" | "codex") {
  const calls: string[] = [];
  let signedIn = false;
  const auth: ProviderAuth = {
    methods:
      kind === "claude"
        ? [
            {
              id: "claudeai",
              label: "Claude subscription (claude.ai)",
              kind: "link",
            },
            { id: "console", label: "Anthropic Console", kind: "link" },
          ]
        : [
            { id: "chatgpt", label: "ChatGPT (browser)", kind: "link" },
            {
              id: "chatgptDeviceCode",
              label: "ChatGPT (device code)",
              kind: "device",
            },
            { id: "apiKey", label: "API key", kind: "key" },
          ],
    status: async (): Promise<AuthStatus> => ({
      installed: true,
      version: "1.2.3",
      signedIn,
      user: signedIn ? "ann@example.com" : undefined,
    }),
    async signIn(method: string, io: SignInIO) {
      calls.push(`signIn ${method}${io.key ? ` ${io.key}` : ""}`);
      if (method === "chatgptDeviceCode")
        io.link("https://auth.openai.com/device", "ABCD-1234");
      else if (method !== "apiKey") io.link(`https://${kind}.example/login`);
      if (kind === "claude") {
        const code = await io.code!();
        if (code.trim() === "bad") throw new Error("Invalid code");
      }
      if (method === "chatgpt")
        await new Promise<void>((resolve, reject) => {
          io.signal?.addEventListener("abort", () =>
            reject(new Error("Sign-in stopped.")),
          );
          setTimeout(resolve, 5000); // long: the Esc test must stop it first, also on a loaded machine
        });
      signedIn = true;
    },
    async signOut() {
      calls.push("signOut");
      signedIn = false;
    },
  };
  return { auth, calls };
}

async function open(
  extra: Partial<ProviderDialogProps> & { auth: ProviderAuth },
) {
  const log: string[] = [];
  const props: ProviderDialogProps = {
    label: "Codex",
    enabled: true,
    onToggle: () => log.push("toggle"),
    onRestart: async () => void log.push("restart"),
    openUrl: (url) => log.push(`open ${url}`),
    onClose: () => log.push("close"),
    width: 100,
    ...extra,
  };
  const ui = await testRender(<ProviderDialog {...props} />, {
    width: 100,
    height: 30,
  });
  const frame = async () => (
    await Bun.sleep(30),
    await ui.renderOnce(),
    ui.captureCharFrame()
  );
  return { ...ui, frame, log };
}

describe("ProviderDialog (SPEC-providers step 4)", () => {
  test("shows the version, the status, the methods and on/off; o toggles, Esc closes", async () => {
    const { auth } = fakeAuth("codex");
    const ui = await open({ auth });
    const frame = await ui.frame();
    for (const text of [
      "Codex  1.2.3",
      "Not signed in",
      "on ●",
      "▸ ChatGPT (browser)",
      "ChatGPT (device code)",
      "API key …",
    ])
      expect(frame).toContain(text);
    ui.mockInput.pressKey("o");
    ui.mockInput.pressEscape();
    await ui.frame();
    expect(ui.log).toEqual(["toggle", "close"]);
    ui.renderer.destroy();
  });

  test("a device code: the link opens, the code shows; when it ends, the status says signed in and the agent restarts", async () => {
    const { auth, calls } = fakeAuth("codex");
    const ui = await open({ auth });
    await ui.frame();
    ui.mockInput.pressArrow("down");
    await ui.frame();
    ui.mockInput.pressEnter();
    const frame = await ui.frame();
    expect(calls).toEqual(["signIn chatgptDeviceCode"]);
    expect(ui.log).toContain("open https://auth.openai.com/device");
    expect(frame).toContain("User     ann@example.com");
    expect(frame).toContain("Signed in with ChatGPT (device code).");
    expect(ui.log).toContain("restart");
    ui.renderer.destroy();
  });

  test("OpenCode: lists the providers; Enter runs its own sign-in in the terminal; a failed restart says why", async () => {
    const ran: string[] = [];
    const providers = ["OpenAI"];
    const ask = async (io?: Pick<SignInIO, "terminal">) => {
      if (await io!.terminal!(["opencode"])) throw new Error("Stopped.");
    };
    let code = 130;
    const ui = await open({
      label: "OpenCode",
      auth: {
        methods: [
          { id: "login", label: "Connect a provider …", kind: "terminal" },
        ],
        status: async () => ({
          installed: true,
          signedIn: true,
          providers: [...providers],
        }),
        signIn: (_, io) => ask(io),
        signOut: ask,
      },
      terminal: async (command) => (ran.push(...command), code),
      onRestart: async () => "Could not restart OpenCode.",
    });
    expect(await ui.frame()).toContain("Uses     OpenAI");
    ui.mockInput.pressEnter();
    expect(await ui.frame()).toContain("Stopped.");
    code = 0;
    providers.push("Anthropic");
    ui.mockInput.pressEnter();
    const frame = await ui.frame();
    expect(frame).toContain("Anthropic");
    expect(frame).toContain("Could not restart OpenCode.");
    ui.mockInput.pressKey("s");
    await ui.frame();
    expect(ran).toHaveLength(3);
    ui.renderer.destroy();
  });

  test("Esc during a browser sign-in stops it and keeps the dialog open", async () => {
    const { auth } = fakeAuth("codex");
    const ui = await open({ auth });
    await ui.frame();
    ui.mockInput.pressEnter(); // ChatGPT (browser): waits until stopped
    (await Bun.sleep(1), await ui.renderOnce());
    expect(ui.captureCharFrame()).toContain(
      "Open: https://codex.example/login",
    );
    ui.mockInput.pressEscape();
    const frame = await ui.frame();
    expect(frame).toContain("Sign-in stopped.");
    expect(ui.log).not.toContain("close");
    expect(ui.log).not.toContain("restart");
    ui.renderer.destroy();
  });

  test("an API key: typed or pasted, masked, given to the agent", async () => {
    const { auth, calls } = fakeAuth("codex");
    const ui = await open({ auth });
    await ui.frame();
    ui.mockInput.pressArrow("down");
    await ui.frame();
    ui.mockInput.pressArrow("down");
    await ui.frame();
    ui.mockInput.pressEnter();
    await ui.frame();
    for (const c of "sk-") (ui.mockInput.pressKey(c), await ui.frame());
    await ui.mockInput.pasteBracketedText("secret");
    const frame = await ui.frame();
    expect(frame).toContain("API key: •••••••••");
    expect(frame).not.toContain("secret");
    ui.mockInput.pressEnter();
    await ui.frame();
    expect(calls).toEqual(["signIn apiKey sk-secret"]);
    ui.renderer.destroy();
  });

  test("Claude: the link opens, the code typed in the dialog goes to claude; a wrong code shows claude's reason", async () => {
    const { auth, calls } = fakeAuth("claude");
    const ui = await open({ auth, label: "Claude Code" });
    await ui.frame();
    ui.mockInput.pressEnter();
    expect(await ui.frame()).toContain("Code from the page:");
    await ui.mockInput.typeText("bad");
    ui.mockInput.pressEnter();
    expect(await ui.frame()).toContain("Invalid code");
    ui.mockInput.pressEnter();
    await ui.frame();
    await ui.mockInput.typeText("good");
    ui.mockInput.pressEnter();
    expect(await ui.frame()).toContain("User     ann@example.com");
    expect(calls).toEqual(["signIn claudeai", "signIn claudeai"]);
    ui.renderer.destroy();
  });

  test("Claude's API key goes to the keychain; s signs out and deletes it; a running turn asks before the restart", async () => {
    const { auth, calls } = fakeAuth("claude");
    const saved: string[] = [];
    const restarts: string[] = [];
    const ui = await open({
      auth,
      label: "Claude Code",
      onRestart: async (force) =>
        force ? void restarts.push("forced") : AGENT_BUSY,
      apiKey: {
        save: async (k) => void saved.push(k),
        remove: async () => saved.push("removed"),
        saved: async () => saved.at(-1) === "sk-ant",
      },
    });
    await ui.frame();
    ui.mockInput.pressArrow("up"); // the last row: API key …
    await ui.frame();
    ui.mockInput.pressEnter();
    await ui.frame();
    for (const c of "sk-ant") (ui.mockInput.pressKey(c), await ui.frame());
    ui.mockInput.pressEnter();
    let frame = await ui.frame();
    expect(saved).toEqual(["sk-ant"]);
    expect(frame).toContain(
      "Restart Claude Code now? Its running turn stops. y / n",
    );
    expect(frame).toContain("Uses the API key in the keychain");
    ui.mockInput.pressKey("n");
    frame = await ui.frame();
    expect(frame).toContain("uses the new sign-in after its next start");
    expect(restarts).toEqual([]);
    ui.mockInput.pressKey("s");
    frame = await ui.frame();
    expect(calls).toContain("signOut");
    expect(saved).toEqual(["sk-ant", "removed"]);
    ui.mockInput.pressKey("y");
    await ui.frame();
    expect(restarts).toEqual(["forced"]);
    ui.renderer.destroy();
  });

  test("a restart that fails shows why", async () => {
    const ui = await open({
      auth: fakeAuth("claude").auth,
      onRestart: async () => "Could not restart Codex: spawn EACCES",
    });
    await ui.frame();
    ui.mockInput.pressKey("s");
    expect(await ui.frame()).toContain("Could not restart Codex: spawn EACCES");
    ui.renderer.destroy();
  });

  test("when not installed, offers Install and Docs actions instead of sign-in methods", async () => {
    const auth: ProviderAuth = {
      methods: [
        {
          id: "claudeai",
          label: "Claude subscription (claude.ai)",
          kind: "link",
        },
      ],
      status: async (): Promise<AuthStatus> => ({
        installed: false,
        signedIn: false,
      }),
      signIn: async () => {},
      signOut: async () => {},
    };
    let installClicked = 0;
    const ui = await open({
      auth,
      label: "Claude Code",
      docsUrl: "https://code.claude.com/docs",
      onInstall: () => void installClicked++,
    });
    const frame = await ui.frame();
    expect(frame).toContain("Not installed: Claude Code's CLI");
    expect(frame).toContain("Install Claude Code…");
    expect(frame).toContain("https://code.claude.com/docs");
    expect(frame).not.toContain("Claude subscription");

    ui.mockInput.pressKey("d");
    await ui.frame();
    expect(ui.log).toContain("open https://code.claude.com/docs");

    ui.mockInput.pressEnter();
    await ui.frame();
    expect(installClicked).toBe(1);
    ui.renderer.destroy();
  });
});
