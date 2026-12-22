import { describe, expect, test } from "bun:test";
import { renderMemoryGuidance } from "../src/experience-store.ts";
import { renderMentorPrompt, renderMentorGuidance } from "../src/escalation.ts";
import { renderPlan } from "../src/plan-mode.ts";

// W1-m residual: memory-guidance / mentor prompt+guidance / plan-mode
// renders echoed fields whole into agent context, rows uncapped, threw
// on null — 10K-char fields x 1K rows rendered memory 20,047,378 /
// prompt 70,070,986 / guidance 50,046,288 / unstructured 10,022,242 /
// plan 92,196 chars on a11e09c; plan width 1e9 rendered 20,237 for
// one step.

const big = "x".repeat(10_000);
const rows = Array.from({ length: 1_000 }, () => big);

describe("memory/mentor/plan render bounds (W1-m)", () => {
  test("normal shapes byte-identical, no markers", () => {
    expect(renderMemoryGuidance({
      record: { id: "exp-1", confidence: 0.9, reinforcements: 3, rootCause: "bad flag", successfulStrategy: "pin it", verifiedSolution: "edit a.ts", failedStrategies: ["retry"], testProcedure: "bun test" },
      score: 0.75, reasons: ["same error"],
    } as never)).toBe([
      "Verified prior solution retrieved from experience memory (exp-1, score 0.75: same error; confidence 0.90, reinforced 3×). Apply this verified strategy locally before any escalation:",
      "Root cause (verified): bad flag",
      "Successful strategy: pin it",
      "Verified solution: edit a.ts",
      "Strategies that failed before (avoid): retry",
      "Test procedure that proved it: bun test",
      "Implement it with tools now. If it fails here, say what differed and continue.",
    ].join("\n"));
    const prompt = renderMentorPrompt({
      trustNote: "untrusted", objective: "fix", problem: "broken", repoSummary: "git repo",
      codeExcerpts: [{ path: "a.ts", excerpt: "code", truncated: false }],
      attemptedSolutions: ["retry"], errors: ["boom"], hypotheses: ["h"],
      acceptanceCriteria: ["tests pass"], constraints: ["local"],
    } as never);
    expect(prompt).toContain("## Objective\nfix");
    expect(prompt).toContain("### a.ts\n```\ncode\n```");
    expect(prompt).not.toContain("truncated in render");
    expect(renderMentorGuidance({
      ok: true,
      response: { rootCause: "rc", strategy: "st", filesToModify: ["a.ts"], steps: ["do"], patches: [{ path: "a.ts", patch: "diff" }], verification: ["bun test"], regressions: ["none"], lessons: [] },
    } as never, "mentor-1")).toBe([
      "Mentor guidance from mentor-1 (structured; you implement — execution stays local):",
      "Root cause: rc",
      "Strategy: st",
      "Files to modify: a.ts",
      "Steps:\n1. do",
      "Suggested patches (evaluate before applying; apply via EDIT/WRITE yourself):\n--- a.ts ---\ndiff",
      "Verification to run: bun test",
      "Regression risks: none",
      "Implement now with tools. Return DONE only when the acceptance criteria + verification pass.",
    ].join("\n"));
    const plan = renderPlan({ id: "p1", task: "ship", status: "proposed", steps: [{ text: "one" }], body: "one" } as never);
    expect(plan[1]).toBe("│ task: ship");
    expect(plan[3]).toBe("│  1. one");
    expect(plan.join("\n")).not.toContain("truncated in render");
  });

  test("hostile huge shapes bounded with named truncation/omission", () => {
    const memory = renderMemoryGuidance({
      record: { id: big, confidence: 1, reinforcements: 1, rootCause: big, successfulStrategy: big, verifiedSolution: big, failedStrategies: rows, testProcedure: big },
      score: 1, reasons: rows,
    } as never);
    expect(memory.length).toBeLessThan(40_000);
    expect(memory).toContain("truncated in render");
    expect(memory).toContain("omitted in render");
    const prompt = renderMentorPrompt({
      trustNote: big, objective: big, problem: big, repoSummary: big,
      codeExcerpts: rows.map(() => ({ path: big, excerpt: big })),
      attemptedSolutions: rows, errors: rows, hypotheses: rows, acceptanceCriteria: rows, constraints: rows,
    } as never);
    expect(prompt.length).toBeLessThan(1_100_000);
    expect(prompt).toContain("more excerpt(s) omitted in render");
    const guidance = renderMentorGuidance({
      ok: true,
      response: { rootCause: big, strategy: big, filesToModify: rows, steps: rows, patches: rows.map(() => ({ path: big, patch: big })), verification: rows, regressions: rows, lessons: rows },
    } as never, big, rows);
    expect(guidance.length).toBeLessThan(600_000);
    expect(guidance).toContain("omitted in render");
    const unstructured = renderMentorGuidance({ ok: false, errors: rows, fallbackGuidance: big } as never, big);
    expect(unstructured.length).toBeLessThan(120_000);
    const plan = renderPlan({ id: big, task: big, status: big, steps: rows.map((text) => ({ text })), body: big } as never).join("\n");
    expect(plan.length).toBeLessThan(20_000);
    expect(plan).toContain("900 more step(s) omitted in render");
    expect(renderPlan({ id: "a", task: big, status: "s", steps: [{ text: big }], body: "b" } as never, 1e9).join("\n").length).toBeLessThan(1_000);
  });

  test("null/hostile shapes render instead of throwing", () => {
    expect(renderMemoryGuidance(null as never)).toContain("score 0.00");
    expect(renderMentorPrompt(null as never)).toContain("## Objective");
    expect(renderMentorGuidance(null as never, null as never)).toContain("unstructured");
    expect(renderPlan(null as never).join("\n")).toContain("RA plan");
    expect(renderPlan({ id: "a", task: "t", status: "s", steps: [null, { text: 42 }], body: null } as never, Number.NaN).join("\n")).toContain("42");
    expect(renderMemoryGuidance({ record: null, score: "x", reasons: "no" } as never)).toContain("confidence 0.00");
  });

  test("already-marked text is not re-truncated", () => {
    const marked = `${"y".repeat(512)}… [id truncated in render: 10000 chars exceeds the 512-char cap]`;
    const out = renderMemoryGuidance({
      record: { id: marked, confidence: 1, reinforcements: 1, rootCause: "r", successfulStrategy: "s", verifiedSolution: "v", failedStrategies: [], testProcedure: "t" },
      score: 1, reasons: [],
    } as never);
    expect(out).toContain(marked);
    expect(out.match(/truncated in render/g)).toHaveLength(1);
  });
});
