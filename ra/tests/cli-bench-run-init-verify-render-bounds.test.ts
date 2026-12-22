import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  formatBenchCoderFirstCli,
  formatBenchRunCli,
  formatInitDoctorCli,
  formatVerifyLinesCli,
} from "../src/cli-output.ts";

const H = "x".repeat(100_000);
const many = (n: number) => Array.from({ length: n }, () => H);
const score = { profileId: "qwen4", passAt1: 0.5, runsPerTask: 3, passAtK: 0.75, unexecutableExact: { rate: 0.1 }, medianTokens: 100, medianWallMs: 200, totalCostUsd: 0.123456 };
const summary = { runId: "bench-1", suite: "tb", model: "m1", live: false, scaffoldVersion: "v9", scores: [score], transitions: [{ profileId: "qwen4", tuned: true, reason: "earned" }] };

describe("cli bench-run/init-doctor/verify render bounds (W1-m)", () => {
  test("normal bench run + coder-first byte-identical", () => {
    expect(formatBenchRunCli(summary)).toBe([
      "bench-1 · tb · m1 · recorded · scaffold v9",
      "  qwen4                  pass@1 50.0% · pass@3 75.0% · median 100 tok / 200ms · $0.1235",
      "  tuned[qwen4]: YES — earned",
      "rows: benchmarks/runs/bench-1.jsonl · summary: benchmarks/runs/bench-1-summary.json",
    ].join("\n"));
    expect(formatBenchRunCli({ ...summary, partial: true, completedCells: 2, totalCells: 5, live: true }))
      .toContain("  PARTIAL 2/5 cells — resume with: ra bench run --resume bench-1 --live");
    expect(formatBenchCoderFirstCli({ summaries: [summary], rows: [{ pass: true }, { pass: false }], stoppedReason: "budget" })).toBe([
      "bench-1 · tb · m1 · recorded",
      "  qwen4                  pass@1 50.0% · pass@3 75.0% · unexec 10.0% (exact) · median 100 tok / 200ms · $0.1235",
      "  tuned[qwen4]: YES — earned",
      "coder-first: 1 group(s) · 2 rows · 1 pass · stopped: budget",
    ].join("\n"));
    const proxy = { ...summary, scores: [{ ...score, unexecutableExact: undefined, unexecutable: { rate: 0.2 } }] };
    expect(formatBenchCoderFirstCli({ summaries: [proxy], rows: [] })).toContain("unexec 20.0% (proxy)");
    const none = { ...summary, scores: [{ ...score, unexecutableExact: undefined }] };
    expect(formatBenchCoderFirstCli({ summaries: [none], rows: [] })).toContain("unexec n/a");
  });

  test("normal init doctor + verify byte-identical", () => {
    expect(formatInitDoctorCli([{ id: "a", status: "pass" }, { id: "b", status: "fail" }, { id: "c", status: "fail" }]))
      .toBe("  doctor: 1/3 checks pass — failing: b, c (run ra doctor for fixes)");
    expect(formatInitDoctorCli([{ id: "a", status: "pass" }])).toBe("  doctor: 1/1 checks pass");
    expect(formatVerifyLinesCli(["ok one", "ok two"])).toBe("ok one\nok two");
    expect(formatVerifyLinesCli([])).toBe("");
  });

  test("hostile bench summaries bounded + omission named", () => {
    const hostile = { runId: H, suite: H, model: H, live: true, scaffoldVersion: H, partial: true, completedCells: 1, totalCells: 2,
      scores: many(1000).map(() => ({ ...score, profileId: H })),
      transitions: many(1000).map(() => ({ profileId: H, tuned: false, reason: H })) };
    const run = formatBenchRunCli(hostile);
    expect(run.length).toBeLessThan(600_000);
    expect(run).toContain("truncated in bench run render");
    expect(run).toContain("Showing 100 of 1000 score rows");
    expect(run).toContain("Showing 100 of 1000 transitions");
    const coder = formatBenchCoderFirstCli({ summaries: many(1000).map(() => hostile), rows: many(10).map(() => ({ pass: true })), stoppedReason: H });
    expect(coder.length).toBeLessThan(4_000_000);
    expect(coder).toContain("Showing 10 of 1000 groups");
    expect(coder).toContain("coder-first: 1000 group(s) · 10 rows · 10 pass");
  });

  test("hostile init doctor + verify bounded, hostile shapes no crash", () => {
    const doc = formatInitDoctorCli(many(1000).map(() => ({ id: H, status: "fail" })));
    expect(doc.length).toBeLessThan(100_000);
    expect(doc).toContain("900 more failing checks omitted in init doctor render");
    const ver = formatVerifyLinesCli(many(1000));
    expect(ver.length).toBeLessThan(300_000);
    expect(ver).toContain("Showing 100 of 1000 verify lines");
    for (const bad of [null, undefined, {}, { scores: "x", transitions: 7 }, 42]) {
      expect(() => formatBenchRunCli(bad)).not.toThrow();
      expect(() => formatBenchCoderFirstCli(bad)).not.toThrow();
    }
    expect(() => formatInitDoctorCli("x")).not.toThrow();
    expect(() => formatVerifyLinesCli(null)).not.toThrow();
    expect(formatInitDoctorCli(null)).toBe("  doctor: 0/0 checks pass");
  });

  test("cli.ts wires formatters, no inline hostile loops/joins left", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    expect(cli).toContain("formatBenchCoderFirstCli(result)");
    expect(cli).toContain("formatBenchRunCli(summary)");
    expect(cli).toContain("formatInitDoctorCli(doctor.checks)");
    expect(cli.split("formatVerifyLinesCli(").length - 1).toBe(5);
    expect(cli).not.toContain("for (const s of summary.scores)");
    expect(cli).not.toContain("failed.map((c) => c.id).join");
    expect(cli).not.toContain("lines.join");
    expect(cli).not.toContain("verification.lines.join");
  });
});
