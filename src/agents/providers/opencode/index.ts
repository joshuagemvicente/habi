// Self-describing OpenCode provider entry.
import { installSpecs } from "../../install";
import type { ProviderDefinition } from "../../types";
import { createOpencodeAgent } from "./acp";

export { createOpencodeAgent } from "./acp";

export const opencodeProvider: ProviderDefinition = {
  id: "opencode",
  label: "OpenCode",
  how: "Through ACP with `opencode acp`, which runs a private opencode server.",
  phase: 4,
  binary: "opencode",
  supportsInstances: false,
  transports: ["acp"],
  defaultTransport: "acp",
  install: installSpecs.opencode,
  create: (options) => createOpencodeAgent(options?.tasks),
};
