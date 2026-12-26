import { basename } from "node:path";
import type { ApprovalRequest, ToolCall } from "../../src/agents/types";
import { defaultSettings, type Settings } from "../../src/core/settings";
import type {
  AppState,
  Group,
  Message,
  Project,
  Thread,
} from "../../src/state/types";

// Sample data for tests only: habi starts empty (SPEC-v1 step 2). The threads cover every transcript
// block and every thread status (DESIGN-transcript.md).

export const seedProjects: Project[] = [
  { id: "p1", name: basename(process.cwd()), path: process.cwd() },
];

const now = Date.now();
const ago = (s: number) => now - s * 1000;
const tool = (
  id: string,
  kind: ToolCall["kind"],
  title: string,
  extra: Partial<ToolCall> = {},
): Message => ({
  role: "tool",
  call: { id, kind, title, status: "done", ...extra },
});

const testOutput = [
  "bun test v1.3.14",
  "",
  "src/state/transcript.test.ts:",
  "✓ consecutive tool calls become one run",
  "✓ runs and thoughts fold by default",
  "✓ clock, timeOfDay, tail and shortenMiddle",
  "",
  "src/app.test.tsx:",
  "✓ typing a prompt shows it and streams a reply",
  "✓ hides the thread sidebar under 90 columns",
  "✓ asks for a bigger terminal under 80x24",
  "",
  " 14 pass",
  " 0 fail",
  "Ran 14 tests across 3 files. [1.39s]",
].join("\n");

const paneDiff = `--- a/src/components/Pane.tsx
+++ b/src/components/Pane.tsx
@@ -24,9 +24,10 @@ export function Pane(props: {
   return (
     <box
       {...size}
       flexShrink={size.width || size.height ? 0 : 1}
       border
-      borderStyle={focused ? "heavy" : "single"}
+      borderStyle={focused ? "heavy" : "rounded"}
       borderColor={focused ? theme.border.focused : theme.border.default}
-      title={focused ? \`> \${title}\` : title}
+      title={focused ? \`\${glyph.focus} \${title}\` : title}
+      onMouseDown={onFocus}
     >
`;

const settingsDiff = `--- a/src/settings/page.tsx
+++ b/src/settings/page.tsx
@@ -39,6 +39,7 @@ export function SettingsPage() {
   return (
     <Page>
       <Section title="Look">
+        <Toggle label="Dark mode" value={theme === "dark"} onChange={setTheme} />
       </Section>
     </Page>
   );
`;

// One edit of two files (REVIEW-acp C3; F3 shows each file).
const twoFilesDiff = `--- a/src/theme.ts
+++ b/src/theme.ts
@@ -1,1 +1,1 @@
-export const rounded = false;
+export const rounded = true;
--- a/src/glyphs.ts
+++ b/src/glyphs.ts
@@ -0,0 +1,1 @@
+export const corner = "╭";`;

const demoReply = `## What the transcript draws

Every block has its own look, so you can scan a long thread:

1. **Your prompt** has the bar on the left
2. A run of *tool calls* is one live row; \`Enter\` unfolds it
3. Command output keeps its last lines

\`\`\`ts
export function greet(name: string): string {
  // say hello
  return \`Hello, \${name}!\`;
}
\`\`\`

> Thinking, runs and output fold with \`[\`, \`]\` and Enter.

See [the design](docs/DESIGN-transcript.md) for the rest.`;

const approval: ApprovalRequest = {
  id: "a1",
  toolCallId: "e1",
  title: "edit src/settings/page.tsx",
  options: [
    { id: "allow-once", label: "Yes", kind: "allow" },
    {
      id: "allow-with-updates",
      label: "Yes, allow all edits during this session",
      kind: "allow",
    },
    { id: "reject", label: "No", kind: "reject" },
  ],
};

const base = {
  agentId: "fake",
  projectId: "p1",
  approval: null,
  unread: false,
  turnStartedAt: null,
  permission: "supervised",
  plan: false,
} as const;

/** Two groups and one ungrouped thread (spec step 6). */
export const seedGroups: Group[] = [
  { id: "g1", name: "ui", collapsed: false },
  { id: "g2", name: "auth", collapsed: false },
];

export const seedThreads: Thread[] = [
  {
    ...base,
    id: "t1",
    groupId: "g1",
    title: "design demo",
    status: "idle",
    messages: [
      { role: "user", text: "try the build once", at: ago(600) },
      {
        role: "agent",
        text: "Starting the build…",
        streaming: false,
        at: ago(598),
      },
      {
        role: "error",
        text: "the agent stopped: rate limited, try again in 20 s",
      },
      { role: "turn-end", reason: "error", ms: 3000 },
      {
        role: "user",
        text: "show me every block the transcript can draw, then tidy the Pane border",
        at: ago(300),
      },
      {
        role: "thought",
        text: "A tour, then one real edit.\nI'll read the theme files first, run the tests, and change the Pane border.",
        streaming: false,
        at: ago(299),
        ms: 3000,
      },
      { role: "agent", text: demoReply, streaming: false, at: ago(296) },
      tool("r1", "read", "src/app.tsx", { summary: "96 lines" }),
      tool("r2", "search", '"useTheme" in src/', { summary: "5 matches" }),
      tool("r3", "read", "src/theme.ts", { summary: "70 lines" }),
      tool("r4", "read", "src/hooks/useTheme.ts", { summary: "27 lines" }),
      tool("r5", "search", '"glyph" in src/', { summary: "4 matches" }),
      {
        role: "agent",
        text: "The tests pass before the change:",
        streaming: false,
        at: ago(280),
      },
      tool("x1", "execute", "bun test", {
        summary: "exit 0 · 0:02",
        output: testOutput,
      }),
      {
        role: "agent",
        text: "Now the border:",
        streaming: false,
        at: ago(270),
      },
      tool("e0", "edit", "src/components/Pane.tsx", { diff: paneDiff }),
      {
        role: "image",
        image: {
          name: "sample.png",
          source: new URL("./sample.png", import.meta.url).pathname,
          width: 64,
          height: 32,
        },
      },
      {
        role: "agent",
        text: "Done. The focused pane keeps its heavy border; the others are rounded.",
        streaming: false,
        at: ago(258),
      },
      tool("e2", "edit", "rounded corners", { diff: twoFilesDiff }),
      { role: "turn-end", reason: "end", ms: 42_000 },
    ],
  },
  {
    ...base,
    id: "t2",
    groupId: "g1",
    title: "add dark mode",
    status: "waiting",
    approval,
    turnStartedAt: ago(14),
    messages: [
      {
        role: "user",
        text: "add a dark mode toggle to the settings page and keep the choice after a restart",
        at: ago(14),
      },
      {
        role: "thought",
        text: "Two steps: a theme field in the store, then the toggle.",
        streaming: false,
        at: ago(13),
        ms: 3000,
      },
      {
        role: "agent",
        text: "I'll add the toggle in two steps:\n\n1. Add a `theme` field to the settings store\n2. Render the toggle on the settings page",
        streaming: false,
        at: ago(10),
      },
      tool("s1", "read", "src/settings/store.ts", { summary: "84 lines" }),
      tool("s2", "search", '"theme" in src/', { summary: "6 matches" }),
      tool("s3", "execute", "bun test settings", {
        summary: "exit 0 · 0:02",
        output: "✓ settings > saves the theme\n 14 pass\n 0 fail",
      }),
      tool("e1", "edit", "src/settings/page.tsx", {
        status: "pending",
        diff: settingsDiff,
      }),
    ],
  },
  {
    ...base,
    id: "t3",
    groupId: "g2",
    title: "fix login bug",
    status: "running",
    unread: true,
    turnStartedAt: ago(8),
    messages: [
      {
        role: "user",
        text: "the login form accepts an empty password, fix it",
        at: ago(8),
      },
      {
        role: "thought",
        text: "Check the validator first.",
        streaming: false,
        at: ago(7),
        ms: 1000,
      },
      tool("l1", "execute", "bun test auth", {
        status: "running",
        output:
          "src/auth/login.test.ts:\n✓ rejects a wrong password\n✕ rejects an empty password",
      }),
      {
        role: "agent",
        text: "One test fails: an empty password reaches",
        streaming: true,
        at: ago(2),
      },
    ],
  },
  {
    ...base,
    id: "t4",
    groupId: null,
    title: "bump deps",
    status: "error",
    messages: [
      { role: "user", text: "bump all dependencies", at: ago(3600) },
      tool("b1", "execute", "bun update", {
        status: "failed",
        summary: "exit 1",
        output:
          "error: network unreachable\nerror: could not reach registry.npmjs.org",
      }),
      { role: "error", text: "bun update failed: network unreachable" },
      { role: "turn-end", reason: "error", ms: 4000 },
    ],
  },
];

/** A whole app state with the sample data, for tests. */
export const sampleState = (
  settings: Settings = defaultSettings,
): AppState => ({
  projects: structuredClone(seedProjects),
  repositories: [],
  workspaces: [],
  operations: [],
  threads: structuredClone(seedThreads),
  activeThreadId: seedThreads[0]?.id ?? null,
  route: { name: "main" },
  focus: "prompt",
  settings,
  groups: structuredClone(seedGroups),
  ungroupedCollapsed: false,
  sidebarCursor: { kind: "thread", threadId: seedThreads[0]?.id ?? "" },
  sidebarTab: "all",
  sidebarShown: 10,
  sidebarFilter: null,
  sidebarMenu: null,
  queuePick: null,
  queues: {},
  capabilities: null,
});
