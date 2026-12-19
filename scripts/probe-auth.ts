// docs/SPEC-providers.md step 1: read each agent's sign-in status the way likha does (src/agents/auth.ts).
// The user runs this, not Claude. It signs nobody in or out and sends no prompt, so it costs nothing.
// It prints the raw `claude auth status --json` too, so the spec can name its fields. Your email shows in
// it: do not paste the output anywhere public.
//
//   bun scripts/probe-auth.ts
import { claudeAuth, codexAuth } from "../src/agents/auth";

const claude = Bun.which("claude");
const codex = Bun.which("codex");
console.log("claude:", claude ?? "not on PATH");
if (claude) {
  const raw = Bun.spawnSync([claude, "auth", "status", "--json"]);
  console.log("  raw auth status --json:", raw.stdout.toString().trim() || raw.stderr.toString().trim());
  console.log("  likha reads:", await claudeAuth({ command: [claude] }).status());
}
console.log("codex:", codex ?? "not on PATH");
if (codex) console.log("  likha reads (codex app-server account/read):", await codexAuth({ command: [codex] }).status());
