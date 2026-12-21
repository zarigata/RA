import { describe, expect, test } from "bun:test";
import {
  boundJournalCandidates,
  formatJournalRecord,
  JOURNAL_CANDIDATES_MAX,
  JOURNAL_CANDIDATE_ITEM_MAX_CHARS,
  JOURNAL_RENDER_CANDIDATES_MAX,
  JOURNAL_RENDER_ITEM_MAX_CHARS,
  type JournalCandidate,
  type RoutingJournalRecord,
} from "../src/routing-journal.ts";

// W1-m residual (named 2026-12-21 2046Z): journal render
// non-tribunal fields whole — task/reason/candidates/error/
// escalation/memory/tribunal-head strings rendered unbounded, and
// the candidate pool retained unbounded. Proven live on c7ac79e:
// one hostile/legacy record rendered 20,131,131 chars (CLI journal
// list + Board whyThisModel). Mocked/offline only.

const BIG = "x".repeat(4_000);

function base(over: Partial<RoutingJournalRecord> = {}): RoutingJournalRecord {
  return {
    id: "rj-test",
    at: "2026-12-21T00:00:00.000Z",
    kind: "route",
    taskSummary: "fix the parser",
    level: "horus",
    model: "fakelan/tiny",
    reason: "evidence score highest",
    candidates: [
      { model: "fakelan/tiny", level: "horus", score: 0.9 },
      { model: "fakelan/big", level: "thoth", score: 0.5, rejected: "below floor" },
    ],
    ...over,
  };
}

describe("journal render bounds (non-tribunal fields)", () => {
  test("normal record renders byte-identical to pre-bound format", () => {
    expect(formatJournalRecord(base())).toBe(
      [
        "[2026-12-21T00:00:00.000Z] route L2 horus fakelan/tiny",
        "  task: fix the parser",
        "  why: evidence score highest",
        "  - fakelan/tiny [horus] score=0.900 ← chosen",
        "  - fakelan/big [thoth] score=0.500 rejected: below floor",
      ].join("\n"),
    );
  });

  test("hostile record render is bounded with truncation named", () => {
    const rec = base({
      at: BIG,
      model: BIG,
      taskSummary: BIG.repeat(250),
      reason: BIG.repeat(250),
      candidates: Array.from({ length: 2_000 }, (_, i) => ({
        model: `m${i}-${BIG}`,
        level: "horus" as const,
        score: 0.5,
        rejected: BIG,
      })),
      errorKind: BIG,
      alternative: BIG,
      escalation: {
        trigger: BIG,
        previousModel: BIG,
        previousLevel: "horus",
        selectedModel: BIG,
        selectedLevel: "thoth",
        fingerprintHash: BIG,
        guidanceSummary: BIG.repeat(250),
        deniedBy: BIG,
      },
      memory: { experienceId: BIG, score: 1, applied: true, strategySummary: BIG.repeat(250) },
      tribunal: {
        verdict: "fail",
        builderModel: BIG,
        modelReview: BIG,
        roles: [{ role: BIG, status: BIG, findings: ["f"] }],
      },
    });
    const out = formatJournalRecord(rec);
    // Was 20,131,131 chars pre-fix; every field now capped.
    expect(out.length).toBeLessThan(200_000);
    expect(out).toContain("task summary truncated in journal render: 1000000 chars");
    expect(out).toContain("reason truncated in journal render: 1000000 chars");
    expect(out).toContain(
      `[journal render: ${2_000 - JOURNAL_RENDER_CANDIDATES_MAX} more candidate(s) omitted]`,
    );
    expect(out).not.toContain(BIG);
  });

  test("candidate overflow retains chosen first, omission named", () => {
    const candidates: JournalCandidate[] = Array.from({ length: 100 }, (_, i) => ({
      model: `m${i}`,
      level: "horus" as const,
      score: 0.1,
      rejected: "no",
    }));
    candidates[99] = { model: "winner", level: "horus", score: 0.9 };
    const out = formatJournalRecord(base({ candidates }));
    expect(out).toContain("- winner [horus] score=0.900 ← chosen");
    expect(out).toContain(
      `[journal render: ${100 - JOURNAL_RENDER_CANDIDATES_MAX} more candidate(s) omitted]`,
    );
    expect(out.split("\n").filter((l) => l.startsWith("  - "))).toHaveLength(
      JOURNAL_RENDER_CANDIDATES_MAX,
    );
  });

  test("field exactly at cap renders whole; one over truncates named", () => {
    const atCap = "y".repeat(JOURNAL_RENDER_ITEM_MAX_CHARS);
    expect(formatJournalRecord(base({ reason: atCap }))).toContain(`why: ${atCap}`);
    const over = formatJournalRecord(base({ reason: `${atCap}z` }));
    expect(over).toContain(
      `reason truncated in journal render: ${JOURNAL_RENDER_ITEM_MAX_CHARS + 1} chars`,
    );
  });

  test("drifted nested types render, never throw", () => {
    const rec = base({
      candidates: [null, { model: 42 }, { model: "ok", level: "horus", score: "hi", rejected: 7 }] as never,
      escalation: { trigger: 1, previousModel: null, previousLevel: "horus" } as never,
      memory: { experienceId: 9, score: "x", applied: true } as never,
    });
    expect(() => formatJournalRecord(rec)).not.toThrow();
    expect(formatJournalRecord(rec)).toContain("- ok [horus] score=unmeasured rejected: 7");
  });
});

describe("journal candidates retention bounds", () => {
  test("normal pool byte-identical (same objects' values, order kept)", () => {
    const pool: JournalCandidate[] = [
      { model: "a", level: "horus", score: 0.9 },
      { model: "b", level: "thoth", score: null, rejected: "no" },
    ];
    expect(boundJournalCandidates(pool, "a", "horus")).toEqual(pool);
  });

  test("huge pool capped, chosen retained, omission marker named", () => {
    const pool: JournalCandidate[] = Array.from({ length: 5_000 }, (_, i) => ({
      model: `m${i}`,
      level: "horus" as const,
      score: 0.1,
      rejected: "no",
    }));
    pool[4_999] = { model: "winner", level: "horus", score: 0.9 };
    const kept = boundJournalCandidates(pool, "winner", "horus");
    expect(kept).toHaveLength(JOURNAL_CANDIDATES_MAX + 1);
    expect(kept[0]!.model).toBe("winner");
    expect(kept[kept.length - 1]!.model).toBe(
      `[journal retention: ${5_000 - JOURNAL_CANDIDATES_MAX} more candidate(s) omitted]`,
    );
    expect(JSON.stringify(kept).length).toBeLessThan(20_000);
  });

  test("oversized model/rejection strings capped named; chosen still matched", () => {
    const pool: JournalCandidate[] = Array.from({ length: 100 }, (_, i) => ({
      model: `m${i}-${BIG}`,
      level: "horus" as const,
      score: 0.1,
      rejected: BIG,
    }));
    pool[99] = { model: BIG, level: "horus", score: 0.9 };
    const kept = boundJournalCandidates(pool, BIG, "horus");
    expect(kept[0]!.model).toContain("candidate model truncated in journal retention: 4000 chars");
    expect(kept[0]!.model.length).toBeLessThan(JOURNAL_CANDIDATE_ITEM_MAX_CHARS + 120);
    for (const c of kept) {
      expect(c.model.length).toBeLessThan(JOURNAL_CANDIDATE_ITEM_MAX_CHARS + 120);
      if (c.rejected) expect(c.rejected.length).toBeLessThan(JOURNAL_CANDIDATE_ITEM_MAX_CHARS + 120);
    }
  });

  test("deny path (no chosen) caps pool with marker", () => {
    const pool: JournalCandidate[] = Array.from({ length: 200 }, (_, i) => ({
      model: `m${i}`,
      level: "horus" as const,
      score: null,
      rejected: "down",
    }));
    const kept = boundJournalCandidates(pool, null, "horus");
    expect(kept).toHaveLength(JOURNAL_CANDIDATES_MAX + 1);
    expect(kept[0]!.model).toBe("m0");
  });

  test("empty pool stays empty", () => {
    expect(boundJournalCandidates([], null, "scarab")).toEqual([]);
  });
});
