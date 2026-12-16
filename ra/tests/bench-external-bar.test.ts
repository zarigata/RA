// tests/bench-external-bar.test.ts — P11.5 Qwen4 external bar
// (director order 2026-12-16; HF harness-hub brief).
//
// Pins: record integrity vs the brief numbers, external/theirs
// labelling on every record and in every formatted output,
// comparability-guarded beat/match/below, every not-comparable
// reason, mock/recorded/dry-run refusal (provenance law), null-cost
// honesty (never zero, never an efficiency win), and the hostile
// matrix (NaN, >1 rates, negative cost, huge strings, secrets
// scrubbed from echoes). No live runs, no model calls.

import { describe, expect, test } from "bun:test";
import {
  qwen4ExternalBar, formatExternalBar, evaluateExternalBar,
  formatExternalBarEvaluation, isQwen4BarModel, EXTERNAL_LABEL,
  type CandidateSummary,
} from "../src/bench/external-bar.ts";

const SECRET = "sk-" + "A".repeat(32);

function comparable(patch: Partial<CandidateSummary> = {}): CandidateSummary {
  return {
    model: "Qwen4-35B-A3B", effort: "high",
    suite: "terminal-bench-2.1+deepswe-1.1", taskSetEquivalent: true,
    lane: "live", macroResolve: 0.65, costUsd: 0.04,
    passAll3: 0.5, taskCount: 120, attemptsPerTask: 3,
    ...patch,
  };
}

describe("external bar record (brief integrity + labelling)", () => {
  test("score/efficiency/context rows match the brief exactly", () => {
    const bar = qwen4ExternalBar();
    const by = Object.fromEntries(bar.rows.map((r) => [r.harness, r]));
    expect(by["claude-code"]).toMatchObject({
      role: "score-bar", macroResolve: 0.619, costUsdReported: 0.053,
      tokensReported: 11_900_000, passAll3: 0.447,
    });
    expect(by["pi"]).toMatchObject({
      role: "efficiency-bar", macroResolve: 0.536, costUsdReported: 0.019,
      tokensReported: 4_300_000, passAll3: null,
    });
    expect(by["openhands"]).toMatchObject({ macroResolve: 0.615, costUsdReported: 0.035, tokensReported: 7_600_000 });
    expect(by["deepseek-harness"]).toMatchObject({ macroResolve: 0.601, costUsdReported: null });
    expect(by["mistral-vibe"]).toMatchObject({ macroResolve: 0.481, costUsdReported: null });
    expect(bar.model).toEqual({ id: "Qwen4-35B-A3B", boardVariant: "Qwen4-35B-A3B-FP8", effort: "high" });
    expect(bar.method.benchmarks).toEqual(["Terminal-Bench 2.1", "DeepSWE v1.1"]);
    expect(bar.method.runner).toBe("Harbor");
    expect(bar.method.attemptsPerTask).toBe(3);
    expect(bar.source.dataGenerated).toBe("2026-12-16");
  });

  test("every record carries external:true + provenance; unknown is null never zero", () => {
    const bar = qwen4ExternalBar();
    expect(bar.external).toBe(true);
    expect(bar.label).toBe(EXTERNAL_LABEL);
    expect(bar.provenance).toContain("harness-hub");
    for (const r of bar.rows) {
      expect(r.external).toBe(true);
      expect(r.provenance).toContain("2026-12-16");
      expect(r.costUsdReported).not.toBe(0);
      expect(r.passAll3).not.toBe(0);
    }
  });

  test("fresh copy each call — mutation cannot poison the canonical bar", () => {
    const a = qwen4ExternalBar();
    a.rows[0]!.macroResolve = 0.001;
    expect(qwen4ExternalBar().rows[0]!.macroResolve).toBe(0.619);
  });

  test("formatter: label rides header, every row, and footer; no bare numbers", () => {
    const text = formatExternalBar();
    const lines = text.split("\n");
    expect(lines[0]).toContain(EXTERNAL_LABEL);
    for (const line of lines.filter((l) => l.includes("macro 0."))) {
      expect(line).toContain(EXTERNAL_LABEL);
    }
    expect(text).toContain("0.619");
    expect(text).toContain("$0.019");
    expect(text).toContain("null, never zero");
    expect(text).toContain("director budget");
    expect(text).not.toContain("RA measured");
  });
});

describe("comparability-guarded evaluator", () => {
  test("comparable live candidate: beat / match (board precision) / below", () => {
    const beat = evaluateExternalBar(comparable({ macroResolve: 0.65 }));
    expect(beat.verdict).toBe("beat");
    expect(beat.comparable).toBe(true);
    expect(beat.reasons).toEqual([]);
    expect(beat.deltaMacro).toBeCloseTo(0.031, 6);
    expect(beat.scoreBar).toMatchObject({ harness: "claude-code", macroResolve: 0.619, external: true });

    expect(evaluateExternalBar(comparable({ macroResolve: 0.619 })).verdict).toBe("match");
    expect(evaluateExternalBar(comparable({ macroResolve: 0.6194 })).verdict).toBe("match");
    const below = evaluateExternalBar(comparable({ macroResolve: 0.6 }));
    expect(below.verdict).toBe("below");
    expect(below.deltaMacro).toBeCloseTo(-0.019, 6);
  });

  test("efficiency vs pi bar: beat/match/above at board precision", () => {
    expect(evaluateExternalBar(comparable({ costUsd: 0.01 })).efficiency.verdict).toBe("beat");
    expect(evaluateExternalBar(comparable({ costUsd: 0.019 })).efficiency.verdict).toBe("match");
    expect(evaluateExternalBar(comparable({ costUsd: 0.04 })).efficiency.verdict).toBe("above");
    const ev = evaluateExternalBar(comparable());
    expect(ev.efficiency).toMatchObject({ barHarness: "pi", barCostUsd: 0.019, external: true });
  });

  test("unknown cost stays null, verdict unknown — never zero, never a win", () => {
    for (const patch of [{ costUsd: null }, { costUsd: undefined }]) {
      const ev = evaluateExternalBar(comparable(patch));
      expect(ev.verdict).toBe("beat"); // score still judgeable
      expect(ev.efficiency.verdict).toBe("unknown");
      expect(ev.efficiency.candidateCostUsd).toBeNull();
      expect(ev.candidate.costUsd).toBeNull();
      expect(ev.efficiency.reasons.join(" ")).toContain("cost-unknown");
    }
  });

  test("mock/recorded/dry-run/missing lane can NEVER beat/match, however high", () => {
    for (const lane of ["mock", "recorded", "dry-run", "LIVE-ish", undefined]) {
      const ev = evaluateExternalBar(comparable({ lane, macroResolve: 1, costUsd: 0 }));
      expect(ev.verdict).toBe("not-comparable");
      expect(ev.comparable).toBe(false);
      expect(ev.deltaMacro).toBeNull();
      expect(ev.efficiency.verdict).toBe("not-comparable");
      expect(ev.reasons.join(" ")).toContain("lane-not-live");
    }
  });

  test("every not-comparable reason is named", () => {
    const cases: Array<[Partial<CandidateSummary>, string]> = [
      [{ model: "Qwen4-9B" }, "model-mismatch"],
      [{ model: "glm-5.3-flash" }, "model-mismatch"],
      [{ model: undefined }, "model-mismatch"],
      [{ effort: "standard" }, "effort-not-high"],
      [{ effort: undefined }, "effort-not-high"],
      [{ taskSetEquivalent: false }, "suite-not-declared-equivalent"],
      [{ taskSetEquivalent: undefined }, "suite-not-declared-equivalent"],
      [{ suite: "terminal-bench-2.1 only" }, "suite-identity-mismatch"],
      [{ suite: "deepswe-1.1 only" }, "suite-identity-mismatch"],
      [{ attemptsPerTask: 1 }, "attempts-mismatch"],
      [{ attemptsPerTask: undefined }, "attempts-mismatch"],
      [{ macroResolve: undefined }, "macro-invalid"],
      [{ taskCount: 0 }, "task-count-invalid"],
      [{ taskCount: undefined }, "task-count-invalid"],
      [{ passAll3: 1.5 }, "pass-all-3-invalid"],
    ];
    for (const [patch, code] of cases) {
      const ev = evaluateExternalBar(comparable(patch));
      expect(ev.verdict).toBe("not-comparable");
      expect(ev.reasons.join(" ")).toContain(code);
    }
  });

  test("multiple failures all named at once; declared-not-verified noted", () => {
    const ev = evaluateExternalBar({ lane: "mock" });
    expect(ev.reasons.length).toBeGreaterThanOrEqual(6);
    const ok = evaluateExternalBar(comparable());
    expect(ok.notes.join(" ")).toContain("declared by caller, not verified");
  });

  test("model family: provider prefix + FP8 suffix accepted, others refused", () => {
    expect(isQwen4BarModel("Qwen4-35B-A3B")).toBe(true);
    expect(isQwen4BarModel("qwen/qwen4-35b-a3b-fp8")).toBe(true);
    expect(isQwen4BarModel("Qwen4 35B A3B")).toBe(true);
    expect(isQwen4BarModel("qwen4-35b-a3b-instruct")).toBe(false);
    expect(isQwen4BarModel("qwen3-35b-a3b")).toBe(false);
    expect(isQwen4BarModel(42)).toBe(false);
    expect(isQwen4BarModel(null)).toBe(false);
  });

  test("suite omitted but equivalence declared: comparable, note recorded", () => {
    const ev = evaluateExternalBar(comparable({ suite: undefined }));
    expect(ev.comparable).toBe(true);
    expect(ev.notes.join(" ")).toContain("not verified");
  });
});

describe("hostile inputs", () => {
  test("NaN / >1 / negative / string macro refused by name", () => {
    for (const macroResolve of [NaN, Infinity, 1.01, -0.1, "0.99", null]) {
      const ev = evaluateExternalBar(comparable({ macroResolve: macroResolve as never }));
      expect(ev.verdict).toBe("not-comparable");
      expect(ev.reasons.join(" ")).toContain("macro-invalid");
      expect(ev.candidate.macroResolve).toBeNull();
    }
  });

  test("negative/NaN/huge cost nulled by name, never an efficiency win", () => {
    for (const costUsd of [-1, NaN, Infinity, 1e9, "free"]) {
      const ev = evaluateExternalBar(comparable({ costUsd: costUsd as never }));
      expect(ev.efficiency.candidateCostUsd).toBeNull();
      expect(ev.efficiency.verdict).toBe("unknown");
      expect(ev.efficiency.reasons.join(" ")).toContain("cost-invalid");
    }
  });

  test("huge task count / fractional attempts refused", () => {
    expect(evaluateExternalBar(comparable({ taskCount: 1e12 })).reasons.join(" "))
      .toContain("task-count-invalid");
    expect(evaluateExternalBar(comparable({ taskCount: 12.5 })).reasons.join(" "))
      .toContain("task-count-invalid");
    expect(evaluateExternalBar(comparable({ attemptsPerTask: 3.0 })).comparable).toBe(true);
    expect(evaluateExternalBar(comparable({ attemptsPerTask: 2.5 })).reasons.join(" "))
      .toContain("attempts-mismatch");
  });

  test("non-object candidates never throw, never pass", () => {
    for (const input of [null, undefined, 42, "beat", [], true]) {
      const ev = evaluateExternalBar(input);
      expect(ev.verdict).toBe("not-comparable");
      expect(ev.reasons.length).toBeGreaterThan(0);
    }
  });

  test("huge strings capped and secrets scrubbed from every echo", () => {
    const ev = evaluateExternalBar(comparable({
      model: `x${SECRET} ` + "y".repeat(100_000),
      suite: `https://internal.example.com:8443/v1 ${SECRET}`,
      lane: SECRET,
    }));
    const rendered = JSON.stringify(ev) + formatExternalBarEvaluation(ev);
    expect(rendered).not.toContain(SECRET);
    expect(rendered).not.toContain("internal.example.com");
    expect((ev.candidate.model ?? "").length).toBeLessThan(300);
    expect(ev.verdict).toBe("not-comparable");
  });

  test("formatted evaluation always carries the external label with bar numbers", () => {
    for (const ev of [
      evaluateExternalBar(comparable()),
      evaluateExternalBar(comparable({ lane: "recorded" })),
      evaluateExternalBar(null),
    ]) {
      const text = formatExternalBarEvaluation(ev);
      expect(text).toContain(EXTERNAL_LABEL);
      expect(text).toContain("0.619");
      expect(ev.label).toBe(EXTERNAL_LABEL);
      expect(ev.provenance).toContain("harness-hub");
    }
  });
});
