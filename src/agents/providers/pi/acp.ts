// Pi coding agent through community `pi-acp` adapter (SPEC-phase3 step 15, decisions D2 & D3).
// No permission modes (pi-acp modes are thinking levels) and no delegate_task MCP (pi-acp does not forward MCP servers).
import { cliOnlyAuth } from "../../auth";
import { currentBinary, installSpecs, which } from "../../install";
import { createAcpAgent } from "../../transports/acp/client";
import { piSignIn } from "../../transports/acp/map";
import type { Agent } from "../../types";

export function createPiAgent(options?: {
  command?: string[];
  piCommand?: string[];
  env?: Record<string, string>;
}): Agent {
  const command =
    options?.command ??
    (() => {
      currentBinary(installSpecs.pi!); // puts pi's folder on PATH too: pi-acp runs `pi` from there
      return [currentBinary(installSpecs.pi!, "pi-acp")];
    });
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
        command: options?.piCommand ?? ["pi"],
        env: options?.env,
      },
      extraCheck: () => Boolean(options?.command || which("pi-acp")),
      missingExtraError:
        "pi-acp not found on PATH (install with `npm install -g pi-acp`).",
      signInHint: piSignIn,
    }),
  });
}
