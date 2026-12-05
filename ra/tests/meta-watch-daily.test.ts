// tests/meta-watch-daily.test.ts — P5.3 remainder: the meta-watch
// live invocation. Config validation, previous-snapshot resolution,
// and an end-to-end daily run against a fixture ranking page shaped
// like the real BenchLeader usage page (models table + apps table +
// 30-day duplicate table): apps never enter a model snapshot, the
// first table wins duplicates, movement measures against the seeded
// previous day, and a failed fetch saves no snapshot.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MetaWatchConfigError,
  formatDailyReport,
  loadPreviousSnapshot,
  loadSourcesConfig,
  runDailyMetaWatch,
  saveSnapshot,
  snapshotPath,
  type MetaWatchSourcesConfig,
  type SavedSnapshot,
} from "../src/meta-watch/daily.ts";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeConfig(dir: string, body: unknown): string {
  const path = join(dir, "sources.json");
  writeFileSync(path, JSON.stringify(body));
  return path;
}

const VALID = {
  version: 1,
  threshold: 3,
  fetchTimeoutMs: 5_000,
  sources: [{ board: "usage", name: "fixture usage", url: "https://example.com/usage" }],
};

describe("meta-watch sources config", () => {
  test("shipped config loads: usage board on BenchLeader, https", () => {
    const cfg = loadSourcesConfig(join(import.meta.dir, "..", "..", "workflows", "meta-watch.sources.json"));
    expect(cfg.sources.length).toBe(1);
    expect(cfg.sources[0]!.board).toBe("usage");
    expect(cfg.sources[0]!.url).toBe("https://www.benchleader.com/usage");
    expect(cfg.threshold).toBe(3);
  });

  test("valid config loads; loopback http allowed for fixtures", () => {
    const dir = tmp("ra-mw-cfg-");
    try {
      const cfg = loadSourcesConfig(writeConfig(dir, VALID));
      expect(cfg.sources[0]!.board).toBe("usage");
      const local = loadSourcesConfig(
        writeConfig(dir, { ...VALID, sources: [{ board: "usage", name: "fx", url: "http://127.0.0.1:9999/usage" }] }),
      );
      expect(local.sources[0]!.url).toContain("127.0.0.1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("rejects by name: missing file, non-https, duplicate board, empty sources, bad slug", () => {
    const dir = tmp("ra-mw-cfg-");
    try {
      expect(() => loadSourcesConfig(join(dir, "nope.json"))).toThrow(MetaWatchConfigError);
      expect(() => loadSourcesConfig(join(dir, "nope.json"))).toThrow("file not found");
      const http = writeConfig(dir, { ...VALID, sources: [{ board: "usage", name: "x", url: "http://example.com/usage" }] });
      expect(() => loadSourcesConfig(http)).toThrow("expected https");
      const dup = writeConfig(dir, {
        ...VALID,
        sources: [
          { board: "usage", name: "a", url: "https://example.com/a" },
          { board: "usage", name: "b", url: "https://example.com/b" },
        ],
      });
      expect(() => loadSourcesConfig(dup)).toThrow("duplicate board 'usage'");
      const empty = writeConfig(dir, { ...VALID, sources: [] });
      expect(() => loadSourcesConfig(empty)).toThrow("non-empty array");
      const slug = writeConfig(dir, { ...VALID, sources: [{ board: "Usage Board", name: "x", url: "https://example.com/u" }] });
      expect(() => loadSourcesConfig(slug)).toThrow("lowercase slug");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function seed(storeDir: string, date: string, rows: SavedSnapshot["rows"]): void {
  saveSnapshot(storeDir, {
    board: "usage",
    date,
    url: "https://example.com/usage",
    fetchedAt: `${date}T00:00:00.000Z`,
    runId: null,
    delta: null,
    verdict: null,
    note: "test seed",
    rows,
  });
}

describe("previous snapshot resolution", () => {
  test("picks the latest date strictly before today; same-day and future ignored", () => {
    const store = tmp("ra-mw-store-");
    try {
      seed(store, "2026-12-01", [{ model: "A", rank: 1, source: "fx" }]);
      seed(store, "2026-12-04", [{ model: "B", rank: 1, source: "fx" }]);
      seed(store, "2026-12-05", [{ model: "C", rank: 1, source: "fx" }]);
      seed(store, "2026-12-09", [{ model: "D", rank: 1, source: "fx" }]);
      const prev = loadPreviousSnapshot(store, "usage", "2026-12-05");
      expect(prev?.date).toBe("2026-12-04");
      expect(prev?.rows[0]!.model).toBe("B");
      expect(loadPreviousSnapshot(store, "usage", "2026-12-01")).toBeNull();
      expect(loadPreviousSnapshot(store, "missing-board", "2026-12-05")).toBeNull();
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  test("corrupt snapshot file reads as no baseline, never throws", () => {
    const store = tmp("ra-mw-store-");
    try {
      seed(store, "2026-12-04", [{ model: "B", rank: 1, source: "fx" }]);
      writeFileSync(snapshotPath(store, "usage", "2026-12-04"), "{not json");
      expect(loadPreviousSnapshot(store, "usage", "2026-12-05")).toBeNull();
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });
});

// A ranking page shaped like BenchLeader's usage page: an apps
// table (header names App), the 7-day models table (header names
// Model), then a 30-day models table repeating models at different
// ranks. Only the first models table may contribute rows.
function startRankingFixture() {
  const server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/usage") {
        return new Response(
          `<html><body>
          <table><tr><th>#</th><th>App</th><th>Tokens</th></tr>
            <tr><td>1</td><td>Claude Code</td><td>13.8T</td></tr>
            <tr><td>2</td><td>Kilo Code</td><td>9.1T</td></tr></table>
          <table><tr><th>#</th><th>Model</th><th>Share</th></tr>
            <tr><td>3</td><td>Claude Opus 4.5</td><td>9.0%</td></tr>
            <tr><td>2</td><td>Gemini 3 Pro</td><td>11.0%</td></tr>
            <tr><td>6</td><td>GPT-5.5</td><td>4.0%</td></tr></table>
          <table><tr><th>#</th><th>Model</th><th>Share</th></tr>
            <tr><td>9</td><td>Claude Opus 4.5</td><td>7.0%</td></tr>
            <tr><td>1</td><td>Gemini 3 Pro</td><td>12.0%</td></tr></table>
          </body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      }
      if (url.pathname === "/big") {
        // 40-row board: the rows JSON is ~2.4 KB — beyond the
        // ~1200-char step-summary compression that ate the first
        // live fetch. The file channel must carry all 40.
        const rows = Array.from({ length: 40 }, (_, i) => `<tr><td>${i + 1}</td><td>Model ${i + 1}</td><td>1.0%</td></tr>`).join("\n");
        return new Response(`<html><body><table><tr><th>#</th><th>Model</th><th>Share</th></tr>${rows}</table></body></html>`, {
          headers: { "Content-Type": "text/html" },
        });
      }
      if (url.pathname === "/empty") {
        // Page shape changed: no Model table at all (apps only).
        return new Response(
          `<html><body><table><tr><th>#</th><th>App</th></tr><tr><td>1</td><td>Claude Code</td></tr></table></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      }
      return new Response("not found", { status: 404 });
    },
  });
  return { base: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

function fixtureConfig(base: string): MetaWatchSourcesConfig {
  return {
    version: 1,
    threshold: 3,
    fetchTimeoutMs: 5_000,
    sources: [{ board: "usage", name: "fixture usage", url: `${base}/usage` }],
  };
}

describe("daily run (fixture ranking page)", () => {
  test("apps excluded, first models table wins, movement vs seeded previous, snapshot saved", async () => {
    const fx = startRankingFixture();
    const store = tmp("ra-mw-store-");
    const runs = tmp("ra-mw-runs-");
    const cwd = tmp("ra-mw-cwd-");
    try {
      seed(store, "2026-12-04", [
        { model: "Claude Opus 4.5", rank: 8, source: "fixture" },
        { model: "Gemini 3 Pro", rank: 2, source: "fixture" },
        { model: "GPT-5.5", rank: 5, source: "fixture" },
      ]);
      const results = await runDailyMetaWatch({ config: fixtureConfig(fx.base), date: "2026-12-05", storeDir: store, runsDir: runs, cwd });
      expect(results.length).toBe(1);
      const r = results[0]!;
      expect(r.status).toBe("completed");
      expect(r.rows).toBe(3);
      expect(r.delta).toBe(5); // Opus 4.5: 8 -> 3
      expect(r.verdict).toBe("above");
      expect(r.result).toContain("meta-watch: ranking movement above threshold");

      const saved = JSON.parse(readFileSync(snapshotPath(store, "usage", "2026-12-05"), "utf8")) as SavedSnapshot;
      expect(saved.runId).toBe(r.runId);
      expect(saved.delta).toBe(5);
      expect(saved.note).toContain("movement vs 2026-12-04");
      const opus = saved.rows.find((row) => row.model === "Claude Opus 4.5")!;
      expect(opus.rank).toBe(3); // 7-day table wins over the 30-day duplicate (9)
      expect(saved.rows.some((row) => row.model === "Claude Code")).toBe(false); // apps table never enters
      expect(saved.rows.some((row) => row.model === "Kilo Code")).toBe(false);

      // Same-day re-run: baseline is still 2026-12-04 (today's own
      // snapshot is never its own previous) — same verdict, one file.
      const again = await runDailyMetaWatch({ config: fixtureConfig(fx.base), date: "2026-12-05", storeDir: store, runsDir: runs, cwd });
      expect(again[0]!.delta).toBe(5);
      expect(again[0]!.verdict).toBe("above");
    } finally {
      fx.stop();
      rmSync(store, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("404 board: failed by name, no snapshot saved, other boards unaffected", async () => {
    const fx = startRankingFixture();
    const store = tmp("ra-mw-store-");
    const runs = tmp("ra-mw-runs-");
    const cwd = tmp("ra-mw-cwd-");
    try {
      const config: MetaWatchSourcesConfig = {
        version: 1,
        threshold: 3,
        fetchTimeoutMs: 5_000,
        sources: [
          { board: "broken", name: "missing page", url: `${fx.base}/missing` },
          { board: "usage", name: "fixture usage", url: `${fx.base}/usage` },
        ],
      };
      const results = await runDailyMetaWatch({ config, date: "2026-12-05", storeDir: store, runsDir: runs, cwd });
      const broken = results.find((r) => r.board === "broken")!;
      expect(broken.status).toBe("failed");
      expect(broken.error).toContain("snapshot-fetch:");
      expect(broken.error).toContain("HTTP 404");
      expect(broken.snapshotPath).toBeNull();
      expect(existsSync(snapshotPath(store, "broken", "2026-12-05"))).toBe(false);
      const usage = results.find((r) => r.board === "usage")!;
      expect(usage.status).toBe("completed");
      expect(existsSync(snapshotPath(store, "usage", "2026-12-05"))).toBe(true);
      const report = formatDailyReport(results);
      expect(report).toContain("meta-watch broken: FAILED");
      expect(report).toContain("meta-watch usage: completed");
    } finally {
      fx.stop();
      rmSync(store, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("40-row board survives whole: file channel beats the summary cap", async () => {
    const fx = startRankingFixture();
    const store = tmp("ra-mw-store-");
    const runs = tmp("ra-mw-runs-");
    const cwd = tmp("ra-mw-cwd-");
    try {
      const previous = Array.from({ length: 40 }, (_, i) => ({
        model: `Model ${i + 1}`,
        rank: i === 0 ? 40 : i + 1,
        source: "fixture",
      }));
      seed(store, "2026-12-04", previous);
      const config: MetaWatchSourcesConfig = {
        version: 1,
        threshold: 3,
        fetchTimeoutMs: 5_000,
        sources: [{ board: "usage", name: "big fixture", url: `${fx.base}/big` }],
      };
      const results = await runDailyMetaWatch({ config, date: "2026-12-05", storeDir: store, runsDir: runs, cwd });
      expect(results[0]!.status).toBe("completed");
      expect(results[0]!.rows).toBe(40);
      expect(results[0]!.delta).toBe(39); // Model 1: 40 -> 1
      expect(results[0]!.verdict).toBe("above");
      const saved = JSON.parse(readFileSync(snapshotPath(store, "usage", "2026-12-05"), "utf8")) as SavedSnapshot;
      expect(saved.rows.length).toBe(40);
      expect(saved.rows.find((r) => r.model === "Model 40")!.rank).toBe(40);
    } finally {
      fx.stop();
      rmSync(store, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("zero-row fetch fails by name and saves no snapshot (page shape changed)", async () => {
    const fx = startRankingFixture();
    const store = tmp("ra-mw-store-");
    const runs = tmp("ra-mw-runs-");
    const cwd = tmp("ra-mw-cwd-");
    try {
      const config: MetaWatchSourcesConfig = {
        version: 1,
        threshold: 3,
        fetchTimeoutMs: 5_000,
        sources: [{ board: "usage", name: "empty fixture", url: `${fx.base}/empty` }],
      };
      const results = await runDailyMetaWatch({ config, date: "2026-12-05", storeDir: store, runsDir: runs, cwd });
      expect(results[0]!.status).toBe("failed");
      expect(results[0]!.error).toContain("fetched 0 rows");
      expect(results[0]!.snapshotPath).toBeNull();
      expect(existsSync(snapshotPath(store, "usage", "2026-12-05"))).toBe(false);
    } finally {
      fx.stop();
      rmSync(store, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  test("no previous snapshot: baseline day completes and says movement is unmeasurable", async () => {
    const fx = startRankingFixture();
    const store = tmp("ra-mw-store-");
    const runs = tmp("ra-mw-runs-");
    const cwd = tmp("ra-mw-cwd-");
    try {
      const results = await runDailyMetaWatch({ config: fixtureConfig(fx.base), date: "2026-12-05", storeDir: store, runsDir: runs, cwd });
      expect(results[0]!.status).toBe("completed");
      const saved = JSON.parse(readFileSync(snapshotPath(store, "usage", "2026-12-05"), "utf8")) as SavedSnapshot;
      expect(saved.note).toContain("no previous snapshot");
      expect(saved.rows.length).toBe(3);
    } finally {
      fx.stop();
      rmSync(store, { recursive: true, force: true });
      rmSync(runs, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
