// tests/store-read-bounds.test.ts — W1-m residual (2026-12-20):
// daemon SSE slow-client queue + store/session whole-file reads.
// SSE audit verdict: already bounded (SseHub cap + byte-budget
// queuing strategy + slow-consumer drop, 2026-12-15) — pinned
// here against a real non-reading stream. Store audit verdict:
// session bodies + Board bench/legion/MoA records were unbounded
// readFileSync+JSON.parse on hot paths; now stat-capped via
// readJsonFileBounded (session 32 MiB, Board record 16 MiB, both
// PROVISIONAL), refused/skipped by name like corrupt files.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync, closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readJsonFileBounded } from "../src/server/bounded-json.ts";
import { listSessionSummaries, SESSION_FILE_MAX_BYTES } from "../src/server/session.ts";
import { benchRunTasks, legionRunTasks, readBenchTrends, BOARD_RECORD_MAX_BYTES } from "../src/server/web.ts";
import { SseHub, sseQueuingStrategy } from "../src/server/daemon.ts";

function store(): string {
  return mkdtempSync(join(tmpdir(), "ra-bounds-"));
}

/** Sparse file of `bytes` — refused by stat, never actually read. */
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w");
  truncateSync(path, bytes);
  closeSync(fd);
}

describe("readJsonFileBounded", () => {
  test("normal, BOM, at-cap parse exactly as before", () => {
    const dir = store();
    try {
      const p = join(dir, "a.json");
      writeFileSync(p, JSON.stringify({ id: "a" }));
      expect(readJsonFileBounded(p, 1024)).toEqual({ ok: true, value: { id: "a" }, bytes: 10 });
      writeFileSync(p, "\uFEFF{\"id\":\"b\"}");
      const bom = readJsonFileBounded(p, 1024);
      expect(bom.ok && (bom.value as { id: string }).id).toBe("b");
      writeFileSync(p, `{"x":"${"y".repeat(100)}"}`);
      expect(readJsonFileBounded(p, 108).ok).toBe(true); // exactly at cap
      expect(readJsonFileBounded(p, 107)).toEqual({ ok: false, reason: "too_large", size: 108 });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("missing / invalid / empty / directory refuse by name, never throw", () => {
    const dir = store();
    try {
      expect(readJsonFileBounded(join(dir, "nope.json"), 1024).ok).toBe(false);
      expect(readJsonFileBounded(join(dir, "nope.json"), 1024)).toMatchObject({ reason: "missing" });
      const bad = join(dir, "bad.json");
      writeFileSync(bad, "{not json");
      expect(readJsonFileBounded(bad, 1024)).toMatchObject({ ok: false, reason: "invalid" });
      writeFileSync(bad, "");
      expect(readJsonFileBounded(bad, 1024)).toMatchObject({ ok: false, reason: "invalid" });
      mkdirSync(join(dir, "dir.json"));
      expect(readJsonFileBounded(join(dir, "dir.json"), 1024)).toMatchObject({ ok: false, reason: "unreadable" });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("huge file refused by stat size without parse", () => {
    const dir = store();
    try {
      const p = join(dir, "huge.json");
      sparse(p, SESSION_FILE_MAX_BYTES + 1);
      expect(readJsonFileBounded(p, SESSION_FILE_MAX_BYTES))
        .toEqual({ ok: false, reason: "too_large", size: SESSION_FILE_MAX_BYTES + 1 });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("session + Board record scans skip oversize, keep normal", () => {
  test("listSessionSummaries: oversize session skipped, normal listed", () => {
    const dir = store();
    try {
      writeFileSync(join(dir, "ok.json"), JSON.stringify({
        id: "ok", cwd: "/tmp/ok", messages: [{ role: "user", content: "hi", ts: 1 }],
        simpleMode: false, created: 1, updated: 2,
      }));
      sparse(join(dir, "huge.json"), SESSION_FILE_MAX_BYTES + 1);
      expect(listSessionSummaries(dir).map((s) => s.id)).toEqual(["ok"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("bench/legion run tasks: oversize record skipped, normal kept", () => {
    const dir = store();
    try {
      writeFileSync(join(dir, "b.json"), JSON.stringify({
        id: "b1", suite: "s", model: "m", live: false, startedAt: "2026-01-01T00:00:00Z",
        tasks: [{ pass: true, wallMs: 5 }], totals: { tokensIn: 1, tokensOut: 2, costUsd: 0, passed: 1, total: 1 },
      }));
      sparse(join(dir, "huge.json"), BOARD_RECORD_MAX_BYTES + 1);
      expect(benchRunTasks(dir).map((r) => r.id)).toEqual(["b1"]);

      const dir2 = store();
      try {
        writeFileSync(join(dir2, "l.json"), JSON.stringify({
          id: "l1", task: "t", mode: "recorded", startedAt: "2026-01-01T00:00:00Z",
          endedAt: "2026-01-01T00:00:01Z", status: "completed",
          totals: { subagents: 1, toolWorkers: 0, llmCalls: 1, tokensIn: 1, tokensOut: 1, costUsd: 0, wallMs: 1000 },
          results: [{ testStatus: "pass" }],
        }));
        sparse(join(dir2, "huge.json"), BOARD_RECORD_MAX_BYTES + 1);
        expect(legionRunTasks(dir2).map((r) => r.id)).toEqual(["l1"]);
      } finally { rmSync(dir2, { recursive: true, force: true }); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("readBenchTrends: oversize summary skipped, normal kept", () => {
    const dir = store();
    try {
      const runs = join(dir, "benchmarks", "runs");
      mkdirSync(runs, { recursive: true });
      writeFileSync(join(runs, "bench-a-summary.json"), JSON.stringify({
        runId: "a", suite: "s", model: "m", live: false, date: "2026-01-01",
        scores: [{ profileId: "p1", passAt1: 0.5, passAtK: 0.5, runsPerTask: 1 }],
      }));
      sparse(join(runs, "bench-huge-summary.json"), BOARD_RECORD_MAX_BYTES + 1);
      expect(readBenchTrends(dir).get("p1")?.length).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("daemon SSE slow client (already bounded — pin)", () => {
  test("non-reading subscriber dropped at byte budget; neighbour unaffected; disconnect frees slot", async () => {
    const hub = new SseHub(4, 4096);
    let slowController!: ReadableStreamDefaultController<Uint8Array>;
    let fastController!: ReadableStreamDefaultController<Uint8Array>;
    const slow = new ReadableStream<Uint8Array>(
      { start(c) { slowController = c; } },
      sseQueuingStrategy(hub.maxQueuedBytes),
    );
    const fastChunks: Uint8Array[] = [];
    const fast = new ReadableStream<Uint8Array>(
      { start(c) { fastController = c; } },
      sseQueuingStrategy(hub.maxQueuedBytes),
    );
    expect(hub.add(slowController)).toBe(true);
    expect(hub.add(fastController)).toBe(true);
    const reader = fast.getReader();
    const reading = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) fastChunks.push(value);
      }
    })();
    // Broadcast well past the slow client's budget; it never reads.
    for (let i = 0; i < 64; i++) {
      hub.broadcast("state", { i, pad: "x".repeat(512) });
      await Bun.sleep(1);
    }
    expect(hub.size).toBe(1); // slow dropped, fast kept
    await expect(slow.getReader().read()).rejects.toThrow("sse_slow_consumer");
    hub.remove(fastController); // disconnect path frees the slot
    expect(hub.size).toBe(0);
    fastController.close();
    await reading;
    expect(fastChunks.length).toBeGreaterThan(0);
  });
});
