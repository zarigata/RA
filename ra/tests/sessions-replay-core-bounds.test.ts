import { describe, expect, test } from "bun:test";
import {
  normalizeSession, paginateSessions, previewFromMessages, summarizeSession,
  formatReattach, formatSessions, formatSessionSummaries, exportSession,
  sessionFileFor, type Session,
} from "../src/server/session.ts";
import { replayTimeline, replayUpTo, replayTranscript, findStep } from "../src/server/replay.ts";

// W1-m residual (2026-12-23): sessions/replay delegate cores read
// fields directly — null sessions, throwing getters and proxy arrays
// crashed normalize/paginate/preview/summarize/reattach/export and
// every replay core raw; exportSession threw RangeError on NaN
// created; a negative replay index sliced from the end; a huge id
// made a 100k-char filename; normalize kept messages unbounded
// (all proven live pre-fix). Offline, no models, no disk writes.

const sess = (): Session => ({
  id: "x", cwd: "/tmp/x", simpleMode: false, created: 0,
  messages: [
    { role: "user", content: "hello", ts: 1 },
    { role: "assistant", content: "hi", ts: 2 },
    { role: "user", content: "again", ts: 3 },
  ],
});
const evil = (o: Record<string, unknown>, k: string) => {
  Object.defineProperty(o, k, { enumerable: true, get() { throw new Error("boom-" + k); } });
  return o;
};
const proxyArr = () => new Proxy([], { get() { throw new Error("proxy"); } });

describe("sessions/replay core bounds", () => {
  test("replay cores degrade null/hostile shapes, normal identical", () => {
    expect(replayTimeline(null as never)).toEqual([]);
    expect(replayTimeline(evil({ ...sess() }, "messages") as never)).toEqual([]);
    expect(replayTimeline({ ...sess(), messages: proxyArr() } as never)).toEqual([]);
    expect(replayTimeline(sess()).map((s) => s.content)).toEqual(["hello", "hi", "again"]);
    expect(replayTranscript(sess(), 1)).toBe("[user] hello\n[assistant] hi");
    expect(replayTranscript(evil({ ...sess() }, "messages") as never)).toBe("");
  });

  test("replay index: negative/NaN/Infinity never slice from the end", () => {
    expect(replayUpTo(sess(), -1)).toEqual([]);
    expect(replayUpTo(sess(), NaN)).toEqual([]);
    expect(replayUpTo(sess(), Infinity)).toEqual([]);
    expect(replayUpTo(sess(), 99).length).toBe(3);
    expect(replayUpTo(sess(), 1.9).length).toBe(2);
    expect(replayTranscript(sess(), -2)).toBe("");
  });

  test("findStep: non-function/throwing predicate is a non-match", () => {
    expect(findStep(sess(), null as never)).toBe(-1);
    expect(findStep(sess(), () => { throw new Error("pred"); })).toBe(-1);
    expect(findStep(sess(), (m) => m.content === "again")).toBe(2);
    expect(findStep(null as never, () => true)).toBe(-1);
  });

  test("normalizeSession: getters/proxy degrade, scan capped, normal kept", () => {
    expect(normalizeSession(evil({ messages: [] }, "cwd"), "/fb")?.cwd).toBe("/fb");
    expect(normalizeSession({ messages: proxyArr() }, "/fb")?.messages).toEqual([]);
    expect(normalizeSession({ messages: [evil({ role: "user", ts: 1 }, "content")] }, "/fb")?.messages).toEqual([]);
    const huge = Array.from({ length: 150_000 }, () => ({ role: "user", content: "x", ts: 1 }));
    expect(normalizeSession({ messages: huge }, "/fb")?.messages.length).toBe(100_000);
    const ok = normalizeSession(sess(), "/fb");
    expect(ok?.messages.length).toBe(3);
    expect(ok?.id).toBe("x");
    expect(normalizeSession({ checkpoints: [{ checkpointId: "c", messageIndex: NaN, ts: 1 }] }, "/fb")?.checkpoints).toBeUndefined();
  });

  test("paginate/preview/summarize degrade hostile shapes", () => {
    expect(paginateSessions(null as never, {})).toEqual({ items: [], total: 0, offset: 0, limit: null, truncated: false });
    expect(paginateSessions([1, 2], null as never).items).toEqual([1, 2]);
    expect(paginateSessions([1], evil({}, "offset") as never).offset).toBe(0);
    expect(() => paginateSessions([1], { offset: -1 })).toThrow(RangeError);
    expect(previewFromMessages(null as never)).toBe("");
    expect(previewFromMessages([evil({ role: "user" }, "content")] as never)).toBe("");
    expect(previewFromMessages(sess().messages)).toBe("hello");
    const sum = summarizeSession(null as never);
    expect(sum).toMatchObject({ id: "", messageCount: 0, preview: "" });
    expect(summarizeSession(sess())).toMatchObject({ id: "x", messageCount: 3, preview: "hello" });
    expect(summarizeSession(evil({ ...sess() }, "messages") as never).messageCount).toBe(0);
  });

  test("reattach/export/list renders never throw on hostile shapes", () => {
    expect(formatReattach(null as never)).toContain("(0 messages)");
    expect(formatReattach({ ...sess(), messages: [evil({ role: "user" }, "content")] } as never)).toBe("Reattached to session (1 message).");
    expect(formatReattach(sess())).toContain("Last: [user] again");
    expect(exportSession({ ...sess(), created: NaN })).toContain("**messages:** 3");
    expect(exportSession(null as never)).toContain("**messages:** 0");
    expect(exportSession(sess())).toContain("## user");
    expect(typeof formatSessions([null, sess()] as never)).toBe("string");
    expect(typeof formatSessionSummaries(null as never)).toBe("string");
    expect(typeof formatSessionSummaries([{ id: "a", cwd: "/c", created: NaN, updated: "x", messageCount: "y" }] as never)).toBe("string");
    expect(typeof formatSessionSummaries([], evil({}, "total") as never)).toBe("string");
  });

  test("sessionFileFor bounds hostile/huge ids, normal unchanged", () => {
    expect(sessionFileFor(null as never)).toEndWith("default.json");
    expect(sessionFileFor({ id: 42, cwd: "/c" } as never)).toEndWith("session.json");
    const long = sessionFileFor({ id: "a".repeat(100_000), cwd: "/c" });
    expect(long.length).toBeLessThan(300);
    expect(sessionFileFor({ id: "a".repeat(100_000), cwd: "/c" })).toBe(long);
    expect(sessionFileFor({ id: "sess-1", cwd: "/c" })).toEndWith("sess-1.json");
  });
});
