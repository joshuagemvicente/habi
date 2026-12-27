// Self-describing Gemini CLI provider entry (SPEC-phase3 step 16, decision D7).
import { installSpecs } from "../../install";
import type { ProviderDefinition } from "../../types";
import { createGeminiAgent } from "./acp";

export { createGeminiAgent } from "./acp";

export const geminiProvider: ProviderDefinition = {
  id: "gemini",
  label: "Gemini CLI",
  how: "Through ACP with `gemini --acp`, on your signed-in Gemini CLI. Google's successor to it is Antigravity.",
  phase: 3,
  binary: "gemini",
  supportsInstances: false,
  transports: ["acp"],
  defaultTransport: "acp",
  install: installSpecs.gemini,
  create: (options) => createGeminiAgent(options?.tasks),
};
