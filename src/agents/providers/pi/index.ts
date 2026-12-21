// Self-describing Pi provider entry (SPEC-phase3 step 15, decisions D2 & D3).
import { installSpecs } from "../../install";
import type { ProviderDefinition } from "../../types";
import { createPiAgent } from "./acp";

export { createPiAgent } from "./acp";

export const piProvider: ProviderDefinition = {
  id: "pi",
  label: "Pi",
  how: "Through ACP with `pi-acp`, wrapping your local `pi` coding agent.",
  phase: 3,
  binary: "pi",
  supportsInstances: false,
  transports: ["acp"],
  defaultTransport: "acp",
  install: installSpecs.pi,
  create: () => createPiAgent(),
};
