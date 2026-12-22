// A fake `claude` for the auth tests: --version, auth status --json, auth login --<method>, auth logout.
// FAKE_AUTH_FILE (else <CLAUDE_CONFIG_DIR>/fake-auth.json) holds the state ({"loggedIn":true,...}); the login accepts the code "good".
import { existsSync } from "node:fs";

const file =
  process.env.FAKE_AUTH_FILE ??
  `${process.env.CLAUDE_CONFIG_DIR}/fake-auth.json`; // an instance: its config folder
const args = process.argv.slice(2);
const state = existsSync(file)
  ? await Bun.file(file).json()
  : { loggedIn: false };

if (args[0] === "--version") console.log("2.1.300 (Claude Code)");
else if (args.join(" ") === "auth status --json")
  console.log(JSON.stringify(state));
else if (args[0] === "auth" && args[1] === "login") {
  const method = args[2]!.slice(2);
  console.log("Opening the browser. If it does not open, visit:");
  console.log("https://evil.example.com/not-this-one"); // not a Claude host: ignored
  console.log(`https://claude.ai/oauth/authorize?method=${method}`);
  console.log("Paste code here:");
  for await (const line of console) {
    if (line.trim() !== "good")
      (console.error("Invalid code"), process.exit(1));
    await Bun.write(
      file,
      JSON.stringify({
        loggedIn: true,
        authMethod: method,
        email: "ann@example.com",
      }),
    );
    process.exit(0);
  }
  process.exit(1); // stdin closed: stopped
} else if (args.join(" ") === "auth logout")
  await Bun.write(file, JSON.stringify({ loggedIn: false }));
else (console.error(`fake claude: ${args.join(" ")}`), process.exit(2));
