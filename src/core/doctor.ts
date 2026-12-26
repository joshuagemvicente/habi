// Phase 3 Part C (Step 20): `habi doctor` — prints terminal info, detected features and fallbacks,
// multiplexer warnings, installed/signed-in agents, and background service state.
import type { TerminalCapabilities } from "@opentui/core";
import { providerRegistry } from "../agents/catalog";
import { findInstalledBinary } from "../agents/install";
import { probeServiceStatus } from "./service-cli";
import { servicePaths } from "./service-paths";
import { buildKeymap, keymapWarnings } from "../keys";
import { loadSettings, settingsPath } from "./settings";
import {
  colorMode,
  detectCapabilitiesFromEnv,
  hasClipboard,
  hasHyperlinks,
  hasInlineImages,
  hasKittyKeyboard,
  hasNotifications,
  hasSyncOutput,
  multiplexerWarnings,
  otherFollowUpKey,
} from "./terminal";

export type DoctorAgentStatus = {
  id: string;
  label: string;
  binary: string;
  installed: boolean;
  signedIn?: boolean;
  detail?: string;
};

export type DoctorServiceStatus = {
  running: boolean;
  pid?: number;
  socket?: string;
  detail?: string;
};

export type DoctorInput = {
  capabilities: TerminalCapabilities;
  agents: readonly DoctorAgentStatus[];
  service?: DoctorServiceStatus;
  keybindings?: Record<string, string>;
  env?: Record<string, string | undefined>;
};

const pad = (label: string) => label.padEnd(26);

/** Pure formatter for `habi doctor` so unit tests can verify output with fake capabilities and agents. */
export function formatDoctorReport(input: DoctorInput): string {
  const { capabilities: c, agents, service } = input;
  const termName = [c.terminal.name || "unknown", c.terminal.version]
    .filter(Boolean)
    .join(" ");
  const lines: string[] = [];

  lines.push("habi doctor");
  lines.push("");
  lines.push("Terminal");
  lines.push(`  ${pad("Emulator")}${termName}`);
  lines.push(`  ${pad("Multiplexer")}${c.multiplexer}`);
  lines.push(`  ${pad("Remote (SSH)")}${c.remote ? "yes" : "no"}`);

  lines.push("");
  lines.push("Features");
  const mode = colorMode(c);
  const imgProto =
    c.kitty_graphics && c.sixel
      ? "kitty, sixel"
      : c.kitty_graphics
        ? "kitty"
        : c.sixel
          ? "sixel"
          : "none";
  lines.push(
    `  ${pad("Kitty keyboard")}${hasKittyKeyboard(c) ? "supported (⌘/^Enter)" : `missing → fallback: ${otherFollowUpKey(c)} for alternate steer/queue`}`,
  );
  lines.push(
    `  ${pad("OSC 8 hyperlinks")}${hasHyperlinks(c) ? "supported (Ctrl+click)" : "missing → fallback: URLs shown as text"}`,
  );
  lines.push(
    `  ${pad("Notifications")}${hasNotifications(c) ? "supported (OSC 9/777)" : "missing → fallback: terminal bell or none (F2 › General)"}`,
  );
  lines.push(
    `  ${pad("Colour depth")}${mode === "truecolor" ? "truecolor (24-bit RGB)" : mode === "ansi256" ? "ansi256 (nearest 256 colours)" : "basic ANSI"}`,
  );
  lines.push(
    `  ${pad("Inline images")}${hasInlineImages(c) ? `supported (${imgProto})` : "missing → fallback: placeholder text, open on o"}`,
  );
  lines.push(
    `  ${pad("OSC 52 clipboard")}${hasClipboard(c) ? "supported" : "missing → no OSC 52 clipboard; select text with mouse to copy"}`,
  );
  lines.push(
    `  ${pad("Sync output")}${hasSyncOutput(c) ? "supported" : "missing → works without synchronized frames"}`,
  );

  const keymap = buildKeymap(input.keybindings);
  const warnings = [
    ...keymap.errors,
    ...keymapWarnings(keymap, c),
    ...multiplexerWarnings(c).filter((w) => !w.includes("captures")),
  ];
  if (warnings.length > 0) {
    lines.push("");
    lines.push("Warnings");
    for (const w of warnings) lines.push(`  ! ${w}`);
  }

  lines.push("");
  lines.push("Agents");
  if (agents.length === 0) {
    lines.push("  (none registered)");
  } else {
    for (const a of agents) {
      const icon = !a.installed ? "✗" : a.signedIn === false ? "○" : "✓";
      const status =
        a.detail ??
        (!a.installed
          ? "not installed"
          : a.signedIn === false
            ? "installed, not signed in"
            : "installed");
      lines.push(`  ${icon} ${pad(`${a.label} (${a.binary})`)}${status}`);
    }
  }
  lines.push(
    `  In a thread, use ${keymap.displayKeys("model")} or /model to switch agents.`,
  );

  lines.push("");
  lines.push("Service");
  if (service?.running) {
    const info = [service.pid ? `pid ${service.pid}` : "", service.socket ?? ""]
      .filter(Boolean)
      .join(", ");
    lines.push(`  ✓ running${info ? ` (${info})` : ""}`);
  } else {
    lines.push(`  ○ not running (${service?.detail ?? "in-process mode"})`);
  }

  return lines.join("\n");
}

async function probeAgents(): Promise<DoctorAgentStatus[]> {
  return Promise.all(
    providerRegistry.map(async (p): Promise<DoctorAgentStatus> => {
      const bin = findInstalledBinary(p.binary, p.install?.pathHints, {
        mutatePath: false,
      });
      if (!bin.installed) {
        return {
          id: p.id,
          label: p.label,
          binary: p.binary,
          installed: false,
          detail: "not installed",
        };
      }
      const agent = p.create();
      try {
        const auth = await agent.auth?.status();
        if (!auth)
          return {
            id: p.id,
            label: p.label,
            binary: p.binary,
            installed: true,
            detail: bin.path,
          };
        if (!auth.installed && auth.error)
          return {
            id: p.id,
            label: p.label,
            binary: p.binary,
            installed: false, // its CLI is there, a part habi needs is not (pi-acp)
            detail: auth.error,
          };
        return {
          id: p.id,
          label: p.label,
          binary: p.binary,
          installed: true,
          signedIn: auth.signedIn,
          detail: auth.signedIn
            ? [auth.method, auth.user].filter(Boolean).length
              ? `signed in (${[auth.method, auth.user].filter(Boolean).join(" · ")})`
              : "signed in"
            : auth.error
              ? `installed (${auth.error})`
              : "installed, not signed in",
        };
      } catch {
        return {
          id: p.id,
          label: p.label,
          binary: p.binary,
          installed: true,
          detail: bin.path,
        };
      } finally {
        await Promise.resolve(agent.dispose()).catch(() => {});
      }
    }),
  );
}

/** Collects terminal, agent, and service diagnostics and returns the formatted `habi doctor` report. */
export async function runDoctor(options?: {
  env?: Record<string, string | undefined>;
  checkAgents?: () => Promise<DoctorAgentStatus[]>;
  service?: DoctorServiceStatus;
  serviceName?: string;
  keybindings?: Record<string, string>;
}): Promise<string> {
  const env = options?.env ?? process.env;
  const capabilities = detectCapabilitiesFromEnv(env);
  const agents = await (options?.checkAgents ?? probeAgents)();
  const service =
    options?.service ??
    (await probeServiceStatus(servicePaths({ name: options?.serviceName })));
  const keybindings =
    options?.keybindings ??
    (await loadSettings(settingsPath)
      .then((s) => s.keybindings)
      .catch(() => ({})));
  return formatDoctorReport({
    capabilities,
    agents,
    service,
    keybindings,
    env,
  });
}
