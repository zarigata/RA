// tests/board-intelligence-cache.test.ts — P9 performance
// (2026-12-14): intelligence-input caches. Audit on the real store:
// warm buildBoardState ~145 ms, loadIntelligenceSnapshot ~76 ms of
// it — journal tail re-parse ~25 ms + capability-registry rebuild
// ~7–18 ms on every SSE state event and 5 s telemetry tick.
// Caches must be exact-invalidation: any append/rewrite/new/delete
// is seen on the next read, and caller mutation can never poison
// what the next caller gets. No timing assertions (fleet load);
// behaviour pins only.

import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCapabilityRegistry,
  capabilityRegistryCacheSize,
  CAPABILITY_REGISTRY_CACHE_MAX,
} from "../src/capability-registry.ts";
import {
  RoutingJournal,
  routingJournalCacheSize,
  JOURNAL_READ_CACHE_MAX,
  type RoutingJournalRecord,
} from "../src/routing-journal.ts";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

let seq = 0;
function rec(over: Partial<RoutingJournalRecord> = {}): RoutingJournalRecord {
  seq += 1;
  return {
    id: `rj-cache-${seq}`,
    at: "2026-12-14T00:00:00.000Z",
    kind: "route",
    taskSummary: "[fixture] cache probe",
    level: "horus",
    model: "fakelan/tiny",
    reason: "[fixture] measured",
    candidates: [{ model: "fakelan/tiny", level: "horus", score: 0.8 }],
    chosen: "fakelan/tiny",
    ...over,
  };
}

/** Bump mtime deterministically so same-size rewrites invalidate. */
function bumpMtime(path: string): void {
  const later = new Date(Date.now() + 60_000);
  utimesSync(path, later, later);
}

describe("routing journal read cache", () => {
  test("append is seen on the next read, same instance and fresh instance", () => {
    const dir = tempDir("ra-jcache-");
    try {
      const path = join(dir, "journal.jsonl");
      const journal = new RoutingJournal(path);
      journal.append(rec({ id: "rj-a" }));
      expect(journal.read({}).map((r) => r.id)).toEqual(["rj-a"]);
      journal.append(rec({ id: "rj-b" }));
      expect(journal.read({}).map((r) => r.id)).toEqual(["rj-a", "rj-b"]);
      expect(new RoutingJournal(path).read({}).map((r) => r.id)).toEqual(["rj-a", "rj-b"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("external append and same-size rewrite are seen on the next read", () => {
    const dir = tempDir("ra-jcache-");
    try {
      const path = join(dir, "journal.jsonl");
      const journal = new RoutingJournal(path);
      journal.append(rec({ id: "rj-1111", taskSummary: "aaaa" }));
      expect(journal.read({})).toHaveLength(1);
      appendFileSync(path, `${JSON.stringify(rec({ id: "rj-2222" }))}\n`, "utf-8");
      expect(journal.read({}).map((r) => r.id)).toEqual(["rj-1111", "rj-2222"]);
      // Same byte length, different content, newer mtime.
      const before = journal.read({});
      writeFileSync(
        path,
        `${JSON.stringify(rec({ id: "rj-9999", taskSummary: "bbbb" }))}\n${JSON.stringify(rec({ id: "rj-2222" }))}\n`,
        "utf-8",
      );
      bumpMtime(path);
      const after = journal.read({});
      expect(after.map((r) => r.id)).toEqual(["rj-9999", "rj-2222"]);
      expect(after[0]!.taskSummary).toBe("bbbb");
      expect(before[0]!.id).toBe("rj-1111");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("corrupt and wrong-shape lines skipped identically on cached reads", () => {
    const dir = tempDir("ra-jcache-");
    try {
      const path = join(dir, "journal.jsonl");
      writeFileSync(
        path,
        [
          JSON.stringify(rec({ id: "rj-ok" })),
          "not json at all {{{",
          JSON.stringify({ id: 42, kind: "route" }),
          "",
          JSON.stringify(rec({ id: "rj-ok-2", kind: "tribunal" })),
        ].join("\n") + "\n",
        "utf-8",
      );
      const journal = new RoutingJournal(path);
      expect(journal.read({}).map((r) => r.id)).toEqual(["rj-ok", "rj-ok-2"]);
      expect(journal.read({}).map((r) => r.id)).toEqual(["rj-ok", "rj-ok-2"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("missing file reads empty, creation and deletion are seen", () => {
    const dir = tempDir("ra-jcache-");
    try {
      const path = join(dir, "journal.jsonl");
      const journal = new RoutingJournal(path);
      expect(journal.read({})).toEqual([]);
      journal.append(rec({ id: "rj-born" }));
      expect(journal.read({}).map((r) => r.id)).toEqual(["rj-born"]);
      rmSync(path);
      expect(journal.read({})).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("caller mutation cannot poison the cache (records frozen, array fresh)", () => {
    const dir = tempDir("ra-jcache-");
    try {
      const path = join(dir, "journal.jsonl");
      const journal = new RoutingJournal(path);
      journal.append(rec({ id: "rj-frozen" }));
      const first = journal.read({});
      expect(Object.isFrozen(first[0])).toBe(true);
      expect(Object.isFrozen(first[0]!.candidates)).toBe(true);
      expect(Object.isFrozen(first[0]!.candidates![0])).toBe(true);
      try {
        (first[0] as { taskSummary: string }).taskSummary = "poisoned";
      } catch { /* strict-mode throw is fine too */ }
      first.push(rec({ id: "rj-injected" }));
      const second = journal.read({});
      expect(second).toHaveLength(1);
      expect(second[0]!.taskSummary).toBe("[fixture] cache probe");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("kind/model/limit filters apply on cached records", () => {
    const dir = tempDir("ra-jcache-");
    try {
      const path = join(dir, "journal.jsonl");
      const journal = new RoutingJournal(path);
      journal.append(rec({ id: "rj-1", kind: "route", model: "fakelan/tiny", chosen: "fakelan/tiny" }));
      journal.append(rec({ id: "rj-2", kind: "tribunal", model: null, chosen: undefined }));
      journal.append(rec({ id: "rj-3", kind: "route", model: "fakelan/big", chosen: "fakelan/big" }));
      journal.read({}); // warm the cache
      expect(journal.read({ kind: "route" }).map((r) => r.id)).toEqual(["rj-1", "rj-3"]);
      expect(journal.read({ model: "fakelan/big" }).map((r) => r.id)).toEqual(["rj-3"]);
      expect(journal.read({ limit: 1 }).map((r) => r.id)).toEqual(["rj-3"]);
      expect(journal.read({ kind: "route", limit: 1 }).map((r) => r.id)).toEqual(["rj-3"]);
      expect(journal.read({ limit: 0 })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cache is bounded by path count", () => {
    const dirs: string[] = [];
    try {
      for (let i = 0; i < JOURNAL_READ_CACHE_MAX + 4; i++) {
        const dir = tempDir("ra-jcache-bound-");
        dirs.push(dir);
        const journal = new RoutingJournal(join(dir, "journal.jsonl"));
        journal.append(rec());
        expect(journal.read({})).toHaveLength(1);
      }
      expect(routingJournalCacheSize()).toBeLessThanOrEqual(JOURNAL_READ_CACHE_MAX);
    } finally {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("huge journal reads identically twice", () => {
    const dir = tempDir("ra-jcache-");
    try {
      const path = join(dir, "journal.jsonl");
      const lines: string[] = [];
      for (let i = 0; i < 5000; i++) lines.push(JSON.stringify(rec({ id: `rj-huge-${i}` })));
      writeFileSync(path, lines.join("\n") + "\n", "utf-8");
      const journal = new RoutingJournal(path);
      const first = journal.read({});
      const second = journal.read({});
      expect(first).toHaveLength(5000);
      expect(second).toHaveLength(5000);
      expect(second[4999]!.id).toBe("rj-huge-4999");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function writeSummary(dir: string, name: string, model: string, passAt1: number): string {
  mkdirSync(join(dir, "runs"), { recursive: true });
  const path = join(dir, "runs", name);
  writeFileSync(
    path,
    JSON.stringify({
      runId: name.replace("-summary.json", ""),
      suite: "tb",
      model,
      live: true,
      date: "2026-12-14",
      scores: [{ profileId: "glm-5.3", tasks: 12, runsPerTask: 3, passAt1, cleanPassAt1: passAt1, providerErrors: 0, checkUnavailable: 0, cleanTasks: 12, medianTokens: 42000 }],
    }),
    "utf-8",
  );
  return path;
}

describe("capability registry cache", () => {
  test("caller mutation and add() cannot poison the cache", () => {
    const dir = tempDir("ra-rcache-");
    try {
      writeSummary(dir, "run-a-summary.json", "fakelan/model-a", 0.5);
      const first = buildCapabilityRegistry(dir);
      const record = first.get("fakelan/model-a")!;
      record.bestPassAt1 = 0.99;
      record.suites.tb!.passAt1 = 0.99;
      first.add({ ...record, model: "fakelan/injected", profileId: null });
      const second = buildCapabilityRegistry(dir);
      expect(second.get("fakelan/model-a")!.bestPassAt1).toBe(0.5);
      expect(second.get("fakelan/model-a")!.suites.tb!.passAt1).toBe(0.5);
      expect(second.get("fakelan/injected")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("changed summary, new file, and deleted file are seen on the next build", () => {
    const dir = tempDir("ra-rcache-");
    try {
      const path = writeSummary(dir, "run-a-summary.json", "fakelan/model-a", 0.5);
      expect(buildCapabilityRegistry(dir).get("fakelan/model-a")!.bestPassAt1).toBe(0.5);
      writeSummary(dir, "run-a-summary.json", "fakelan/model-a", 0.75);
      bumpMtime(path);
      expect(buildCapabilityRegistry(dir).get("fakelan/model-a")!.bestPassAt1).toBe(0.75);
      const second = writeSummary(dir, "run-b-summary.json", "fakelan/model-b", 0.25);
      expect(buildCapabilityRegistry(dir).get("fakelan/model-b")!.bestPassAt1).toBe(0.25);
      rmSync(second);
      expect(buildCapabilityRegistry(dir).get("fakelan/model-b")).toBeNull();
      expect(buildCapabilityRegistry(dir).get("fakelan/model-a")!.bestPassAt1).toBe(0.75);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("missing dir builds empty; eval-status appearing later is seen", () => {
    const dir = tempDir("ra-rcache-");
    try {
      const benchDir = join(dir, "benchmarks");
      expect(buildCapabilityRegistry(benchDir).size).toBe(0);
      mkdirSync(benchDir, { recursive: true });
      writeFileSync(
        join(benchDir, "eval-status.json"),
        JSON.stringify({
          tuned: {
            "glm-5.3": {
              profileId: "glm-5.3", model: "fakelan/model-a", suite: "pro",
              passAt1: 0.958, runsPerTask: 3, tasksCovered: 12,
              date: "2026-12-14", status: "live-eval",
            },
          },
        }),
        "utf-8",
      );
      const registry = buildCapabilityRegistry(benchDir);
      expect(registry.get("fakelan/model-a")!.suites.pro!.passAt1).toBeCloseTo(0.958);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("corrupt summary is skipped, then its fix is seen", () => {
    const dir = tempDir("ra-rcache-");
    try {
      mkdirSync(join(dir, "runs"), { recursive: true });
      const path = join(dir, "runs", "run-a-summary.json");
      writeFileSync(path, "not json {{{", "utf-8");
      expect(buildCapabilityRegistry(dir).size).toBe(0);
      writeSummary(dir, "run-a-summary.json", "fakelan/model-a", 0.5);
      bumpMtime(path);
      expect(buildCapabilityRegistry(dir).get("fakelan/model-a")!.bestPassAt1).toBe(0.5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("cache is bounded by bench-dir count", () => {
    const dirs: string[] = [];
    try {
      for (let i = 0; i < CAPABILITY_REGISTRY_CACHE_MAX + 4; i++) {
        const dir = tempDir("ra-rcache-bound-");
        dirs.push(dir);
        writeSummary(dir, "run-a-summary.json", "fakelan/model-a", 0.5);
        expect(buildCapabilityRegistry(dir).size).toBe(1);
      }
      expect(capabilityRegistryCacheSize()).toBeLessThanOrEqual(CAPABILITY_REGISTRY_CACHE_MAX);
    } finally {
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    }
  });
});
