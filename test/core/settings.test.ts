import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  changed,
  cleanPrefix,
  defaultSettings,
  freshBranch,
  instances,
  isEnabled,
  settingDefsFor,
  loadSettings,
  moveOldSettings,
  namingRequest,
  parseSettings,
  saveSettings,
  settingDefs,
  sourcesOn,
  withEnabled,
  withText,
} from "../../src/core/settings";

const def = (key: string) => settingDefs.find((d) => d.key === key)!;

describe("parseSettings", () => {
  test("instances (SPEC-providers step 7): kept when every field is right; a bad one is dropped whole", () => {
    const good = {
      id: "claude_work",
      enabled: true,
      agent: "claude",
      name: "Claude Work",
      configDir: "~/.claude_work",
      env: { ANTHROPIC_BASE_URL: "https://gw" },
    };
    const parsed = parseSettings({
      providers: [
        good,
        { ...good, id: "Bad Id" },
        { ...good, id: "codex" }, // a built-in id
        { ...good, id: "c2", agent: "gemini" },
        { ...good, id: "c3", name: " " },
        { ...good, id: "c4", env: { A: 1 } },
        { ...good, id: "c5", binary: 5 },
      ],
    });
    expect(parsed.providers).toEqual([good as never]);
    expect(instances(parsed).map((p) => p.id)).toEqual(["claude_work"]);
    // on/off keeps the instance's fields
    expect(withEnabled(parsed, "claude_work", false).providers).toEqual([
      { ...good, enabled: false } as never,
    ]);
    // its row in F2 › Providers comes after the built-in agents, before Default agent
    const keys = settingDefsFor(parsed)
      .filter((d) => d.section === "Providers")
      .map((d) => d.key);
    expect(keys.slice(keys.indexOf("provider-opencode"))).toContain(
      "provider-claude_work",
    );
    expect(keys.indexOf("provider-claude_work")).toBe(
      keys.indexOf("defaultAgent") - 1,
    );
  });

  test("providers: only entries with a string id and a boolean enabled; an agent with no entry is on", () => {
    const parsed = parseSettings({
      providers: [
        { id: "codex", enabled: false },
        { id: 3, enabled: true },
        { id: "x" },
        null,
      ],
    });
    expect(parsed.providers).toEqual([{ id: "codex", enabled: false }]);
    expect([isEnabled(parsed, "codex"), isEnabled(parsed, "claude")]).toEqual([
      false,
      true,
    ]);
    expect(withEnabled(parsed, "codex", true).providers).toEqual([
      { id: "codex", enabled: true },
    ]);
  });

  test("keeps valid fields", () => {
    const raw = {
      notifyApprovals: false,
      notifyTurnEnd: false,
      notifyFallback: "none" as const,
      theme: "catppuccin" as const,
      glyphs: "ascii" as const,
      density: "compact" as const,
      defaultPermission: "full" as const,
      defaultPlan: true,
      defaultAgent: "codex" as const,
      followUp: "queue" as const,
      thinking: "show" as const,
      reduceMotion: true,
      sidebarOpen: false,
      sidebarWidth: 44,
      diffWidth: 70,
      serviceGraceSeconds: 300,
      updateCheck: false,
      keybindings: { "git-diff": "ctrl+y" },
      worktreeRoot: "~/trees",
      branchNaming: "dynamic" as const,
      branchPrefix: "gem/wip",
      providers: [{ id: "codex", enabled: false }],
      sourceControl: { github: false, gitlab: true },
    };
    expect(parseSettings(raw)).toEqual(raw);
  });

  test("source control: only GitHub is on until the file says otherwise; an unknown provider is dropped", () => {
    expect(sourcesOn(defaultSettings)).toEqual(["github"]);
    const set = parseSettings({
      sourceControl: { github: false, gitlab: true, svn: true, gitcafe: "yes" },
    });
    expect(set.sourceControl).toEqual({ github: false, gitlab: true });
    expect(sourcesOn(set)).toEqual(["gitlab"]);
    // Enter on a provider's row turns it on and off, whether or not its CLI is there
    const row = settingDefs.find((d) => d.key === "source-gitlab")!;
    expect(row.section).toBe("Source control");
    const turned = changed(defaultSettings, row);
    expect(sourcesOn(turned)).toEqual(["github", "gitlab"]);
    expect(sourcesOn(changed(turned, row))).toEqual(["github"]);
    expect(row.description).toContain("Install: brew install glab");
    expect(row.description).toContain("Sign in: glab auth login");
  });

  test("serviceGraceSeconds: accepts positive finite numbers and rejects 0, negative, or non-finite values", () => {
    expect(defaultSettings.serviceGraceSeconds).toBe(60);
    expect(
      parseSettings({ serviceGraceSeconds: 120 }).serviceGraceSeconds,
    ).toBe(120);
    expect(parseSettings({ serviceGraceSeconds: 0 }).serviceGraceSeconds).toBe(
      60,
    );
    expect(
      parseSettings({ serviceGraceSeconds: -10 }).serviceGraceSeconds,
    ).toBe(60);
    expect(
      parseSettings({ serviceGraceSeconds: "60" }).serviceGraceSeconds,
    ).toBe(60);
    expect(
      parseSettings({ serviceGraceSeconds: Number.NaN }).serviceGraceSeconds,
    ).toBe(60);
    expect(
      parseSettings({ serviceGraceSeconds: Number.POSITIVE_INFINITY })
        .serviceGraceSeconds,
    ).toBe(60);
    expect(settingDefs.some((d) => d.key === "serviceGraceSeconds")).toBe(true);
    expect(
      changed(defaultSettings, def("serviceGraceSeconds"), 1)
        .serviceGraceSeconds,
    ).toBe(120);
    expect(
      changed(defaultSettings, def("serviceGraceSeconds"), -1)
        .serviceGraceSeconds,
    ).toBe(30);
  });

  test("settingDefsFor surfaces custom keybindings count and conflict status under General", () => {
    const plain = settingDefsFor(defaultSettings).find(
      (d) => d.key === "keybindings-info",
    );
    expect(plain?.kind).toBe("info");
    if (plain?.kind === "info") expect(plain.value).toBe("defaults");

    const custom = settingDefsFor({
      ...defaultSettings,
      keybindings: { "git-diff": "ctrl+y" },
    }).find((d) => d.key === "keybindings-info");
    if (custom?.kind === "info") expect(custom.value).toContain("1 custom");

    const conflict = settingDefsFor({
      ...defaultSettings,
      keybindings: { "git-diff": "ctrl+n" },
    }).find((d) => d.key === "keybindings-info");
    if (conflict?.kind === "info")
      expect(conflict.value).toContain("1 conflict");
  });

  test("keybindings: keeps non-empty string entries and drops invalid values", () => {
    const parsed = parseSettings({
      keybindings: { "git-diff": " ctrl+y ", bad: 42, empty: "   " },
    });
    expect(parsed.keybindings).toEqual({ "git-diff": "ctrl+y" });
  });

  test("a wrong type or an unknown value gets the default; extra fields are dropped", () => {
    const raw = {
      notifyApprovals: "no",
      defaultPermission: "root",
      defaultPlan: 1,
      defaultAgent: "unknown",
      extra: 5,
    };
    expect(parseSettings(raw)).toEqual(defaultSettings);
  });

  test("not an object gives the defaults", () => {
    for (const raw of [null, 3, "x", []])
      expect(parseSettings(raw)).toEqual(defaultSettings);
  });
});

describe("the settings file", () => {
  const dir = mkdtempSync(join(tmpdir(), "habi-settings-"));

  test("a missing file gives the defaults and is not created", async () => {
    const path = join(dir, "missing.json");
    expect(await loadSettings(path)).toEqual(defaultSettings);
    expect(await Bun.file(path).exists()).toBe(false);
  });

  test("invalid JSON gives the defaults and the file is left as it was", async () => {
    const path = join(dir, "bad.json");
    await Bun.write(path, "{ not json");
    expect(await loadSettings(path)).toEqual(defaultSettings);
    expect(await Bun.file(path).text()).toBe("{ not json");
  });

  test("save then load gives the same settings, in a folder that did not exist", async () => {
    const path = join(dir, "new", "folder", "settings.json");
    const settings = {
      ...defaultSettings,
      defaultPermission: "auto-edits" as const,
      defaultPlan: true,
      defaultAgent: "codex" as const,
      followUp: "queue" as const,
    };
    await saveSettings(settings, path);
    expect(await loadSettings(path)).toEqual(settings);
  });
});

describe("changed", () => {
  test("a switch flips", () => {
    expect(changed(defaultSettings, def("defaultPlan")).defaultPlan).toBe(true);
  });

  test("a choice moves both ways and wraps", () => {
    const perm = def("defaultPermission");
    expect(changed(defaultSettings, perm, 1).defaultPermission).toBe(
      "auto-edits",
    );
    expect(changed(defaultSettings, perm, -1).defaultPermission).toBe("full");
  });

  test("Default agent cycles through registered providers", () => {
    const agent = def("defaultAgent");
    expect(defaultSettings.defaultAgent).toBe("claude");
    expect(changed(defaultSettings, agent, 1).defaultAgent).toBe("codex");
    expect(changed(defaultSettings, agent, -1).defaultAgent).toBe("opencode");
  });
});

describe("Providers", () => {
  test("lists the agents as read-only rows, then the Default agent choice", () => {
    const rows = settingDefs.filter((d) => d.section === "Providers");
    expect(rows.map((d) => d.title)).toEqual([
      "Claude Code",
      "Codex",
      "Antigravity",
      "Pi",
      "Gemini CLI",
      "OpenCode",
      "Default agent",
    ]);
    expect(rows.map((d) => d.kind)).toEqual([
      "info",
      "info",
      "info",
      "info",
      "info",
      "info",
      "choice",
    ]);
  });

  test("a preview row never changes the settings, and the file cannot set it", () => {
    expect(changed(defaultSettings, def("provider-claude"))).toBe(
      defaultSettings,
    );
    expect(parseSettings({ "provider-claude": true })).toEqual(defaultSettings);
  });
});

describe("moveOldSettings", () => {
  test("moves the old file once; an existing new file is never overwritten", async () => {
    const dir = mkdtempSync(join(tmpdir(), "habi-move-"));
    const from = join(dir, "old", "settings.json");
    const to = join(dir, "new", "settings.json");
    await Bun.write(from, '{"defaultPlan":true}');
    await moveOldSettings(from, to);
    expect(await Bun.file(to).text()).toBe('{"defaultPlan":true}');
    expect(await Bun.file(from).exists()).toBe(false);
    await Bun.write(from, '{"defaultPlan":false}');
    await moveOldSettings(from, to);
    expect(await Bun.file(to).text()).toBe('{"defaultPlan":true}');
  });
});

describe("worktree branch names", () => {
  const id = "3f9a2c7d1e";

  test("static: the prefix and the start of the workspace's id; a prefix that ends in / joins without -", () => {
    expect(freshBranch(defaultSettings, id)).toBe("habi-3f9a2c");
    expect(freshBranch({ ...defaultSettings, branchPrefix: "gem" }, id)).toBe(
      "gem-3f9a2c",
    );
    expect(freshBranch({ ...defaultSettings, branchPrefix: "feat/" }, id)).toBe(
      "feat/3f9a2c",
    );
    // A value git would refuse, from a file edited by hand: the default.
    expect(freshBranch({ ...defaultSettings, branchPrefix: "a..b" }, id)).toBe(
      "habi-3f9a2c",
    );
  });

  test("a prefix is trimmed; one git cannot use is refused; empty means the default", () => {
    expect(cleanPrefix("  gem- ")).toBe("gem");
    expect(cleanPrefix("team/gem/")).toBe("team/gem/");
    expect(cleanPrefix("")).toBe("");
    for (const bad of ["-x", "a b", "a..b", "a//b", "x.lock", "refs/x", "a~b"])
      expect(cleanPrefix(bad)).toBeNull();
    expect(parseSettings({ branchPrefix: "a b" }).branchPrefix).toBe("habi");
    expect(parseSettings({ branchNaming: "ai" }).branchNaming).toBe("static");
    expect(parseSettings({ worktreeRoot: "trees" }).worktreeRoot).toBe("");
  });

  test("withText saves a valid value, turns an empty one into the default, and keeps the object for a bad one", () => {
    const prefix = def("branchPrefix") as Parameters<typeof withText>[1];
    expect(withText(defaultSettings, prefix, "gem").branchPrefix).toBe("gem");
    expect(withText(defaultSettings, prefix, "a b")).toBe(defaultSettings);
    const gem = { ...defaultSettings, branchPrefix: "gem" };
    expect(withText(gem, prefix, " ").branchPrefix).toBe("habi");
    expect(changed(defaultSettings, prefix)).toBe(defaultSettings);
  });

  test("the prefix row shows only for a static prefix", () => {
    const keys = (s: typeof defaultSettings) =>
      settingDefsFor(s)
        .filter((d) => d.section === "Worktrees")
        .map((d) => d.key);
    expect(keys(defaultSettings)).toEqual([
      "branchNaming",
      "branchPrefix",
      "worktreeRoot",
    ]);
    expect(keys({ ...defaultSettings, branchNaming: "dynamic" })).toEqual([
      "branchNaming",
      "worktreeRoot",
    ]);
  });

  test("dynamic: the agent is asked to rename only habi's own worktree that still has the proposed name", () => {
    const dynamic = { ...defaultSettings, branchNaming: "dynamic" as const };
    const mine = { id, owner: "habi", branch: "refs/heads/habi-3f9a2c" };
    expect(namingRequest(dynamic, mine)).toContain("git branch -m");
    expect(namingRequest(dynamic, mine)).toContain("habi-3f9a2c");
    expect(namingRequest(defaultSettings, mine)).toBeUndefined();
    expect(
      namingRequest(dynamic, { ...mine, branch: "refs/heads/feat/dark-mode" }),
    ).toBeUndefined(); // typed by the user, or renamed already
    expect(
      namingRequest(dynamic, { ...mine, owner: "external" }),
    ).toBeUndefined();
    expect(namingRequest(dynamic, { ...mine, branch: null })).toBeUndefined();
    expect(namingRequest(dynamic, undefined)).toBeUndefined();
  });
});
