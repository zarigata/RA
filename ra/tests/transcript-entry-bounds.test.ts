// W1-m (2026-12-23): transcript.ts entry null/hostile bounds.
// Session comes off disk / injected finder. Pre-fix proven live:
// null/junk/no-messages/non-array messages, null or numeric-content
// entries and throwing getters crashed buildTranscript raw;
// sessionPreview(null) crashed; junk roles polluted counts (NaN)
// with plainRole undefined; numeric and 1 MB id/cwd/model leaked
// whole; NaN created/ts serialised as null. Fix: safeGet field
// snapshots, snapshotMessage entries (invalid dropped), string
// caps + session-core scan cap PROVISIONAL; normal identical.

import { describe, expect, test } from "bun:test";
import {
  buildTranscript, plainRole, sessionPreview,
  TRANSCRIPT_CWD_CAP, TRANSCRIPT_ID_CAP,
} from "../src/server/transcript.ts";

const NOW = 1_700_000_200_000;
const good = (over: Record<string, unknown> = {}) => ({
  id: "sess-1", cwd: "/tmp/bakery", simpleMode: false,
  created: 1_700_000_000_000, updated: 1_700_000_100_000,
  messages: [
    { role: "user", content: "build a bakery site", ts: 1_700_000_000_000 },
    { role: "assistant", content: "done", ts: 1_700_000_100_000, model: "qwen-test" },
  ],
  ...over,
});
const build = (v: unknown, now: unknown = NOW) =>
  buildTranscript(v as never, now as never);

describe("transcript entry bounds", () => {
  test("null/junk/missing-messages sessions shape to empty defaults", () => {
    for (const v of [null, undefined, 42, "x", {}, good({ messages: "hi" }), good({ messages: null })]) {
      const t = build(v);
      expect(t.messageCount).toBe(0);
      expect(t.messages).toEqual([]);
      expect(t.counts).toEqual({ user: 0, assistant: 0, system: 0 });
      expect(t.firstTs).toBeNull();
      expect(t.lastTs).toBeNull();
    }
    expect(build(null).id).toBe("");
    expect(build(null).created).toBe(0);
    expect(build(null).model).toBeNull();
  });

  test("invalid entries dropped, valid keep original index", () => {
    const t = build(good({ messages: [
      null, 42, { role: "user", content: 42, ts: 1 },
      { role: "evil", content: "hi", ts: 1 },
      { role: "__proto__", content: "hi", ts: 1 },
      { role: "user", content: "real one", ts: 1_700_000_000_000 },
    ] }));
    expect(t.messageCount).toBe(1);
    expect(t.counts).toEqual({ user: 1, assistant: 0, system: 0 });
    expect(t.messages[0]!.index).toBe(5);
    expect(t.messages[0]!.content).toBe("real one");
    expect(JSON.stringify(t.counts)).not.toContain("evil");
  });

  test("throwing getters read as absent, never crash", () => {
    const evil = { id: "a", cwd: "/x", created: 1, get messages() { throw new Error("boom"); } };
    expect(build(evil).messageCount).toBe(0);
    const evilMsg = good({ messages: [{ role: "user", ts: 1, get content() { throw new Error("boom"); } }] });
    expect(build(evilMsg).messageCount).toBe(0);
    const evilId = { ...good(), get id() { throw new Error("boom"); } };
    expect(build(evilId).id).toBe("");
  });

  test("numeric/huge fields default or cap; junk model omitted", () => {
    const t = build(good({ id: 42, cwd: 7, created: "x", updated: Infinity, modelOverride: 9 }));
    expect(t.id).toBe("");
    expect(t.cwd).toBe("");
    expect(t.created).toBe(0);
    expect(t.updated).toBeNull();
    expect(t.model).toBeNull();
    expect(build(good({ id: "x".repeat(1_000_000) })).id.length).toBe(TRANSCRIPT_ID_CAP);
    expect(build(good({ cwd: "/" + "x".repeat(1_000_000) })).cwd.length).toBe(TRANSCRIPT_CWD_CAP);
    const hugeModel = build(good({ messages: [{ role: "assistant", content: "hi", ts: 1, model: "m".repeat(1_000_000) }] }));
    expect(hugeModel.messages[0]!.model).toBeUndefined();
    const numModel = build(good({ messages: [{ role: "assistant", content: "hi", ts: 1, model: 42 }] }));
    expect(numModel.messages[0]!.model).toBeUndefined();
  });

  test("NaN/Infinity timestamps never serialise as null numbers", () => {
    const t = build(good({ created: NaN, updated: Infinity,
      messages: [{ role: "user", content: "hi", ts: NaN }] }));
    expect(t.created).toBe(0);
    expect(t.updated).toBeNull();
    expect(t.messages[0]!.ts).toBe(0);
    expect(t.firstTs).toBe(0);
    expect(JSON.parse(JSON.stringify(t)).created).toBe(0);
  });

  test("plainRole junk and sessionPreview hostile inputs", () => {
    expect(plainRole("evil" as never)).toBe("Setup note");
    expect(plainRole(null as never)).toBe("Setup note");
    expect(sessionPreview(null as never)).toBe("");
    expect(sessionPreview({ messages: "x" } as never)).toBe("");
    expect(sessionPreview(good() as never)).toBe("build a bakery site");
  });

  test("scan capped at session-core max; junk now falls back", () => {
    const many = Array.from({ length: 150_000 }, () => ({ role: "user", content: "hi", ts: 1 }));
    const t = build(good({ messages: many }));
    expect(t.messageCount).toBe(100_000);
    expect(t.messages.length).toBe(200);
    expect(build(good(), NaN).messageCount).toBe(2);
  });

  test("normal session shapes identically (key order + values)", () => {
    const t = build(good({ modelOverride: "qwen-test" }));
    expect(Object.keys(t)).toEqual([
      "id", "cwd", "projectLabel", "whenWords", "created", "updated",
      "model", "messageCount", "omittedMessages", "counts", "totalChars",
      "redactions", "firstTs", "lastTs", "messages",
    ]);
    expect(t.id).toBe("sess-1");
    expect(t.model).toBe("qwen-test");
    expect(t.messageCount).toBe(2);
    expect(t.counts).toEqual({ user: 1, assistant: 1, system: 0 });
    expect(t.totalChars).toBe(19 + 4);
    expect(t.messages.map((m) => [m.index, m.role, m.plainRole, m.content, m.model ?? null])).toEqual([
      [0, "user", "You", "build a bakery site", null],
      [1, "assistant", "FeverBug", "done", "qwen-test"],
    ]);
  });
});
