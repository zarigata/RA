import { describe, expect, test } from "bun:test";
import {
  formatTribunalVerdict,
  TRIBUNAL_RENDER_ITEM_MAX_CHARS,
  TRIBUNAL_RENDER_TOTAL_MAX_CHARS,
  TRIBUNAL_RENDER_FINDINGS_MAX,
  TRIBUNAL_RENDER_EVIDENCE_MAX,
  TRIBUNAL_RENDER_ROLES_MAX,
  type TribunalVerdict,
} from "../src/tribunal.ts";

// W1-m residual: formatTribunalVerdict embedded finding details
// (incl. model-review detail), evidence and model-review reason
// whole with unbounded counts into agent fix-guidance context —
// 3 x 8Mi chars + 10,000 findings + 1,000 evidence rendered
// 30,849,895 chars on 31cb69c.

const big = "x".repeat(8_388_608);

function verdict(over: Record<string, unknown>): TribunalVerdict {
  return {
    verdict: "fail", at: "2026-12-21T19:50:00Z", builderModel: "m",
    diffSummary: { files: 1, addedLines: 1, removedLines: 0, source: "s" },
    testWeakening: { weakened: false, waived: false, details: [] },
    modelReview: { status: "off" },
    verification: { method: "none", passed: false, detail: "d" },
    roles: [],
    ...over,
  } as unknown as TribunalVerdict;
}

function role(over: Record<string, unknown>): Record<string, unknown> {
  return { role: "code", status: "fail", reviewer: "r", findings: [], evidence: [], ...over };
}

describe("formatTribunalVerdict render bounds", () => {
  test("normal render byte-identical to pre-bound output", () => {
    const out = formatTribunalVerdict(verdict({
      roles: [role({
        status: "pass",
        findings: [{ severity: "warn", rule: "x", detail: "y" }],
        evidence: ["ev"],
      })],
    }));
    expect(out).toBe(
      "Tribunal FAIL — builder m judged independently (diff: 1 files, +1 -0, s)\n" +
      "  code: pass [r]\n    warn x: y\n    evidence: ev",
    );
  });

  test("empty roles/findings/evidence render unchanged", () => {
    expect(formatTribunalVerdict(verdict({ roles: [role({})] }))).toBe(
      "Tribunal FAIL — builder m judged independently (diff: 1 files, +1 -0, s)\n  code: fail [r]",
    );
  });

  test("at-cap detail/evidence/reason byte-identical, no truncation note", () => {
    const atCap = "a".repeat(TRIBUNAL_RENDER_ITEM_MAX_CHARS);
    const out = formatTribunalVerdict(verdict({
      modelReview: { status: "applied", reason: atCap },
      roles: [role({
        findings: [{ severity: "block", rule: "x", detail: atCap }],
        evidence: [atCap],
      })],
    }));
    expect(out).not.toContain("truncated");
    expect(out).not.toContain("omitted");
    expect(out.split(atCap).length - 1).toBe(3);
  });

  test("over-cap detail/evidence/reason truncated with exact lengths named", () => {
    const out = formatTribunalVerdict(verdict({
      modelReview: { status: "applied", reason: big },
      roles: [role({
        findings: [{ severity: "block", rule: "model-review-fail", detail: big }],
        evidence: [big],
      })],
    }));
    expect(out).toContain(`[finding detail truncated: 8388608 chars exceeds the ${TRIBUNAL_RENDER_ITEM_MAX_CHARS}-char render cap]`);
    expect(out).toContain(`[evidence truncated: 8388608 chars exceeds the ${TRIBUNAL_RENDER_ITEM_MAX_CHARS}-char render cap]`);
    expect(out).toContain(`[model review reason truncated: 8388608 chars exceeds the ${TRIBUNAL_RENDER_ITEM_MAX_CHARS}-char render cap]`);
    expect(out.length).toBeLessThan(10_000);
  });

  test("finding count overflow named; BLOCKs shown before warns", () => {
    const findings = [
      ...Array.from({ length: 100 }, (_, i) => ({ severity: "warn", rule: `w${i}`, detail: "d" })),
      { severity: "block", rule: "late-block", detail: "must show" },
    ];
    const out = formatTribunalVerdict(verdict({ roles: [role({ findings })] }));
    expect(out).toContain("BLOCK late-block: must show");
    const hidden = findings.length - TRIBUNAL_RENDER_FINDINGS_MAX;
    expect(out).toContain(`…and ${hidden} more finding(s) not shown (0 block, ${hidden} warn; ${findings.length} total)`);
  });

  test("evidence and role count overflow named with totals", () => {
    const roles = Array.from({ length: TRIBUNAL_RENDER_ROLES_MAX + 3 }, () =>
      role({ evidence: Array.from({ length: TRIBUNAL_RENDER_EVIDENCE_MAX + 5 }, () => "e") }));
    const out = formatTribunalVerdict(verdict({ roles }));
    expect(out).toContain(`…and 5 more evidence line(s) not shown (${TRIBUNAL_RENDER_EVIDENCE_MAX + 5} total)`);
    expect(out).toContain(`…and 3 more role(s) not shown (${TRIBUNAL_RENDER_ROLES_MAX + 3} total)`);
  });

  test("total budget bounds many at-cap items; omission named, render stays bounded", () => {
    const item = "b".repeat(TRIBUNAL_RENDER_ITEM_MAX_CHARS);
    const roles = Array.from({ length: 5 }, () => role({
      findings: Array.from({ length: TRIBUNAL_RENDER_FINDINGS_MAX }, () => ({ severity: "warn", rule: "x", detail: item })),
      evidence: Array.from({ length: TRIBUNAL_RENDER_EVIDENCE_MAX }, () => item),
    }));
    const out = formatTribunalVerdict(verdict({ roles }));
    expect(out).toContain(`exceeds the ${TRIBUNAL_RENDER_TOTAL_MAX_CHARS}-char tribunal render budget`);
    // Budget text + per-line labels/notes only; far below the
    // 5 x 64 x 2048 = 655,360 chars the items alone would render.
    expect(out.length).toBeLessThan(TRIBUNAL_RENDER_TOTAL_MAX_CHARS + 40_000);
  });

  test("hostile proven shape renders bounded (was 30,849,895 chars)", () => {
    const out = formatTribunalVerdict(verdict({
      modelReview: { status: "applied", reason: big },
      roles: [
        role({ findings: [{ severity: "block", rule: "model-review-fail", detail: big }], evidence: [big] }),
        role({
          role: "testing",
          findings: Array.from({ length: 10_000 }, (_, i) => ({ severity: "warn", rule: `r${i}`, detail: "d".repeat(500) })),
          evidence: Array.from({ length: 1_000 }, () => "e".repeat(500)),
        }),
      ],
    }));
    expect(out.length).toBeLessThan(60_000);
    expect(out).toContain("more finding(s) not shown");
    expect(out).toContain("more evidence line(s) not shown");
  });
});
