// Sign-in for each agent, as T3 Code does it (docs/SPEC-providers.md, sections 1 and 2). habi never reads,
// stores or sends an agent's credentials: the agent's own CLI keeps them, and success is what that CLI reports.
// No React.

export type AuthStatus = {
  installed: boolean;
  version?: string; // the CLI's own version line
  signedIn: boolean;
  user?: string; // the account's email, when the CLI tells it
  method?: string; // how it signed in, e.g. "claude.ai", "ChatGPT · plus" or "API key"
  providers?: string[]; // OpenCode: the model providers it is connected to
  error?: string; // why the status could not be read
};

/** link: the user opens a link (and, for a device code, types the code there); key: the user types an API key;
 * terminal: the agent's own CLI asks, with habi's screen put away. */
export type AuthMethod = {
  id: string;
  label: string;
  kind: "link" | "device" | "key" | "terminal";
};

export type SignInIO = {
  link: (url: string, userCode?: string) => void; // show (and open) the link; userCode for a device-code login
  code?: () => Promise<string>; // Claude: the one-time code the user copies from the browser page
  key?: string; // for a "key" method
  signal?: AbortSignal; // Esc: stop the sign-in
  terminal?: RunInTerminal; // for a "terminal" method
};

/** Gives the terminal to a command until it ends; its exit code. */
export type RunInTerminal = (
  command: string[],
  env?: Record<string, string>,
) => Promise<number>;

export type ProviderAuth = {
  methods: AuthMethod[];
  status(): Promise<AuthStatus>;
  signIn(method: string, io: SignInIO): Promise<void>; // throws a one-line reason when it fails
  signOut(io?: Pick<SignInIO, "terminal">): Promise<void>;
};

/** How to run the agent's CLI: the command (binary path, or a fake in tests) and its environment additions. */
export type Cli = { command: string[]; env?: Record<string, string> };

const env = (cli: Cli) =>
  ({ ...process.env, ...cli.env }) as Record<string, string>;
const firstLine = (text: string) => text.trim().split("\n")[0]?.trim() ?? "";

async function run(cli: Cli, args: string[]) {
  try {
    const proc = Bun.spawn([...cli.command, ...args], {
      env: env(cli),
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdout, stderr, code };
  } catch (e) {
    return { stdout: "", stderr: (e as Error).message, code: -1 }; // not installed: spawn fails
  }
}

async function version(cli: Cli): Promise<string | undefined> {
  const r = await run(cli, ["--version"]);
  return r.code === 0 ? firstLine(r.stdout) : undefined;
}

// ---------- Claude Code: `claude auth …` (T3 Code's ClaudeAuth.ts) ----------

/** A sign-in link that claude printed: https on claude.ai, claude.com or anthropic.com (as T3 Code checks). */
export function claudeSignInUrl(line: string): string | undefined {
  const text = line.trim();
  if (!text.startsWith("https://")) return undefined;
  try {
    const host = new URL(text).hostname;
    return ["claude.ai", "claude.com", "anthropic.com"].some(
      (h) => host === h || host.endsWith(`.${h}`),
    )
      ? text
      : undefined;
  } catch {
    return undefined;
  }
}

export function claudeAuth(cli: Cli): ProviderAuth {
  const auth: ProviderAuth = {
    methods: [
      {
        id: "claudeai",
        label: "Claude subscription (claude.ai)",
        kind: "link",
      },
      { id: "console", label: "Anthropic Console", kind: "link" },
      { id: "sso", label: "SSO", kind: "link" },
    ],
    async status() {
      const v = await version(cli);
      if (!v) return { installed: false, signedIn: false };
      const r = await run(cli, ["auth", "status", "--json"]);
      try {
        // WARN: only loggedIn is known (T3 Code reads only it); scripts/probe-auth.ts shows the other fields.
        const json = JSON.parse(r.stdout) as {
          loggedIn?: boolean;
          email?: string;
          authMethod?: string;
        };
        return {
          installed: true,
          version: v,
          signedIn: r.code === 0 && json.loggedIn === true,
          user: json.email,
          method: json.authMethod,
        };
      } catch {
        return {
          installed: true,
          version: v,
          signedIn: false,
          error: firstLine(r.stderr) || "claude auth status gave no JSON",
        };
      }
    },
    async signIn(method, io) {
      const proc = Bun.spawn([...cli.command, "auth", "login", `--${method}`], {
        env: env(cli),
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
      const stop = () => proc.kill();
      io.signal?.addEventListener("abort", stop);
      const stderr = new Response(proc.stderr).text();
      try {
        let sent = false;
        const decoder = new TextDecoder();
        let rest = "";
        for await (const chunk of proc.stdout) {
          rest += decoder.decode(chunk, { stream: true });
          const lines = rest.split("\n");
          rest = lines.pop()!;
          for (const line of lines) {
            const url = claudeSignInUrl(line);
            if (!url || sent) continue;
            sent = true;
            io.link(url);
            // The pasted-code flow: the page shows a code, which claude reads from its stdin, once.
            if (io.code)
              void io
                .code()
                .then(
                  (code) => (
                    proc.stdin.write(`${code.trim()}\n`),
                    proc.stdin.flush()
                  ),
                )
                .catch(stop);
          }
        }
        const code = await proc.exited;
        if (io.signal?.aborted) throw new Error("Sign-in stopped.");
        if (code !== 0)
          throw new Error(
            firstLine(await stderr) || `claude auth login ended with ${code}`,
          );
        if (!(await auth.status()).signedIn)
          throw new Error(
            "claude auth login ended, but claude says it is not signed in.",
          );
      } finally {
        io.signal?.removeEventListener("abort", stop);
      }
    },
    async signOut() {
      const r = await run(cli, ["auth", "logout"]);
      if (r.code !== 0)
        throw new Error(firstLine(r.stderr) || "claude auth logout failed");
    },
  };
  return auth;
}

// ---------- Codex: a short-lived `codex app-server` (T3 Code's CodexCliAuth.ts) ----------

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

/**
 * A `codex app-server` over stdio: one JSON object per line, JSON-RPC without the "jsonrpc" field.
 * WARN: the message shapes are read in T3 Code's source, not run by habi; scripts/probe-auth.ts checks them.
 */
async function appServer(cli: Cli) {
  const proc = Bun.spawn([...cli.command, "app-server"], {
    env: env(cli),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const pending = new Map<number, Pending>();
  const listeners = new Set<
    (method: string, params: Record<string, unknown>) => void
  >();
  let next = 1;
  const write = (message: object) => (
    proc.stdin.write(`${JSON.stringify(message)}\n`),
    proc.stdin.flush()
  );
  void (async () => {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of proc.stdout) {
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        let message: {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: { message?: string };
        };
        try {
          message = JSON.parse(line);
        } catch {
          continue; // a log line, not a message
        }
        if (message.id !== undefined && !message.method) {
          const waiting = pending.get(message.id);
          pending.delete(message.id);
          if (message.error)
            waiting?.reject(
              new Error(message.error.message ?? "codex app-server error"),
            );
          else waiting?.resolve(message.result);
        } else if (message.method)
          for (const listen of listeners)
            listen(message.method, message.params ?? {});
      }
    }
    for (const waiting of pending.values())
      waiting.reject(new Error("codex app-server ended"));
  })();
  const request = <T>(method: string, params?: object) =>
    new Promise<T>((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      write({ id, method, ...(params === undefined ? {} : { params }) });
    });
  await request("initialize", {
    clientInfo: { name: "habi", title: "habi", version: "0" },
    capabilities: { experimentalApi: true },
  });
  write({ method: "initialized" });
  return { request, listeners, close: () => proc.kill() };
}

type CodexAccount = { type?: string; email?: string; planType?: string } | null;

export function codexAuth(cli: Cli): ProviderAuth {
  const read = async (
    server: Awaited<ReturnType<typeof appServer>>,
    params: object,
  ) =>
    (await server.request<{ account?: CodexAccount }>("account/read", params))
      .account ?? null;
  const method = (account: CodexAccount) =>
    account?.type === "apiKey"
      ? "API key"
      : [
          account?.type === "chatgpt" ? "ChatGPT" : account?.type,
          account?.planType,
        ]
          .filter(Boolean)
          .join(" · ") || undefined;
  return {
    methods: [
      { id: "chatgpt", label: "ChatGPT (browser)", kind: "link" },
      {
        id: "chatgptDeviceCode",
        label: "ChatGPT (device code)",
        kind: "device",
      },
      { id: "apiKey", label: "API key", kind: "key" },
    ],
    async status() {
      const v = await version(cli);
      if (!v) return { installed: false, signedIn: false };
      let server: Awaited<ReturnType<typeof appServer>> | undefined;
      try {
        server = await appServer(cli);
        const account = await read(server, {});
        return {
          installed: true,
          version: v,
          signedIn: Boolean(account),
          user: account?.email,
          method: account ? method(account) : undefined,
        };
      } catch (e) {
        return {
          installed: true,
          version: v,
          signedIn: false,
          error: (e as Error).message,
        };
      } finally {
        server?.close();
      }
    },
    async signIn(method, io) {
      const server = await appServer(cli);
      let loginId: string | undefined;
      try {
        if (method === "apiKey") {
          if (!io.key?.trim()) throw new Error("No API key.");
          await server.request("account/login/start", {
            type: "apiKey",
            apiKey: io.key.trim(),
          });
        } else {
          let done!: (params: Record<string, unknown>) => void;
          const completed = new Promise<Record<string, unknown>>(
            (resolve) => (done = resolve),
          );
          const early: Record<string, unknown>[] = []; // a completion that comes before we know the login id
          server.listeners.add(
            (name, params) =>
              name === "account/login/completed" &&
              (loginId && params.loginId === loginId
                ? done(params)
                : early.push(params)),
          );
          const started = await server.request<{
            loginId: string;
            authUrl?: string;
            verificationUrl?: string;
            userCode?: string;
          }>("account/login/start", { type: method });
          loginId = started.loginId;
          const already = early.find((p) => p.loginId === loginId);
          if (already) done(already);
          io.link(
            (started.authUrl ?? started.verificationUrl)!,
            started.userCode,
          );
          const aborted = new Promise<never>((_, reject) =>
            io.signal?.addEventListener("abort", () =>
              reject(new Error("Sign-in stopped.")),
            ),
          );
          const result = await Promise.race([completed, aborted]);
          if (result.success !== true)
            throw new Error(String(result.error ?? "Codex sign-in failed."));
        }
        if (!(await read(server, { refreshToken: false })))
          throw new Error("Codex says it is not signed in.");
      } finally {
        // Esc: cancel the pending login and wait for Codex to take it (at most 500 ms) before the server goes.
        if (io.signal?.aborted && loginId)
          await Promise.race([
            server.request("account/login/cancel", { loginId }).catch(() => {}),
            Bun.sleep(500),
          ]);
        server.close();
      }
    },
    async signOut() {
      const server = await appServer(cli);
      try {
        await server.request("account/logout");
      } finally {
        server.close();
      }
    },
  };
}

// ---------- Antigravity CLI (`agy login --status`, `agy login`) ----------

/** An https sign-in link printed by `agy login` (accounts.google.com or antigravity.google). */
export function antigravitySignInUrl(line: string): string | undefined {
  const match = /https:\/\/\S+/.exec(line);
  if (!match) return undefined;
  try {
    const url = match[0].replace(/[).,;]+$/, "");
    const host = new URL(url).hostname;
    return ["accounts.google.com", "antigravity.google", "google.com"].some(
      (h) => host === h || host.endsWith(`.${h}`),
    )
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

export function antigravityAuth(cli: Cli): ProviderAuth {
  const auth: ProviderAuth = {
    methods: [
      { id: "browser", label: "Google account (browser)", kind: "link" },
    ],
    async status() {
      const v = await version(cli);
      if (!v) return { installed: false, signedIn: false };
      const r = await run(cli, ["login", "--status"]);
      return {
        installed: true,
        version: v,
        signedIn: r.code === 0,
        method: r.code === 0 ? "Google account" : undefined,
      };
    },
    async signIn(_method, io) {
      const proc = Bun.spawn([...cli.command, "login"], {
        env: env(cli),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const stop = () => proc.kill();
      io.signal?.addEventListener("abort", stop);
      let stderrText = "";
      const watch = async (
        stream: ReadableStream<Uint8Array>,
        isStderr: boolean,
      ) => {
        let sent = false;
        const decoder = new TextDecoder();
        let rest = "";
        for await (const chunk of stream) {
          const text = decoder.decode(chunk, { stream: true });
          if (isStderr) stderrText += text;
          rest += text;
          const lines = rest.split("\n");
          rest = lines.pop()!;
          for (const line of lines) {
            const url = antigravitySignInUrl(line);
            if (url && !sent) {
              sent = true;
              io.link(url);
            }
          }
        }
      };
      try {
        const [code] = await Promise.all([
          proc.exited,
          watch(proc.stdout, false),
          watch(proc.stderr, true),
        ]);
        if (io.signal?.aborted) throw new Error("Sign-in stopped.");
        if (code !== 0)
          throw new Error(
            firstLine(stderrText) || `agy login ended with ${code}`,
          );
        if (!(await auth.status()).signedIn)
          throw new Error(
            "agy login ended, but Antigravity says it is not signed in.",
          );
      } finally {
        io.signal?.removeEventListener("abort", stop);
      }
    },
    async signOut() {
      const r = await run(cli, ["logout"]);
      if (r.code !== 0)
        throw new Error(firstLine(r.stderr) || "agy logout failed");
    },
  };
  return auth;
}

// ---------- OpenCode v2 (`opencode auth …`): many providers, each with its own accounts and forms ----------

export function opencodeAuth(cli: Cli, signInHint: string): ProviderAuth {
  let empty = false; // the last status had no provider
  // OpenCode's own screens ask for the provider, the account and the key, so habi never sees a key.
  const ask = async (action: string, terminal?: RunInTerminal) => {
    if (!terminal) throw new Error(signInHint);
    if (empty && action !== "login")
      throw new Error("Connect a provider first.");
    const code = await terminal([...cli.command, "auth", action], cli.env);
    if (code === 130) throw new Error("Stopped. Nothing changed."); // Ctrl+C or Esc in its picker
    if (code !== 0)
      throw new Error(`opencode auth ${action} ended with ${code}.`);
  };
  return {
    methods: [
      { id: "login", label: "Connect a provider …", kind: "terminal" },
      { id: "switch", label: "Switch account …", kind: "terminal" },
    ],
    async status() {
      const v = await version(cli);
      if (!v) return { installed: false, signedIn: false };
      // --standalone: else a check leaves OpenCode's background service running.
      const r = await run(cli, [
        "auth",
        "list",
        "--format",
        "json",
        "--standalone",
      ]);
      try {
        const list = JSON.parse(r.stdout) as {
          name: string;
          connections: unknown[];
        }[];
        const providers = list.map(({ name, connections: { length } }) =>
          length > 1 ? `${name} · ${length} accounts` : name,
        );
        const n = providers.length;
        empty = n === 0;
        return {
          installed: true,
          version: v,
          signedIn: n > 0,
          providers,
          ...(n
            ? { user: `${n} provider${n > 1 ? "s" : ""} connected` }
            : { error: "no provider connected" }),
        };
      } catch {
        return {
          installed: true,
          version: v,
          signedIn: false,
          error: firstLine(r.stderr) || "opencode auth list gave no JSON",
        };
      }
    },
    signIn: (method, io) => ask(method, io.terminal),
    signOut: (io) => ask("logout", io?.terminal),
  };
}

// ---------- CLI-only auth (Pi + pi-acp, Gemini CLI): no status command, terminal sign-in ----------

export function cliOnlyAuth(options: {
  cli: Cli;
  extraCheck?: () => Promise<boolean> | boolean;
  missingExtraError?: string;
  signInHint: string;
}): ProviderAuth {
  return {
    methods: [],
    async status() {
      const v = await version(options.cli);
      if (!v) return { installed: false, signedIn: false };
      if (options.extraCheck && !(await options.extraCheck())) {
        return {
          installed: false,
          signedIn: false,
          version: v,
          error: options.missingExtraError,
        };
      }
      return {
        installed: true,
        version: v,
        signedIn: false,
        error: options.signInHint,
      };
    },
    async signIn() {
      throw new Error(options.signInHint);
    },
    async signOut() {
      throw new Error("Sign out directly in the agent's CLI.");
    },
  };
}
