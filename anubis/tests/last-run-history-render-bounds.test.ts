import { describe, expect, test } from "bun:test";
import {
  formatLastRun, formatRaFiles, formatRaSummary, formatResultLine,
  formatShow, formatTimings, type LastRun,
} from "../src/last-run.ts";
import { formatHistory } from "../src/history.ts";

// W1-m residual (2026-12-22): last-run/history renders echoed
// stages/models/files/hosts/intent/cwd/timings whole, rows uncapped.
// Proven pre-fix (10K fields x 100 rows): lastRun 6,022,381 chars,
// summary 12,064,285, history 60,218,103; hostile shapes threw.
// Offline only, no model runs.

const big = "x".repeat(10_000);
const hostile = {
  task: big, stages: Array(100).fill(big), models: Array(100).fill(big),
  filesWritten: Array(100).fill("/" + big), hosts: Array(100).fill(big),
  intent: big, cwd: big, ms: 5000, at: 1_700_000_000_000, status: big,
  timings: Array.from({ length: 100 }, () => ({ stage: big, model: big, host: big, ms: 1000 })),
} as unknown as LastRun;

const normal: LastRun = {
  task: "hello", stages: ["thoth", "ptah"], models: ["qwen3.8:latest", "glm-5.2"],
  filesWritten: ["/tmp/hello.py"], hosts: ["251", "cloud"], intent: "code",
  cwd: "/tmp", ms: 12345, at: 1_700_000_000_000,
  timings: [
    { stage: "thoth", model: "qwen3.8:latest", host: "251", ms: 5200 },
    { stage: "ptah", model: "glm-5.2", host: "cloud", ms: 1300 },
  ],
};

describe("last-run/history render bounds", () => {
  test("normal output byte-identical to pre-bound format", () => {
    expect(formatLastRun(normal)).toBe([
      "last: 2023-11-14T22:13:20.000Z", "task: hello",
      "stages: thoth → ptah", "models: qwen3.8:latest, glm-5.2",
      "hosts: 251, cloud", "intent: code", "cwd: /tmp",
      "timings: planner@251=5.2s → builder@cloud=1.3s",
      "files: /tmp/hello.py", "elapsed: 12.3s",
    ].join("\n"));
    expect(formatResultLine({ ...normal, status: "completed" })).toBe(
      "RA RESULT status=completed stages=thoth→ptah models=qwen3.8:latest,glm-5.2 " +
      "files=/tmp/hello.py hosts=251,cloud ms=12345 intent=code cwd=/tmp stages_n=2",
    );
    expect(formatHistory([normal])).toContain("thoth→ptah → hello.py\n   hello");
    expect(formatHistory([])).toContain("No FeverBug full-dev history yet.");
    expect(formatLastRun(null)).toContain("No previous");
  });

  test("hostile fields bounded with truncation named", () => {
    const out = formatLastRun(hostile);
    expect(out.length).toBeLessThan(400_000);
    expect(out).toContain("[truncated in last-run render: 10000 chars total]");
    expect(out).toContain("[task truncated in last-run render: 10000 chars total]");
    expect(formatRaSummary(hostile).length).toBeLessThan(800_000);
    expect(formatResultLine(hostile).length).toBeLessThan(300_000);
    expect(formatRaFiles(hostile).length).toBeLessThan(100_000);
    expect(formatTimings(hostile.timings!).length).toBeLessThan(150_000);
    const hist = formatHistory(Array(20).fill(hostile));
    expect(hist.length).toBeLessThan(600_000);
    expect(hist).toContain("truncated in last-run render");
  });

  test("row floods capped with omission named", () => {
    const flood = {
      ...normal,
      stages: Array(5000).fill("thoth"), filesWritten: Array(5000).fill("/tmp/a.py"),
      timings: Array.from({ length: 5000 }, () => ({ stage: "thoth", model: "m", host: "251", ms: 1 })),
    } as LastRun;
    expect(formatLastRun(flood)).toContain("+4900 more omitted in last-run render");
    expect(formatRaFiles(flood)).toContain("+4900 more omitted in last-run render");
    expect(formatTimings(flood.timings!)).toContain("+4900 more omitted in last-run render");
    const hist = formatHistory(Array(500).fill(normal));
    expect(hist).toContain("+400 more runs omitted in history render");
    expect(hist.length).toBeLessThan(100_000);
  });

  test("hostile shapes render, never throw", () => {
    for (const v of [null, undefined, {}, { task: 1, stages: "x", at: NaN, ms: Infinity }]) {
      expect(() => formatLastRun(v as never)).not.toThrow();
      expect(() => formatRaSummary(v as never)).not.toThrow();
      expect(() => formatResultLine(v as never)).not.toThrow();
      expect(() => formatRaFiles(v as never)).not.toThrow();
      expect(() => formatShow(v as never, 1e9)).not.toThrow();
    }
    expect(() => formatHistory(null as never)).not.toThrow();
    expect(() => formatHistory([{}, null, 42] as never)).not.toThrow();
    expect(() => formatTimings(null as never)).not.toThrow();
    expect(formatShow(normal, -5)).toContain("show");
    expect(formatLastRun({ ...normal, task: "" })).toContain("task: \n");
  });
});
