// Self-describing Antigravity CLI provider entry (SPEC-phase3 step 14).
import { installSpecs } from "../../install";
import type { ProviderDefinition } from "../../types";
import { createAntigravityAgent } from "./acp";

export { createAntigravityAgent } from "./acp";

export const antigravityProvider: ProviderDefinition = {
  id: "antigravity",
  label: "Antigravity",
  how: "Through ACP with `agy acp`, on your signed-in Antigravity CLI.",
  phase: 3,
  binary: "agy",
  supportsInstances: false,
  transports: ["acp"],
  defaultTransport: "acp",
  install: installSpecs.antigravity,
  create: (options) => createAntigravityAgent(options?.tasks),
};
