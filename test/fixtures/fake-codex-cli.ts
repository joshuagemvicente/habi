// A fake `codex` for the auth tests: --version, and app-server with initialize, account/read,
// account/login/start (chatgpt, chatgptDeviceCode, apiKey), account/login/cancel and account/logout.
// FAKE_AUTH_FILE holds the account; FAKE_LOGIN=fail makes a ChatGPT login fail. Messages are logged to
// FAKE_LOG, one method per line, so a test can check their order.
import { appendFileSync, existsSync } from "node:fs";

const file = process.env.FAKE_AUTH_FILE!;
const args = process.argv.slice(2);
if (args[0] === "--version")
  (console.log("codex-cli 0.177.4"), process.exit(0));
if (args[0] !== "app-server") (console.error("fake codex"), process.exit(2));

const account = async () =>
  existsSync(file) ? (await Bun.file(file).json()).account : null;
const send = (m: object) => process.stdout.write(`${JSON.stringify(m)}\n`);
let initialized = false;
for await (const line of console) {
  const m = JSON.parse(line) as {
    id?: number;
    method: string;
    params?: Record<string, unknown>;
  };
  if (process.env.FAKE_LOG)
    appendFileSync(process.env.FAKE_LOG, `${m.method}\n`);
  if (m.method === "initialized") {
    initialized = true;
    continue;
  }
  if (m.method === "initialize") {
    send({ id: m.id, result: { userAgent: "fake" } });
    continue;
  }
  if (!initialized) {
    send({ id: m.id, error: { message: "not initialized" } });
    continue;
  }
  if (m.method === "account/read")
    send({
      id: m.id,
      result: { account: await account(), requiresOpenaiAuth: true },
    });
  else if (m.method === "account/logout")
    (await Bun.write(file, JSON.stringify({ account: null })),
      send({ id: m.id, result: {} }));
  else if (m.method === "account/login/cancel") send({ id: m.id, result: {} });
  else if (m.method === "account/login/start") {
    const type = m.params!.type;
    if (type === "apiKey") {
      await Bun.write(file, JSON.stringify({ account: { type: "apiKey" } }));
      send({ id: m.id, result: { type: "apiKey" } });
    } else {
      const loginId = "login-1";
      send({
        id: m.id,
        result:
          type === "chatgpt"
            ? { type, loginId, authUrl: "https://auth.openai.com/oauth?x=1" }
            : {
                type,
                loginId,
                verificationUrl: "https://auth.openai.com/device",
                userCode: "ABCD-1234",
              },
      });
      if (process.env.FAKE_LOGIN === "hang") continue; // the user never finishes: a test stops it
      const ok = process.env.FAKE_LOGIN !== "fail";
      if (ok)
        await Bun.write(
          file,
          JSON.stringify({
            account: {
              type: "chatgpt",
              email: "ann@example.com",
              planType: "plus",
            },
          }),
        );
      send({
        method: "account/login/completed",
        params: {
          loginId,
          success: ok,
          error: ok ? null : "The browser login was denied.",
        },
      });
    }
  } else send({ id: m.id, error: { message: `unknown method ${m.method}` } });
}
