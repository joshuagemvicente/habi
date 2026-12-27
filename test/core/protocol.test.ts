// Unit tests for the Phase 3 background service protocol (src/core/protocol.ts).
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_IDLE_GRACE_SECONDS,
  DEFAULT_RING_MAX_BYTES,
  DEFAULT_RING_MAX_EVENTS,
  PROTOCOL_VERSION,
  decodeFrame,
  decideResume,
  encodeFrame,
  isDomainAction,
  isUiAction,
  messageFrames,
  toDomainState,
  type ClientFrame,
  type DomainAction,
  type SequencedEvent,
  type ServiceFrame,
} from "../../src/core/protocol";
import { defaultSettings } from "../../src/core/settings";
import type { Action, Message } from "../../src/state/types";
import { sampleState } from "../fixtures/sample";

const makeEvent = (seq: number): SequencedEvent => ({
  seq,
  action: { type: "thread-rename", threadId: "t1", title: `title-${seq}` },
});

const makeRange = (from: number, to: number): SequencedEvent[] => {
  const out: SequencedEvent[] = [];
  for (let s = from; s <= to; s++) out.push(makeEvent(s));
  return out;
};

describe("protocol constants", () => {
  test("exports version 1 and confirmed ring/grace defaults", () => {
    expect(PROTOCOL_VERSION).toBe(6);
    expect(DEFAULT_RING_MAX_EVENTS).toBe(128);
    expect(DEFAULT_RING_MAX_BYTES).toBe(1024 * 1024);
    expect(DEFAULT_IDLE_GRACE_SECONDS).toBe(60);
  });
});

describe("action and state classification", () => {
  const uiActions: Action[] = [
    { type: "route", route: { name: "main" } },
    { type: "focus", pane: "prompt" },
    { type: "focus-cycle", dir: 1 },
    { type: "thread-select", threadId: "t1" },
    { type: "sidebar-move", dir: 1 },
    { type: "sidebar-cursor", cursor: { kind: "group", groupId: null } },
    { type: "filter", text: "abc" },
    { type: "sidebar-tab" },
    { type: "sidebar-more" },
    { type: "sidebar-menu", at: { x: 1, y: 2 } },
    { type: "queue-pick", index: 0 },
  ];

  const domainActions: DomainAction[] = [
    {
      type: "project-add",
      project: { id: "p1", name: "habi", path: "/tmp/habi" },
    },
    { type: "thread-create", id: "t1", projectId: "p1", agentId: "claude" },
    { type: "group-create", id: "g1", name: "Work" },
    { type: "group-rename", groupId: "g1", name: "Renamed" },
    { type: "group-delete", groupId: "g1" },
    { type: "group-toggle", groupId: "g1" },
    { type: "thread-move", threadId: "t1", groupId: "g1" },
    { type: "thread-rename", threadId: "t1", title: "New" },
    { type: "thread-delete", threadId: "t1" },
    { type: "permission-cycle", threadId: "t1" },
    { type: "plan-toggle", threadId: "t1" },
    {
      type: "thread-agent",
      threadId: "t1",
      agentId: "codex",
      from: "Claude",
      to: "Codex",
    },
    { type: "handoff-sent", threadId: "t1" },
    { type: "thread-pin", threadId: "t1" },
    { type: "thread-model", threadId: "t1", model: "sonnet" },
    { type: "thread-effort", threadId: "t1", effort: "high" },
    { type: "user-message", threadId: "t1", text: "hi", at: 100 },
    { type: "user-steer", threadId: "t1", text: "wait", at: 101 },
    { type: "approval-resolved", threadId: "t1" },
    { type: "queue-add", threadId: "t1", text: "next" },
    { type: "queue-remove", threadId: "t1", index: 0 },
    { type: "settings", settings: defaultSettings },
    {
      type: "agent-events",
      threadId: "t1",
      events: [{ type: "text", delta: "ok" }],
      at: 102,
    },
  ];

  test("classifies every UI action as UI and not domain", () => {
    for (const action of uiActions) {
      expect(isUiAction(action)).toBe(true);
      expect(isDomainAction(action)).toBe(false);
    }
  });

  test("classifies domain actions as domain and not UI", () => {
    for (const action of domainActions) {
      expect(isDomainAction(action)).toBe(true);
      expect(isUiAction(action)).toBe(false);
    }
  });

  test("toDomainState keeps only shared domain fields and strips per-client UI state", () => {
    const full = sampleState(defaultSettings);
    const domain = toDomainState(full);
    expect(Object.keys(domain).sort()).toEqual([
      "groups",
      "operations",
      "overlapWarnings",
      "projects",
      "queues",
      "repositories",
      "settings",
      "threads",
      "ungroupedCollapsed",
      "workspaces",
    ]);
    expect(domain.projects).toBe(full.projects);
    expect(domain.threads.map((t) => t.id)).toEqual(
      full.threads.map((t) => t.id),
    );
    expect(domain.settings).toBe(full.settings);
    expect(domain.groups).toBe(full.groups);
    expect(domain.ungroupedCollapsed).toBe(full.ungroupedCollapsed);
    expect(domain.queues).toBe(full.queues);
    expect("activeThreadId" in domain).toBe(false);
    expect("route" in domain).toBe(false);
    expect("focus" in domain).toBe(false);
    expect("sidebarCursor" in domain).toBe(false);
    expect("sidebarFilter" in domain).toBe(false);
    expect("sidebarMenu" in domain).toBe(false);
    expect("queuePick" in domain).toBe(false);
  });
});

describe("decideResume", () => {
  test("snapshots on initial subscribe (afterSeq omitted)", () => {
    expect(
      decideResume({ afterSeq: undefined, currentSeq: 0, ring: [] }),
    ).toEqual({
      kind: "snapshot",
      reason: "initial",
    });
    expect(
      decideResume({
        afterSeq: undefined,
        currentSeq: 5,
        ring: makeRange(1, 5),
      }),
    ).toEqual({
      kind: "snapshot",
      reason: "initial",
    });
  });

  test("replays empty list when client is already caught up", () => {
    expect(decideResume({ afterSeq: 0, currentSeq: 0, ring: [] })).toEqual({
      kind: "replay",
      events: [],
    });
    expect(
      decideResume({ afterSeq: 5, currentSeq: 5, ring: makeRange(1, 5) }),
    ).toEqual({
      kind: "replay",
      events: [],
    });
  });

  test("replays missed events when afterSeq is covered by the ring", () => {
    const ring = makeRange(1, 5);

    const all = decideResume({ afterSeq: 0, currentSeq: 5, ring });
    expect(all.kind).toBe("replay");
    if (all.kind === "replay")
      expect(all.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);

    const partial = decideResume({ afterSeq: 3, currentSeq: 5, ring });
    expect(partial.kind).toBe("replay");
    if (partial.kind === "replay")
      expect(partial.events.map((e) => e.seq)).toEqual([4, 5]);

    const lastOne = decideResume({ afterSeq: 4, currentSeq: 5, ring });
    expect(lastOne.kind).toBe("replay");
    if (lastOne.kind === "replay")
      expect(lastOne.events.map((e) => e.seq)).toEqual([5]);
  });

  test("replays at the exact lower boundary (afterSeq === oldest - 1)", () => {
    const ring = makeRange(23, 150);
    const decision = decideResume({ afterSeq: 22, currentSeq: 150, ring });
    expect(decision.kind).toBe("replay");
    if (decision.kind === "replay") {
      expect(decision.events.length).toBe(128);
      expect(decision.events[0]?.seq).toBe(23);
      expect(decision.events[decision.events.length - 1]?.seq).toBe(150);
    }
  });

  test("snapshots after a gap (one event below the ring, far behind, or empty ring)", () => {
    const ring = makeRange(23, 150);
    // Just one event missing (seq 22 was evicted).
    expect(decideResume({ afterSeq: 21, currentSeq: 150, ring })).toEqual({
      kind: "snapshot",
      reason: "gap",
    });
    // Far behind.
    expect(decideResume({ afterSeq: 0, currentSeq: 150, ring })).toEqual({
      kind: "snapshot",
      reason: "gap",
    });
    // Empty ring despite currentSeq > afterSeq (e.g. an oversized event cleared the ring).
    expect(decideResume({ afterSeq: 4, currentSeq: 5, ring: [] })).toEqual({
      kind: "snapshot",
      reason: "gap",
    });
  });

  test("snapshots on a non-contiguous or truncated ring instead of silently dropping events", () => {
    // Ring tail does not reach currentSeq.
    expect(
      decideResume({ afterSeq: 6, currentSeq: 10, ring: makeRange(5, 9) }),
    ).toEqual({
      kind: "snapshot",
      reason: "gap",
    });
    // Hole in the middle of the ring (length mismatch).
    const hole = [makeEvent(1), makeEvent(2), makeEvent(4), makeEvent(5)];
    expect(decideResume({ afterSeq: 1, currentSeq: 5, ring: hole })).toEqual({
      kind: "snapshot",
      reason: "gap",
    });
    // Same length as expectedCount, but duplicate/out-of-order seq inside the slice.
    const duplicated = [
      makeEvent(1),
      makeEvent(2),
      makeEvent(4),
      makeEvent(4),
      makeEvent(5),
    ];
    expect(
      decideResume({ afterSeq: 1, currentSeq: 5, ring: duplicated }),
    ).toEqual({
      kind: "snapshot",
      reason: "gap",
    });
    // Hole before afterSeq does not corrupt slicing when checked, or rejects non-contiguous ring.
    const holeBefore = [makeEvent(1), makeEvent(3), makeEvent(4), makeEvent(5)];
    expect(
      decideResume({ afterSeq: 2, currentSeq: 5, ring: holeBefore }),
    ).toEqual({
      kind: "replay",
      events: [makeEvent(3), makeEvent(4), makeEvent(5)],
    });
  });

  test("snapshots when the client cursor is ahead of the service (e.g. after service restart)", () => {
    expect(
      decideResume({ afterSeq: 6, currentSeq: 5, ring: makeRange(1, 5) }),
    ).toEqual({
      kind: "snapshot",
      reason: "cursor-ahead",
    });
    expect(decideResume({ afterSeq: 10, currentSeq: 0, ring: [] })).toEqual({
      kind: "snapshot",
      reason: "cursor-ahead",
    });
  });

  test("snapshots when afterSeq is invalid (negative, float, NaN, Infinity)", () => {
    const ring = makeRange(1, 5);
    for (const afterSeq of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(decideResume({ afterSeq, currentSeq: 5, ring })).toEqual({
        kind: "snapshot",
        reason: "invalid-cursor",
      });
    }
  });
});

describe("frame encoding and decoding", () => {
  test("round-trips client and service frames with version 1", () => {
    const domain = toDomainState(sampleState(defaultSettings));
    const clientFrames: ClientFrame[] = [
      { v: PROTOCOL_VERSION, type: "hello", clientId: "c1" },
      { v: PROTOCOL_VERSION, type: "subscribe" },
      { v: PROTOCOL_VERSION, type: "subscribe", afterSeq: 42 },
      {
        v: PROTOCOL_VERSION,
        type: "command",
        commandId: "cmd-1",
        cmd: { type: "cancel", threadId: "t1" },
      },
      {
        v: PROTOCOL_VERSION,
        type: "command",
        commandId: "cmd-2",
        cmd: {
          type: "respond",
          threadId: "t1",
          requestId: "req-1",
          optionId: "allow",
          answer: { q: "yes" },
        },
      },
      {
        v: PROTOCOL_VERSION,
        type: "command",
        commandId: "cmd-3",
        cmd: { type: "thread-rename", threadId: "t1", title: "Updated" },
      },
    ];
    const serviceFrames: ServiceFrame[] = [
      { v: PROTOCOL_VERSION, type: "welcome", serviceId: "svc-1", pid: 1234 },
      { v: PROTOCOL_VERSION, type: "snapshot", seq: 7, state: domain },
      {
        v: PROTOCOL_VERSION,
        type: "messages",
        threadId: "t1",
        from: 0,
        messages: [{ role: "notice", text: "hi" }],
      },
      {
        v: PROTOCOL_VERSION,
        type: "event",
        seq: 8,
        action: { type: "thread-pin", threadId: "t1" },
      },
      { v: PROTOCOL_VERSION, type: "synced" },
      { v: PROTOCOL_VERSION, type: "ack", commandId: "cmd-1", ok: true },
      {
        v: PROTOCOL_VERSION,
        type: "ack",
        commandId: "cmd-2",
        ok: false,
        error: "approval already answered",
      },
    ];

    for (const frame of [...clientFrames, ...serviceFrames]) {
      const decoded = decodeFrame(encodeFrame(frame));
      expect(decoded.ok).toBe(true);
      if (decoded.ok) expect(decoded.frame).toEqual(frame);
    }
  });

  test("preserves Uint8Array binary payloads (image attachments and events) across JSON", () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    const frame: ClientFrame = {
      v: PROTOCOL_VERSION,
      type: "command",
      commandId: "cmd-img",
      cmd: {
        type: "send",
        threadId: "t1",
        text: "look at this",
        images: [{ name: "shot.png", source: bytes }],
      },
    };
    const encoded = encodeFrame(frame);
    const decoded = decodeFrame(encoded);
    expect(decoded.ok).toBe(true);
    if (
      !decoded.ok ||
      decoded.frame.type !== "command" ||
      decoded.frame.cmd.type !== "send"
    ) {
      throw new Error("expected send command frame");
    }
    const img = decoded.frame.cmd.images?.[0];
    expect(img && "source" in img && img.source instanceof Uint8Array).toBe(
      true,
    );
    if (img && "source" in img) expect(img.source).toEqual(bytes);
  });

  test("rejects invalid JSON, non-frame payloads, unknown frame types, and version mismatches", () => {
    expect(decodeFrame("{not json")).toEqual({
      ok: false,
      reason: "invalid-json",
    });
    expect(decodeFrame("null")).toEqual({ ok: false, reason: "invalid-frame" });
    expect(decodeFrame("[]")).toEqual({ ok: false, reason: "invalid-frame" });
    expect(decodeFrame(JSON.stringify({ v: PROTOCOL_VERSION }))).toEqual({
      ok: false,
      reason: "invalid-frame",
    });
    expect(
      decodeFrame(
        JSON.stringify({ v: PROTOCOL_VERSION, type: "unknown-frame" }),
      ),
    ).toEqual({
      ok: false,
      reason: "invalid-frame",
    });
    expect(
      decodeFrame(JSON.stringify({ v: 1, type: "hello", clientId: "c1" })),
    ).toEqual({
      ok: false,
      reason: "version-mismatch",
      found: 1,
      expected: 6,
    });
    expect(
      decodeFrame(JSON.stringify({ type: "hello", clientId: "c1" })),
    ).toEqual({
      ok: false,
      reason: "invalid-frame",
    });
    // Known frame types with missing or mistyped required fields.
    const malformed = [
      { v: PROTOCOL_VERSION, type: "hello" },
      { v: PROTOCOL_VERSION, type: "hello", clientId: "" },
      { v: PROTOCOL_VERSION, type: "subscribe", afterSeq: "5" },
      {
        v: PROTOCOL_VERSION,
        type: "command",
        commandId: "",
        cmd: { type: "cancel", threadId: "t1" },
      },
      { v: PROTOCOL_VERSION, type: "command", commandId: "c1", cmd: null },
      { v: PROTOCOL_VERSION, type: "welcome", serviceId: "s1", pid: "123" },
      { v: PROTOCOL_VERSION, type: "snapshot", seq: "1", state: {} },
      { v: PROTOCOL_VERSION, type: "messages", threadId: "t1", messages: {} },
      { v: PROTOCOL_VERSION, type: "event", seq: 1, action: {} },
      { v: PROTOCOL_VERSION, type: "ack", commandId: "c1", ok: "yes" },
      {
        v: PROTOCOL_VERSION,
        type: "ack",
        commandId: "c1",
        ok: false,
        error: 123,
      },
    ];
    for (const bad of malformed) {
      expect(decodeFrame(JSON.stringify(bad))).toEqual({
        ok: false,
        reason: "invalid-frame",
      });
    }
    // Object with extra keys alongside $habi_u8 is not mistaken for a Uint8Array.
    const decoy = JSON.stringify({
      v: PROTOCOL_VERSION,
      type: "event",
      seq: 1,
      action: {
        type: "thread-rename",
        threadId: "t1",
        title: "x",
        extra: { $habi_u8: "AQID", other: 1 },
      },
    });
    const decoded = decodeFrame(decoy);
    expect(decoded.ok).toBe(true);
    if (decoded.ok && decoded.frame.type === "event") {
      const extra = (decoded.frame.action as unknown as { extra: unknown })
        .extra;
      expect(extra instanceof Uint8Array).toBe(false);
    }
  });
});

test("a snapshot has no messages: a thread with some has a summary instead", () => {
  const { threads } = toDomainState(sampleState());
  expect(threads.flatMap((t) => t.messages)).toEqual([]);
  expect(threads.map((t) => Boolean(t.summary))).toEqual(
    sampleState().threads.map((t) => t.messages.length > 0),
  );
});

describe("a thread's messages as frames", () => {
  const text = (n: number): Message => ({
    role: "notice",
    text: "x".repeat(n),
  });
  const prompt: Message = { role: "user", text: "go", at: 0 };
  const frames = (messages: Message[], chars: number, first = 3) => {
    const sent = [...messageFrames("t1", messages, chars, first)];
    for (const [frame, data] of sent)
      expect(JSON.parse(data)).toEqual(JSON.parse(encodeFrame(frame))); // each frame comes with its own JSON
    return sent.map(
      ([frame]) => frame as Extract<ServiceFrame, { type: "messages" }>,
    );
  };
  /** The thread as a terminal puts it together: each part goes before what is there, and must end where that starts. */
  const joined = (parts: ReturnType<typeof frames>) =>
    parts.reduce<Message[]>((all, part, i) => {
      if (i) expect(part.from + part.messages.length).toBe(parts[i - 1]!.from);
      return [...part.messages, ...all];
    }, []);

  test("the newest part comes first and each part after it is the one before, down to the first message", () => {
    const history = [text(10), text(10), text(500), text(10), text(10)];
    const parts = frames(history, 100, 99);
    expect(parts.map((f) => [f.from, f.messages.length])).toEqual([
      [3, 2],
      [2, 1], // larger than a part: it travels alone
      [0, 2],
    ]);
    expect(joined(parts)).toEqual(history);
  });

  test("the first part ends at a prompt, once it has enough messages; the rest is not cut there", () => {
    const turn = [prompt, text(1), text(1)];
    const history = [...turn, ...turn, ...turn, text(1), ...turn];
    const parts = frames(history, 10_000, 4);
    // 3 messages are not enough, and the 4th from the end is no prompt: the part goes back to the prompt before it.
    expect(parts.map((f) => f.from)).toEqual([6, 0]);
    expect(parts[0]!.messages[0]).toEqual(prompt);
    expect(joined(parts)).toEqual(history);
  });

  test("a thread without messages still gets its answer", () => {
    expect(frames([], 100)).toMatchObject([{ from: 0, messages: [] }]);
  });
});
