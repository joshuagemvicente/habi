// Codex through the pinned codex-acp adapter (docs/SPEC-v2.md, step 2).
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { codexModes, codexSignIn } from "./acp";
import { createAcpAgent } from "./acp-agent";
import { codexAuth } from "./auth";
import type { Agent } from "./types";

export function createCodexAgent(): Agent {
  const adapter = join(dirname(createRequire(import.meta.url).resolve("@agentclientprotocol/codex-acp/package.json")), "dist/index.js");
  const codex = Bun.which("codex"); // the user's own signed-in codex; without it the adapter uses its bundled @openai/codex
  const agent = createAcpAgent({
    id: "codex",
    label: "Codex",
    // WARN: under bun is unverified for codex-acp; scripts/probe-claude.ts --codex checks it (--node to compare).
    command: [process.execPath, adapter],
    env: codex ? { CODEX_PATH: codex } : {},
    permissions: ["supervised", "auto-edits", "auto", "full"],
    planMode: false,
    modes: codexModes,
    signIn: codexSignIn,
  });
  return Object.assign(agent, { auth: codexAuth({ command: [codex ?? "codex"] }) }); // not a spread: the getters stay live
}
