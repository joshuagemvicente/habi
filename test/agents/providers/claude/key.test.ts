import { expect, test } from "bun:test";
import {
  claudeKey,
  type SecretStore,
} from "../../../../src/agents/providers/claude/key";

export function memoryStore(): SecretStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get: async (o) => map.get(`${o.service}/${o.name}`) ?? null,
    set: async (o) => void map.set(`${o.service}/${o.name}`, o.value),
    delete: async (o) => map.delete(`${o.service}/${o.name}`),
  };
}

test("the key is saved under habi/<instance>-api-key, trimmed, and becomes ANTHROPIC_API_KEY", async () => {
  const store = memoryStore();
  const key = claudeKey(store);
  expect(await key.env()).toEqual({});
  await key.set("  sk-ant-1 ");
  expect([...store.map]).toEqual([["habi/claude-api-key", "sk-ant-1"]]);
  expect(await key.env()).toEqual({ ANTHROPIC_API_KEY: "sk-ant-1" });
  await claudeKey(store, "claude_personal").set("sk-2");
  expect(store.map.get("habi/claude_personal-api-key")).toBe("sk-2");
  expect(await key.delete()).toBe(true);
  expect(await key.env()).toEqual({});
});

test("a keychain that fails gives no key, not an error", async () => {
  const broken = {
    ...memoryStore(),
    get: async () => Promise.reject(new Error("no libsecret")),
  };
  expect(await claudeKey(broken).env()).toEqual({});
});
