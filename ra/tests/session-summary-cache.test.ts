// tests/session-summary-cache.test.ts — P9 performance (2026-12-14):
// Board session summary cache. Measured on a real 3,530-session
// store: listSessions warm 153–183 ms per Board build re-parsing
// every file; stat-all ~15 ms. Summaries are cached mtime+size
// keyed and stat-checked per call — these tests pin that no stale
// summary is ever served (changed/new/deleted/corrupt), that caller
// mutation cannot poison the cache, and that the bound holds.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync, utimesSync, unlinkSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  listSessionSummaries,
  sessionSummaryCacheSize,
  summarizeSession,
  previewFromMessages,
  type Session,
} from "../src/server/session.ts";
import { sessionPreview } from "../src/server/transcript.ts";

function store(): string {
  return mkdtempSync(join(tmpdir(), "ra-summ-"));
}

function write(dir: string, name: string, session: Record<string, unknown>): string {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(session));
  return p;
}

function sess(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    cwd: `/tmp/${id}`,
    messages: [{ role: "user", content: `hello from ${id}`, ts: 1 }],
    simpleMode: false,
    created: 1000,
    updated: 2000,
    ...extra,
  };
}

describe("listSessionSummaries", () => {
  test("summaries carry list fields, newest first, preview redacted", () => {
    const dir = store();
    try {
      write(dir, "a.json", sess("a", { updated: 2000, modelOverride: "m1", parentId: "p0",
        checkpoints: [{ checkpointId: "c1", messageIndex: 1, ts: 5 }],
        messages: [
          { role: "system", content: "setup", ts: 0 },
          { role: "user", content: "my key is sk-1234567890abcdefghij please help", ts: 1 },
          { role: "assistant", content: "ok", ts: 2 },
        ] }));
      write(dir, "b.json", sess("b", { updated: 3000 }));
      const out = listSessionSummaries(dir);
      expect(out.map((s) => s.id)).toEqual(["b", "a"]);
      const a = out[1]!;
      expect(a.cwd).toBe("/tmp/a");
      expect(a.created).toBe(1000);
      expect(a.updated).toBe(2000);
      expect(a.modelOverride).toBe("m1");
      expect(a.parentId).toBe("p0");
      expect(a.messageCount).toBe(3);
      expect(a.checkpointCount).toBe(1);
      expect(a.preview).not.toContain("sk-1234567890abcdefghij");
      expect(a.preview).toContain("please help");
      expect(out[0]!.modelOverride).toBeNull();
      expect(out[0]!.parentId).toBeNull();
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("summary equals summarizeSession of the same record; preview parity with transcript", () => {
    const full: Session = {
      id: "x", cwd: "/tmp/x", simpleMode: true, created: 7, updated: 9,
      modelOverride: "mm",
      messages: [
        { role: "assistant", content: "first words here", ts: 1 },
        { role: "user", content: "later user words", ts: 2 },
      ],
    };
    const sum = summarizeSession(full);
    expect(sum.preview).toBe(sessionPreview(full));
    expect(sum.preview).toBe("later user words");
    expect(sum.messageCount).toBe(2);
    expect(previewFromMessages([])).toBe("");
    const long = previewFromMessages([{ role: "user", content: "word ".repeat(60), ts: 1 }]);
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long.endsWith("…")).toBe(true);
  });

  test("returned summaries are copies — mutation cannot poison the cache", () => {
    const dir = store();
    try {
      write(dir, "a.json", sess("a"));
      const first = listSessionSummaries(dir);
      first[0]!.id = "poisoned";
      first[0]!.messageCount = 9999;
      first[0]!.preview = "poisoned";
      const second = listSessionSummaries(dir);
      expect(second[0]!.id).toBe("a");
      expect(second[0]!.messageCount).toBe(1);
      expect(second[0]!.preview).toBe("hello from a");
      expect(second[0]).not.toBe(first[0]);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("same size, new mtime: change is seen", () => {
    const dir = store();
    try {
      const p = write(dir, "a.json", sess("aaaa"));
      expect(listSessionSummaries(dir)[0]!.id).toBe("aaaa");
      write(dir, "a.json", sess("bbbb")); // same byte length
      const later = new Date(Date.now() + 5000);
      utimesSync(p, later, later);
      expect(listSessionSummaries(dir)[0]!.id).toBe("bbbb");
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("same mtime, different size: change is seen", () => {
    const dir = store();
    try {
      const p = write(dir, "a.json", sess("a"));
      const fixed = new Date(1_700_000_000_000);
      utimesSync(p, fixed, fixed);
      expect(listSessionSummaries(dir)[0]!.messageCount).toBe(1);
      write(dir, "a.json", sess("a", { messages: [
        { role: "user", content: "one", ts: 1 },
        { role: "assistant", content: "two", ts: 2 },
      ] }));
      utimesSync(p, fixed, fixed); // mtime restored; size differs
      expect(listSessionSummaries(dir)[0]!.messageCount).toBe(2);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("new and deleted files are seen on the next call", () => {
    const dir = store();
    try {
      write(dir, "a.json", sess("a"));
      expect(listSessionSummaries(dir).map((s) => s.id)).toEqual(["a"]);
      write(dir, "b.json", sess("b", { updated: 9000 }));
      expect(listSessionSummaries(dir).map((s) => s.id)).toEqual(["b", "a"]);
      unlinkSync(join(dir, "a.json"));
      expect(listSessionSummaries(dir).map((s) => s.id)).toEqual(["b"]);
      unlinkSync(join(dir, "b.json"));
      expect(listSessionSummaries(dir)).toEqual([]);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("corrupt files skipped, fixed files appear, broken files vanish", () => {
    const dir = store();
    try {
      write(dir, "good.json", sess("good"));
      writeFileSync(join(dir, "bad.json"), "{not json");
      writeFileSync(join(dir, "nocwd.json"), JSON.stringify({ id: "nocwd", messages: [] }));
      writeFileSync(join(dir, "notes.txt"), JSON.stringify(sess("txt")));
      expect(listSessionSummaries(dir).map((s) => s.id)).toEqual(["good"]);
      // still corrupt on re-list (cached null), then repaired
      expect(listSessionSummaries(dir).map((s) => s.id)).toEqual(["good"]);
      const p = write(dir, "bad.json", sess("repaired", { updated: 8000 }));
      const later = new Date(Date.now() + 5000);
      utimesSync(p, later, later);
      expect(listSessionSummaries(dir).map((s) => s.id)).toEqual(["repaired", "good"]);
      writeFileSync(join(dir, "good.json"), "garbage!!!");
      const g = join(dir, "good.json");
      utimesSync(g, later, later);
      expect(listSessionSummaries(dir).map((s) => s.id)).toEqual(["repaired"]);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("missing directory reads empty, never throws", () => {
    expect(listSessionSummaries(join(tmpdir(), "ra-summ-does-not-exist-xyz"))).toEqual([]);
  });

  test("cache bound evicts oldest and results stay correct", () => {
    const dir = store();
    try {
      for (let i = 0; i < 5; i++) write(dir, `s${i}.json`, sess(`s${i}`, { updated: 2000 + i }));
      const out = listSessionSummaries(dir, 3);
      expect(out.map((s) => s.id)).toEqual(["s4", "s3", "s2", "s1", "s0"]);
      expect(sessionSummaryCacheSize()).toBeLessThanOrEqual(3);
      const again = listSessionSummaries(dir, 3);
      expect(again.map((s) => s.id)).toEqual(["s4", "s3", "s2", "s1", "s0"]);
      expect(sessionSummaryCacheSize()).toBeLessThanOrEqual(3);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test("huge store: 300 sessions listed complete and sorted", () => {
    const dir = store();
    try {
      for (let i = 0; i < 300; i++) {
        write(dir, `s${i}.json`, sess(`s${i}`, { updated: 10000 + i }));
      }
      const out = listSessionSummaries(dir);
      expect(out.length).toBe(300);
      expect(out[0]!.id).toBe("s299");
      expect(out.at(-1)!.id).toBe("s0");
      expect(listSessionSummaries(dir).length).toBe(300);
    } finally { rmSync(dir, { recursive: true }); }
  });
});

describe("hot-path wiring", () => {
  test("Board, daemon and remote list use summaries, not full listSessions", () => {
    const web = readFileSync(join(import.meta.dir, "../src/server/web.ts"), "utf-8");
    const daemon = readFileSync(join(import.meta.dir, "../src/server/daemon.ts"), "utf-8");
    const remote = readFileSync(join(import.meta.dir, "../src/server/remote.ts"), "utf-8");
    expect(web).toContain("listSessionSummaries()");
    expect(web).not.toContain("listSessions()");
    expect(daemon).toContain("listSessionSummaries()");
    expect(daemon).not.toContain("listSessions()");
    expect(remote).toContain("listSessionSummaries()");
  });

  test("same-process save/delete invalidate the summary cache", () => {
    const src = readFileSync(join(import.meta.dir, "../src/server/session.ts"), "utf-8");
    expect(src).toContain("summaryCache.delete(p)");
    expect(src).toContain("summaryCache.delete(join(dir, f))");
  });
});
