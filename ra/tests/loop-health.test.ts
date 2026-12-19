// P6.5 loop health surface: read-only aggregator + Board render +
// daemon route registration. Hostile disk records must degrade to
// honest empty + corrupt counts, never invented numbers.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLoopHealth, LOOP_HEALTH_FILE_BYTES } from "../src/meta-watch/loop-health.ts";
import { BOARD_CSS, renderLoopHealth } from "../src/server/web.ts";
import { allowedMethods, DAEMON_ROUTES } from "../src/server/daemon.ts";

function fixture(): string {
  return mkdtempSync(join(tmpdir(), "ra-loop-health-"));
}
function snap(root: string, board: string, date: string, extra: Record<string, unknown> = {}): void {
  const dir = join(root, "benchmarks", "meta-watch", board);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${date}.json`), JSON.stringify({
    board, date, url: "https://example.invalid/x", fetchedAt: `${date}T12:00:00.000Z`,
    runId: `wf-${date}`, delta: 1, verdict: "below", note: "SECRET-NOTE",
    rows: [{ model: "m", rank: 1, source: "s" }], ...extra,
  }));
}
function proposal(root: string, id: string, extra: Record<string, unknown> = {}): void {
  const dir = join(root, "benchmarks", "proposals");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({
    id, profileId: "qwen4", createdAt: "2026-12-18T10:00:00.000Z", status: "proposed",
    live: false, totalFailures: 3, candidate: { secret: "SECRET-CANDIDATE" }, notes: ["SECRET-NOTE"], ...extra,
  }));
}

describe("readLoopHealth", () => {
  test("missing dirs -> honest empty, no throw", () => {
    const root = fixture();
    try {
      expect(readLoopHealth(root)).toEqual({
        lastRun: null, boards: [], boardsTotal: 0, candidatesQueued: 0,
        gatePending: [], gatePendingTotal: 0, proposalsTotal: 0, corrupt: 0,
      });
      expect(readLoopHealth(join(root, "does-not-exist")).lastRun).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("latest per board, last run, candidates = above verdicts only", () => {
    const root = fixture();
    try {
      snap(root, "usage", "2026-12-07", { verdict: "above", delta: 9 });
      snap(root, "usage", "2026-12-08", { verdict: "below", delta: 2, rows: [{}, {}, {}] });
      snap(root, "coding", "2026-12-06", { verdict: "above", delta: 5, fetchedAt: "2026-12-09T01:00:00.000Z" });
      const h = readLoopHealth(root);
      expect(h.boardsTotal).toBe(2);
      expect(h.candidatesQueued).toBe(1); // usage latest is below; coding above
      expect(h.lastRun?.board).toBe("coding"); // newest fetchedAt wins
      const usage = h.boards.find((b) => b.board === "usage")!;
      expect(usage).toMatchObject({ date: "2026-12-08", rows: 3, delta: 2, verdict: "below", snapshots: 2 });
      expect(JSON.stringify(h)).not.toContain("SECRET");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("gate pending = proposed only, newest first, totals honest", () => {
    const root = fixture();
    try {
      proposal(root, "prop-a", { createdAt: "2026-12-17T10:00:00.000Z" });
      proposal(root, "prop-b", { createdAt: "2026-12-18T10:00:00.000Z", live: true });
      proposal(root, "prop-c", { status: "applied" });
      proposal(root, "prop-d", { status: "reverted" });
      const h = readLoopHealth(root);
      expect(h.proposalsTotal).toBe(4);
      expect(h.gatePendingTotal).toBe(2);
      expect(h.gatePending.map((p) => p.id)).toEqual(["prop-b", "prop-a"]);
      expect(JSON.stringify(h)).not.toContain("SECRET");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("corrupt/hostile records counted + skipped, valid neighbours survive", () => {
    const root = fixture();
    try {
      snap(root, "usage", "2026-12-08");
      const dir = join(root, "benchmarks", "meta-watch", "usage");
      writeFileSync(join(dir, "2026-12-09.json"), "{not json");
      writeFileSync(join(dir, "2026-12-10.json"), JSON.stringify({ board: "other", date: "2026-12-10" }));
      writeFileSync(join(dir, "2026-12-11.json"), JSON.stringify({
        board: "usage", date: "2026-12-11", fetchedAt: "not-a-date", delta: "x", verdict: "sideways", rows: "no", runId: 7,
      }));
      writeFileSync(join(dir, "notes.json"), "{}"); // not a date file: ignored, not corrupt
      proposal(root, "prop-ok");
      const pdir = join(root, "benchmarks", "proposals");
      writeFileSync(join(pdir, "prop-bad.json"), JSON.stringify({ id: "x", status: "proposed" }));
      writeFileSync(join(pdir, "prop-arr.json"), "[1,2,3]");
      const h = readLoopHealth(root);
      expect(h.corrupt).toBe(5);
      expect(h.boardsTotal).toBe(1);
      expect(h.lastRun?.date).toBe("2026-12-08");
      expect(h.gatePendingTotal).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("oversize file counts corrupt without parsing; null delta/verdict honest", () => {
    const root = fixture();
    try {
      snap(root, "usage", "2026-12-08", { delta: null, verdict: null, runId: null });
      const dir = join(root, "benchmarks", "meta-watch", "usage");
      writeFileSync(join(dir, "2026-12-09.json"), " ".repeat(LOOP_HEALTH_FILE_BYTES + 1));
      const h = readLoopHealth(root);
      expect(h.corrupt).toBe(1);
      expect(h.lastRun).toMatchObject({ delta: null, verdict: null, runId: null });
      expect(h.candidatesQueued).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test("real repo records read back (usage board on disk)", () => {
    const h = readLoopHealth(join(import.meta.dir, "..", ".."));
    expect(h.boardsTotal).toBeGreaterThanOrEqual(1);
    expect(h.lastRun?.board).toBe("usage");
    expect(h.corrupt).toBe(0);
  });
});

describe("renderLoopHealth", () => {
  test("empty + null states are honest, section anchored", () => {
    expect(renderLoopHealth(null)).toContain("unavailable");
    const html = renderLoopHealth(readLoopHealth(join(tmpdir(), "ra-loop-health-absent-xyz")));
    expect(html).toContain('id="loop-health-section"');
    expect(html).toContain("no meta-watch run on disk yet");
    expect(html).toContain("No proposals awaiting the gate");
    expect(html).toContain("apply-proposal");
  });

  test("hostile strings escaped; counts shown", () => {
    const html = renderLoopHealth({
      lastRun: { board: "usage", date: "2026-12-08", fetchedAt: "2026-12-08T12:00:00.000Z", delta: 2, verdict: "below", rows: 26, runId: "wf-1", snapshots: 5 },
      boards: [{ board: "<script>x</script>", date: "2026-12-08", fetchedAt: "2026-12-08T12:00:00.000Z", delta: null, verdict: "above", rows: 1, runId: null, snapshots: 1 }],
      boardsTotal: 1, candidatesQueued: 1,
      gatePending: [{ id: '"><img src=x>', profileId: "qwen4", createdAt: "2026-12-18T10:00:00.000Z", live: false, totalFailures: 3 }],
      gatePendingTotal: 1, proposalsTotal: 2, corrupt: 1,
    });
    expect(html).not.toContain("<script>x</script>");
    expect(html).not.toContain('"><img');
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("1 corrupt record(s) skipped");
    expect(html).toContain("recorded/synthetic");
    expect(html).toContain("/api/loop-health");
  });
});

describe("narrow CSS", () => {
  test("stacked-card rules scoped to the section", () => {
    expect(BOARD_CSS).toContain("#loop-health-section td::before{content:attr(data-label)");
    expect(BOARD_CSS).toContain("#loop-health-section .table-scroll-inner{overflow-x:visible}");
  });
});

describe("daemon route", () => {
  test("/api/loop-health is a known GET route", () => {
    expect(DAEMON_ROUTES["/api/loop-health"]).toEqual(["GET"]);
    expect(allowedMethods("/api/loop-health")).toContain("GET");
  });
});
