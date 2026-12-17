// tests/trend-range-annotation.test.ts — P6.4 trend live-data
// density: a sparkline trend with >=5 LIVE points carries min/max
// annotations (live pass@1 range + live median-token range).
// Recorded points never count toward the threshold and never widen
// the range — they stay grey. Seeded/mocked only, no model runs.

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentTreeStore,
  buildBoardState,
  renderBoard,
  sparklineSvg,
  trendRangeAnnotation,
  TREND_RANGE_MIN_LIVE,
  type BenchTrendPoint,
} from "../src/server/web.ts";

function pt(partial: Partial<BenchTrendPoint> & { passAt1: number }): BenchTrendPoint {
  return {
    runId: "r",
    date: "2026-12-01",
    suite: "tb",
    live: true,
    medianTokens: 800,
    ...partial,
  };
}

const live5: BenchTrendPoint[] = [
  pt({ passAt1: 0.4, medianTokens: 1200 }),
  pt({ passAt1: 0.9, medianTokens: 700 }),
  pt({ passAt1: 0.6, medianTokens: 900 }),
  pt({ passAt1: 0.5, medianTokens: 1000 }),
  pt({ passAt1: 0.75, medianTokens: 800 }),
];

describe("trendRangeAnnotation (P6.4)", () => {
  test("threshold is 5 live points", () => {
    expect(TREND_RANGE_MIN_LIVE).toBe(5);
  });

  test("seeded 5-point live trend renders pass + token min/max", () => {
    expect(trendRangeAnnotation(live5)).toBe("live range pass 40–90% · tok 700–1.2k");
  });

  test("empty and <5 live points get no annotation", () => {
    expect(trendRangeAnnotation([])).toBeNull();
    expect(trendRangeAnnotation(live5.slice(0, 4))).toBeNull();
    expect(trendRangeAnnotation([live5[0]!])).toBeNull();
  });

  test("all-recorded trend never annotates, however dense", () => {
    const rec = live5.map((p) => ({ ...p, live: false }));
    expect(trendRangeAnnotation([...rec, ...rec])).toBeNull();
  });

  test("recorded points neither count toward 5 nor widen the range", () => {
    const recExtreme = pt({ live: false, passAt1: 0.01, medianTokens: 99_000 });
    // 4 live + recorded extremes: still below threshold.
    expect(trendRangeAnnotation([...live5.slice(0, 4), recExtreme, recExtreme])).toBeNull();
    // 5 live + recorded extremes: range is the live range only.
    expect(trendRangeAnnotation([recExtreme, ...live5, recExtreme])).toBe(
      "live range pass 40–90% · tok 700–1.2k",
    );
  });

  test("equal min=max collapses to a flat label, per metric", () => {
    const flat = live5.map((p) => ({ ...p, passAt1: 0.75, medianTokens: 800 }));
    expect(trendRangeAnnotation(flat)).toBe("live range pass 75% flat · tok 800 flat");
    const passFlat = live5.map((p) => ({ ...p, passAt1: 0.75 }));
    expect(trendRangeAnnotation(passFlat)).toBe("live range pass 75% flat · tok 700–1.2k");
  });

  test("NaN/Infinity live values do not count and never print", () => {
    const hostile = [
      ...live5.slice(0, 4),
      pt({ passAt1: Number.NaN, medianTokens: Number.POSITIVE_INFINITY }),
    ];
    expect(trendRangeAnnotation(hostile)).toBeNull();
    const withHostileExtra = [...live5, pt({ passAt1: Number.NaN, medianTokens: Number.NaN })];
    const label = trendRangeAnnotation(withHostileExtra);
    expect(label).toBe("live range pass 40–90% · tok 700–1.2k");
    expect(label).not.toMatch(/NaN|Infinity/);
  });

  test("one hostile metric does not suppress the honest other metric", () => {
    const tokHostile = live5.map((p, i) => (i === 0 ? { ...p, medianTokens: Number.NaN } : p));
    // 5 finite live pass values, only 4 finite live token values.
    expect(trendRangeAnnotation(tokHostile)).toBe("live range pass 40–90%");
  });

  test("huge finite values stay bounded text, pass display clamps to the spark domain", () => {
    const huge = live5.map((p, i) => ({
      ...p,
      passAt1: i === 0 ? 1e9 : p.passAt1,
      medianTokens: i === 0 ? 1e15 : p.medianTokens,
    }));
    const label = trendRangeAnnotation(huge)!;
    expect(label).toContain("pass 50–100%");
    expect(label).not.toMatch(/NaN|Infinity/);
    expect(label.length).toBeLessThan(80);
  });
});

describe("board render: seeded 5-point live trend (P6.4 proof)", () => {
  test("annotation renders in the trend cell; recorded points stay grey", () => {
    const cwd = tmpTracker.dir("ra-trend-range-");
    const runs = join(cwd, "benchmarks", "runs");
    mkdirSync(runs, { recursive: true });
    const summary = (day: string, live: boolean, passAt1: number, medianTokens: number) => ({
      runId: `bench-2026-12-${day}T10-00-00`,
      suite: "tb",
      model: "qwen3-coder-30b",
      live,
      scaffoldVersion: "ra-bench-scaffold-v1",
      date: `2026-12-${day}`,
      scores: [{ profileId: "qwen3-coder-30b", passAt1, passAtK: passAt1, runsPerTask: 3, medianTokens }],
    });
    // One recorded extreme first, then the 5 live points.
    writeFileSync(join(runs, "bench-2026-12-01T10-00-00-summary.json"), JSON.stringify(summary("01", false, 0.01, 99_000)));
    const days = ["02", "03", "04", "05", "06"];
    live5.forEach((p, i) => {
      writeFileSync(
        join(runs, `bench-2026-12-${days[i]}T10-00-00-summary.json`),
        JSON.stringify(summary(days[i]!, true, p.passAt1, p.medianTokens)),
      );
    });

    const state = buildBoardState(new AgentTreeStore(), Date.now(), cwd);
    const row = state.harnessRows.find((r) => r.id === "qwen3-coder-30b");
    expect(row?.trend.length).toBe(6);
    expect(row?.trend.filter((p) => p.live).length).toBe(5);

    const html = renderBoard(state);
    expect(html).toContain('<span class="trend-range">live range pass 40–90% · tok 700–1.2k</span>');
    // Recorded point still grey, live points still live-coloured.
    expect(html).toContain('class="spark-rec-dot"');
    expect(html).toContain('class="spark-live-dot"');
    // Annotation style ships with the page (no unstyled span).
    expect(html).toContain(".trend-cell .trend-range{");
  });

  test("sparkline itself is unchanged: recorded grey, no annotation inside the svg", () => {
    const svg = sparklineSvg(live5, (p) => p.passAt1, [0, 1]);
    expect(svg).not.toContain("live range");
    expect(svg).toContain('class="spark-live"');
  });
});
