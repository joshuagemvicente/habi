// Official install specs, documentation URLs, and safe command runner for coding agents / ACP harnesses.
// Covers both currently integrated providers (Claude Code, Codex) and upcoming ACP agents
// (Antigravity, OpenCode, Pi, Gemini CLI, Copilot CLI, Cursor CLI, Goose, Qwen Code, Kimi CLI, Mistral Vibe, Factory Droid).
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

export type InstallMethod = {
  readonly id: string;
  readonly label: string;
  /** Human-readable command shown to the user before confirming. */
  readonly command: string;
  /** Exact argv spawned when the user confirms installation. */
  readonly args: readonly string[];
  /** Supported NodeJS platforms; omitted means all platforms. */
  readonly platforms?: readonly NodeJS.Platform[];
  /** Prerequisite binary that should exist on PATH to run this method (e.g. "curl", "npm", "brew", "uv"). */
  readonly requires?: string;
  /** Installs only the spec's adapter: the one step left when its CLI is already there. */
  readonly adapterOnly?: boolean;
};

export type InstallSpec = {
  readonly id: string;
  readonly label: string;
  /** Primary CLI binary name checked on PATH (e.g. "claude", "codex", "agy", "opencode", "pi", "gemini"). */
  readonly binary: string;
  /** A second binary habi needs, when an ACP adapter is not part of the CLI (e.g. "pi-acp"). */
  readonly adapter?: string;
  /** How habi / ACP launches this agent (for documentation and upcoming provider setup). */
  readonly acpCommand: string;
  /** Official documentation URL. */
  readonly docsUrl: string;
  /** Direct install / download page or script URL. */
  readonly installUrl: string;
  /** ACP integration docs or adapter repository URL, when distinct from docsUrl. */
  readonly acpDocsUrl?: string;
  /** Ordered install methods (first matching available method is recommended). */
  readonly methods: readonly InstallMethod[];
  /** Common installation directories checked if the binary is not yet on PATH. */
  readonly pathHints?: readonly string[];
};

export type InstallRunOptions = {
  onOutput?: (line: string) => void;
  signal?: AbortSignal;
  env?: Record<string, string>;
};

export type InstallRunResult = {
  ok: boolean;
  code: number;
  output: string;
  aborted?: boolean;
};

export type InstallRunner = (
  method: InstallMethod,
  options?: InstallRunOptions,
) => Promise<InstallRunResult>;

export type BinaryCheck = {
  installed: boolean;
  path?: string;
  /** Set when the binary was found outside the current PATH and its directory was added for this session. */
  addedToPath?: string;
  /** The CLI is there, but this adapter it needs is not. */
  missing?: string;
};

const UNIX: readonly NodeJS.Platform[] = ["darwin", "linux"];
const MACOS: readonly NodeJS.Platform[] = ["darwin"];
const WINDOWS: readonly NodeJS.Platform[] = ["win32"];

const DEFAULT_PATH_HINTS: readonly string[] = [
  "~/.local/bin",
  "~/.bun/bin",
  "~/.npm-global/bin",
  "/opt/homebrew/bin",
  "/usr/local/bin",
];

const shell = (script: string): readonly string[] => ["bash", "-lc", script];
const sh = (script: string): readonly string[] => ["sh", "-c", script];
const ps = (script: string): readonly string[] => [
  "powershell",
  "-NoProfile",
  "-ExecutionPolicy",
  "Bypass",
  "-Command",
  script,
];

/**
 * Install catalog for all supported and upcoming coding agents / ACP harnesses.
 * Kept as pure data so new providers only reference their entry by id.
 */
export const installSpecs: Record<string, InstallSpec> = {
  claude: {
    id: "claude",
    label: "Claude Code",
    binary: "claude",
    acpCommand: "claude-agent-acp",
    docsUrl: "https://code.claude.com/docs",
    installUrl: "https://claude.ai/install.sh",
    acpDocsUrl: "https://github.com/agentclientprotocol/claude-agent-acp",
    pathHints: ["~/.local/bin", "~/.claude/local", ...DEFAULT_PATH_HINTS],
    methods: [
      {
        id: "claude-script",
        label: "Official installer (Recommended)",
        command: "curl -fsSL https://claude.ai/install.sh | bash",
        args: shell("curl -fsSL https://claude.ai/install.sh | bash"),
        platforms: UNIX,
        requires: "curl",
      },
      {
        id: "claude-brew",
        label: "Homebrew",
        command: "brew install --cask claude-code",
        args: ["brew", "install", "--cask", "claude-code"],
        platforms: UNIX,
        requires: "brew",
      },
      {
        id: "claude-npm",
        label: "npm",
        command: "npm install -g @anthropic-ai/claude-code",
        args: ["npm", "install", "-g", "@anthropic-ai/claude-code"],
        requires: "npm",
      },
      {
        id: "claude-win-ps",
        label: "Official PowerShell installer (Recommended)",
        command: "irm https://claude.ai/install.ps1 | iex",
        args: ps("irm https://claude.ai/install.ps1 | iex"),
        platforms: WINDOWS,
      },
    ],
  },

  codex: {
    id: "codex",
    label: "Codex",
    binary: "codex",
    acpCommand: "codex-acp",
    docsUrl: "https://github.com/openai/codex",
    installUrl: "https://www.npmjs.com/package/@openai/codex",
    acpDocsUrl: "https://github.com/agentclientprotocol/codex-acp",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "codex-npm",
        label: "npm (Recommended)",
        command: "npm install -g @openai/codex",
        args: ["npm", "install", "-g", "@openai/codex"],
        requires: "npm",
      },
      {
        id: "codex-brew",
        label: "Homebrew",
        command: "brew install --cask codex",
        args: ["brew", "install", "--cask", "codex"],
        platforms: MACOS,
        requires: "brew",
      },
      {
        id: "codex-script",
        label: "Shell script",
        command: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
        args: sh("curl -fsSL https://chatgpt.com/codex/install.sh | sh"),
        platforms: UNIX,
        requires: "curl",
      },
      {
        id: "codex-win-ps",
        label: "PowerShell installer",
        command: "irm https://chatgpt.com/codex/install.ps1 | iex",
        args: ps("irm https://chatgpt.com/codex/install.ps1 | iex"),
        platforms: WINDOWS,
      },
    ],
  },

  antigravity: {
    id: "antigravity",
    label: "Antigravity",
    binary: "agy",
    acpCommand: "agy acp",
    docsUrl: "https://antigravity.google/docs/cli/overview",
    installUrl: "https://antigravity.google/cli/install.sh",
    acpDocsUrl: "https://antigravity.google/docs/cli/acp",
    pathHints: ["~/.local/bin", ...DEFAULT_PATH_HINTS],
    methods: [
      {
        id: "agy-script",
        label: "Official installer (Recommended)",
        command: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        args: shell(
          "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        ),
        platforms: UNIX,
        requires: "curl",
      },
      {
        id: "agy-win-ps",
        label: "Official PowerShell installer (Recommended)",
        command: "irm https://antigravity.google/cli/install.ps1 | iex",
        args: ps("irm https://antigravity.google/cli/install.ps1 | iex"),
        platforms: WINDOWS,
      },
    ],
  },

  opencode: {
    id: "opencode",
    label: "OpenCode",
    binary: "opencode",
    acpCommand: "opencode acp",
    docsUrl: "https://opencode.ai/docs",
    installUrl: "https://opencode.ai/v2/install",
    acpDocsUrl: "https://opencode.ai/docs/cli/acp",
    pathHints: ["~/.opencode/bin", ...DEFAULT_PATH_HINTS],
    methods: [
      {
        id: "opencode-script",
        label: "Official installer (Recommended)",
        command: "curl -fsSL https://opencode.ai/v2/install | bash",
        args: shell("curl -fsSL https://opencode.ai/v2/install | bash"),
        platforms: UNIX,
        requires: "curl",
      },
      {
        id: "opencode-npm",
        label: "npm",
        command: "npm install -g @opencode/cli",
        args: ["npm", "install", "-g", "@opencode/cli"],
        requires: "npm",
      },
      {
        id: "opencode-brew",
        label: "Homebrew",
        command: "brew install anomalyco/tap/opencode-v2",
        args: ["brew", "install", "anomalyco/tap/opencode-v2"],
        platforms: UNIX,
        requires: "brew",
      },
    ],
  },

  pi: {
    id: "pi",
    label: "Pi",
    binary: "pi",
    adapter: "pi-acp", // runs `pi` from PATH; https://github.com/svkozak/pi-acp#prerequisites
    acpCommand: "pi-acp",
    docsUrl: "https://github.com/earendil-works/pi",
    installUrl: "https://pi.dev/install.sh",
    acpDocsUrl: "https://github.com/svkozak/pi-acp",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "pi-npm",
        label: "npm: pi + pi-acp adapter (Recommended)",
        command: "npm install -g @earendil-works/pi-coding-agent pi-acp",
        args: [
          "npm",
          "install",
          "-g",
          "@earendil-works/pi-coding-agent",
          "pi-acp",
        ],
        requires: "npm",
      },
      {
        id: "pi-script",
        label: "Official installer (pi only; pi-acp is the next step)",
        command: "curl -fsSL https://pi.dev/install.sh | sh",
        args: sh("curl -fsSL https://pi.dev/install.sh | sh"),
        platforms: UNIX,
        requires: "curl",
      },
      {
        id: "pi-adapter-npm",
        label: "npm: pi-acp adapter (Pi is already installed)",
        command: "npm install -g pi-acp",
        args: ["npm", "install", "-g", "pi-acp"],
        requires: "npm",
        adapterOnly: true,
      },
      {
        id: "pi-win-ps",
        label:
          "Official PowerShell installer (pi only; pi-acp is the next step)",
        command: "irm https://pi.dev/install.ps1 | iex",
        args: ps("irm https://pi.dev/install.ps1 | iex"),
        platforms: WINDOWS,
      },
    ],
  },

  gemini: {
    id: "gemini",
    label: "Gemini CLI",
    binary: "gemini",
    acpCommand: "gemini --acp",
    docsUrl: "https://geminicli.com/docs",
    installUrl: "https://www.npmjs.com/package/@google/gemini-cli",
    acpDocsUrl: "https://github.com/google-gemini/gemini-cli",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "gemini-npm",
        label: "npm (Recommended)",
        command: "npm install -g @google/gemini-cli",
        args: ["npm", "install", "-g", "@google/gemini-cli"],
        requires: "npm",
      },
      {
        id: "gemini-brew",
        label: "Homebrew",
        command: "brew install gemini-cli",
        args: ["brew", "install", "gemini-cli"],
        platforms: UNIX,
        requires: "brew",
      },
    ],
  },

  // Additional ACP-compatible harnesses ready for future provider registration.
  copilot: {
    id: "copilot",
    label: "GitHub Copilot CLI",
    binary: "copilot",
    acpCommand: "copilot --acp --stdio",
    docsUrl: "https://github.com/features/copilot/cli",
    installUrl: "https://www.npmjs.com/package/@github/copilot",
    acpDocsUrl:
      "https://docs.github.com/en/copilot/how-tos/use-copilot-agents/use-copilot-cli",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "copilot-npm",
        label: "npm (Recommended)",
        command: "npm install -g @github/copilot",
        args: ["npm", "install", "-g", "@github/copilot"],
        requires: "npm",
      },
      {
        id: "copilot-brew",
        label: "Homebrew",
        command: "brew install copilot-cli",
        args: ["brew", "install", "copilot-cli"],
        platforms: UNIX,
        requires: "brew",
      },
    ],
  },

  cursor: {
    id: "cursor",
    label: "Cursor CLI",
    binary: "cursor-agent",
    acpCommand: "cursor-agent acp",
    docsUrl: "https://cursor.com/docs/cli/overview",
    installUrl: "https://cursor.com/install",
    acpDocsUrl: "https://cursor.com/docs/cli/acp",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "cursor-script",
        label: "Official installer (Recommended)",
        command: "curl -fsS https://cursor.com/install | bash",
        args: shell("curl -fsS https://cursor.com/install | bash"),
        platforms: UNIX,
        requires: "curl",
      },
    ],
  },

  goose: {
    id: "goose",
    label: "Goose",
    binary: "goose",
    acpCommand: "goose acp",
    docsUrl: "https://block.github.io/goose",
    installUrl:
      "https://block.github.io/goose/docs/getting-started/installation",
    acpDocsUrl: "https://github.com/block/goose",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "goose-script",
        label: "Official installer (Recommended)",
        command:
          "curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | bash",
        args: shell(
          "curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | bash",
        ),
        platforms: UNIX,
        requires: "curl",
      },
      {
        id: "goose-brew",
        label: "Homebrew",
        command: "brew install block-goose-cli",
        args: ["brew", "install", "block-goose-cli"],
        platforms: UNIX,
        requires: "brew",
      },
    ],
  },

  qwen: {
    id: "qwen",
    label: "Qwen Code",
    binary: "qwen",
    acpCommand: "qwen --acp",
    docsUrl: "https://github.com/QwenLM/qwen-code",
    installUrl: "https://www.npmjs.com/package/@qwen-code/qwen-code",
    acpDocsUrl: "https://github.com/QwenLM/qwen-code",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "qwen-npm",
        label: "npm (Recommended)",
        command: "npm install -g @qwen-code/qwen-code",
        args: ["npm", "install", "-g", "@qwen-code/qwen-code"],
        requires: "npm",
      },
    ],
  },

  kimi: {
    id: "kimi",
    label: "Kimi CLI",
    binary: "kimi",
    acpCommand: "kimi acp",
    docsUrl: "https://github.com/MoonshotAI/kimi-cli",
    installUrl: "https://github.com/MoonshotAI/kimi-cli",
    acpDocsUrl: "https://github.com/MoonshotAI/kimi-cli",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "kimi-uv",
        label: "uv (Recommended)",
        command: "uv tool install kimi-cli",
        args: ["uv", "tool", "install", "kimi-cli"],
        requires: "uv",
      },
    ],
  },

  vibe: {
    id: "vibe",
    label: "Mistral Vibe",
    binary: "vibe-acp",
    acpCommand: "vibe-acp",
    docsUrl: "https://github.com/mistralai/mistral-vibe",
    installUrl: "https://github.com/mistralai/mistral-vibe",
    acpDocsUrl: "https://github.com/mistralai/mistral-vibe",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "vibe-uv",
        label: "uv (Recommended)",
        command: "uv tool install mistral-vibe",
        args: ["uv", "tool", "install", "mistral-vibe"],
        requires: "uv",
      },
    ],
  },

  droid: {
    id: "droid",
    label: "Factory Droid",
    binary: "droid",
    acpCommand: "droid acp",
    docsUrl: "https://docs.factory.ai/cli",
    installUrl: "https://app.factory.ai/cli",
    acpDocsUrl: "https://docs.factory.ai/cli",
    pathHints: DEFAULT_PATH_HINTS,
    methods: [
      {
        id: "droid-script",
        label: "Official installer (Recommended)",
        command: "curl -fsSL https://app.factory.ai/cli | sh",
        args: sh("curl -fsSL https://app.factory.ai/cli | sh"),
        platforms: UNIX,
        requires: "curl",
      },
    ],
  },
};

/** ACP Registry index URL (for future automatic discovery / metadata sync). */
export const ACP_REGISTRY_URL =
  "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

export const allInstallSpecs: readonly InstallSpec[] =
  Object.values(installSpecs);

export const findInstallSpec = (id: string): InstallSpec | undefined =>
  installSpecs[id];

/** Bun.which with the PATH of now: by itself it keeps the PATH the process started with, so an install stays unseen. */
export const which = (binary: string) =>
  Bun.which(binary, { PATH: process.env.PATH });

const expandHomeDir = (p: string) =>
  p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;

/**
 * Returns the install methods compatible with the current platform whose prerequisite tool is on PATH.
 * If none of the prerequisite tools exist (e.g. a minimal container), falls back to all platform-compatible methods
 * so the user can still see the official command and docs link.
 */
export function availableInstallMethods(
  spec: InstallSpec,
  platform: NodeJS.Platform = process.platform,
  find: (bin: string) => string | null = which,
  exists: (path: string) => boolean = existsSync,
): readonly InstallMethod[] {
  const adapterOnly = Boolean(
    checkInstall(spec, { which: find, exists, mutatePath: false }).missing,
  );
  const forPlatform = spec.methods.filter(
    (m) =>
      Boolean(m.adapterOnly) === adapterOnly &&
      (!m.platforms || m.platforms.includes(platform)),
  );
  const runnable = forPlatform.filter(
    (m) => !m.requires || Boolean(find(m.requires)),
  );
  return runnable.length > 0 ? runnable : forPlatform;
}

/**
 * Locates a newly installed binary on PATH or in common installer directories (such as ~/.local/bin).
 * When found in a hint directory not yet on process.env.PATH, adds that directory at its end for the current process
 * so auth.status() and ACP adapters pick it up immediately without restarting habi.
 */
export function findInstalledBinary(
  binary: string,
  pathHints: readonly string[] = DEFAULT_PATH_HINTS,
  options: {
    which?: (bin: string) => string | null;
    exists?: (path: string) => boolean;
    mutatePath?: boolean;
  } = {},
): BinaryCheck {
  const exists = options.exists ?? existsSync;
  const direct = (options.which ?? which)(binary);
  if (direct) return { installed: true, path: direct };

  const seen = new Set<string>();
  const candidates = [...pathHints, ...DEFAULT_PATH_HINTS];
  for (const hint of candidates) {
    const dir = expandHomeDir(hint);
    if (seen.has(dir)) continue;
    seen.add(dir);
    const full = join(dir, binary);
    if (!exists(full)) continue;
    if (options.mutatePath !== false) {
      const current = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
      if (!current.includes(dir))
        process.env.PATH = [...current, dir].join(delimiter);
    }
    return { installed: true, path: full, addedToPath: dirname(full) };
  }
  return { installed: false };
}

/** The path of a spec's CLI (or its adapter) as of now; its bare name when it is not installed, for the error text. */
export const currentBinary = (spec: InstallSpec, binary = spec.binary) =>
  findInstalledBinary(binary, spec.pathHints).path ?? binary;

/** Whether habi can run the agent: its CLI and, when it needs one, its adapter are both installed. */
export function checkInstall(
  spec: InstallSpec,
  options?: Parameters<typeof findInstalledBinary>[2],
): BinaryCheck {
  const cli = findInstalledBinary(spec.binary, spec.pathHints, options);
  if (!cli.installed || !spec.adapter) return cli;
  const adapter = findInstalledBinary(spec.adapter, spec.pathHints, options);
  if (!adapter.installed)
    return { installed: false, path: cli.path, missing: spec.adapter };
  return adapter.addedToPath
    ? { ...cli, addedToPath: cli.addedToPath ?? adapter.addedToPath }
    : cli;
}

/** Runs an install method as a child process, streaming stdout and stderr lines to `onOutput`. */
export const runInstall: InstallRunner = async (method, options = {}) => {
  const { onOutput, signal, env } = options;
  if (signal?.aborted)
    return { ok: false, code: -1, output: "Install cancelled.", aborted: true };

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([...method.args], {
      env: { ...process.env, ...env } as Record<string, string>,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (e) {
    const msg = (e as Error).message || `Failed to start ${method.args[0]}`;
    onOutput?.(msg);
    return { ok: false, code: -1, output: msg };
  }

  const lines: string[] = [];
  const push = (line: string) => {
    const cleaned = line.replace(/\r$/, "");
    if (!cleaned) return;
    lines.push(cleaned);
    onOutput?.(cleaned);
  };

  const stop = () => {
    try {
      proc.kill();
    } catch {
      // already exited
    }
  };
  signal?.addEventListener("abort", stop);

  const drain = async (
    stream: ReadableStream<Uint8Array> | number | undefined,
  ) => {
    if (!stream || typeof stream === "number") return;
    const decoder = new TextDecoder();
    let rest = "";
    try {
      for await (const chunk of stream) {
        rest += decoder.decode(chunk, { stream: true });
        const parts = rest.split("\n");
        rest = parts.pop()!;
        for (const part of parts) push(part);
      }
      if (rest.trim()) push(rest);
    } catch {
      // stream closed on kill
    }
  };

  try {
    const [code] = await Promise.all([
      proc.exited,
      drain(proc.stdout),
      drain(proc.stderr),
    ]);
    const aborted = Boolean(signal?.aborted);
    return {
      ok: !aborted && code === 0,
      code,
      output: lines.join("\n"),
      aborted,
    };
  } finally {
    signal?.removeEventListener("abort", stop);
  }
};
