// Pi coding agent through community `pi-acp` adapter (SPEC-phase3 step 15, decisions D2 & D3).
// No permission modes (pi-acp modes are thinking levels) and no delegate_task MCP (pi-acp does not forward MCP servers).
import { cliOnlyAuth } from "../../auth";
import { which } from "../../install";
import { createAcpAgent } from "../../transports/acp/client";
import { piSignIn } from "../../transports/acp/map";
import type { Agent } from "../../types";

export function createPiAgent(options?: {
  command?: string[];
  piCommand?: string[];
  env?: Record<string, string>;
}): Agent {
  const acpBin = options?.command ? undefined : Bun.which("pi-acp");
  const piBin = options?.piCommand ? undefined : Bun.which("pi");
  const command = options?.command ?? [acpBin ?? "pi-acp"];
  const agent = createAcpAgent({
    id: "pi",
    label: "Pi",
    command,
    env: options?.env,
    permissions: [],
    planMode: false,
    modes: null, // D3: never send session/set_mode; pi-acp modes are thinking levels
    signIn: piSignIn,
  });
  return Object.assign(agent, {
    auth: cliOnlyAuth({
      cli: {
        command: options?.piCommand ?? [piBin ?? "pi"],
        env: options?.env,
      },
      extraCheck: () => Boolean(options?.command || which("pi-acp")),
      missingExtraError:
        "pi-acp not found on PATH (install with `npm install -g pi-acp`).",
      signInHint: piSignIn,
    }),
  });
}
