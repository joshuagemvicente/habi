// Claude's API key (docs/SPEC-providers.md, section 2): Claude Code has no key login, so habi keeps the key in
// the OS keychain with Bun.secrets, never in a file, and gives it to Claude as ANTHROPIC_API_KEY at start.
// The issue trackers' tokens are kept the same way (workspace/issues.ts). WARN: Bun.secrets is experimental; on Linux it needs libsecret.

/** The part of Bun.secrets habi uses; tests give a Map-backed store. */
export type SecretStore = {
  get(o: { service: string; name: string }): Promise<string | null>;
  set(o: { service: string; name: string; value: string }): Promise<void>;
  delete(o: { service: string; name: string }): Promise<boolean>;
};

const SERVICE = "habi";
const name = (instance: string) => `${instance}-api-key`; // "claude-api-key" for the built-in instance

export const claudeKey = (
  store: SecretStore = Bun.secrets,
  instance = "claude",
) => ({
  get: () => store.get({ service: SERVICE, name: name(instance) }),
  set: (value: string) =>
    store.set({ service: SERVICE, name: name(instance), value: value.trim() }),
  delete: () => store.delete({ service: SERVICE, name: name(instance) }),
  saved: async () =>
    Boolean(
      await store
        .get({ service: SERVICE, name: name(instance) })
        .catch(() => null),
    ),
  /** The agent's start environment: the key as ANTHROPIC_API_KEY, or nothing (then Claude uses its sign-in). */
  env: async (): Promise<Record<string, string>> => {
    const key = await store
      .get({ service: SERVICE, name: name(instance) })
      .catch(() => null); // no keychain: no key
    return key ? { ANTHROPIC_API_KEY: key } : {};
  },
});
