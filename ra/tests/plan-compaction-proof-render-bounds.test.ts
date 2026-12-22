import { describe, expect, test } from "bun:test";
import { renderPlan } from "../src/workflows/validate.ts";
import { renderStructuredSummary, renderReinjection } from "../src/compaction.ts";
import { renderProofReport } from "../src/packs/proof.ts";

// W1-m residual: workflow-plan / compaction summary+reinjection /
// proof-report renders echoed fields whole, rows uncapped, threw on
// null — 10K-char fields rendered plan 165,089,737 / summary
// 50,025,089 / reinjection 20,013,177 / proof 50,100,772 chars on
// 03d98b1 (10K-row probe OOM-killed).

const big = "x".repeat(10_000);
const totals = { subagents: 1, toolWorkers: 2, llmCalls: 3, tokensIn: 100, tokensOut: 50, wallMs: 40, cacheHits: 1, denied: 0 };

describe("plan/compaction/proof render bounds (W1-m)", () => {
  test("normal shapes byte-identical, no markers", () => {
    expect(renderPlan(
      { name: "wf", description: "does things" } as never,
      { totalStepBudget: 10, budgetTokens: 100, waves: [[{ id: "a", kind: "tool", title: "A", lane: "tool:glob", budgetTokens: 10, scopes: ["src"], deps: [], children: [{ id: "b", kind: "agent", title: "B", lane: "llm:scout→x", budgetTokens: 5, scopes: [] }], note: "hi" }]] } as never,
    )).toBe("workflow wf — does things\nbudget: 10 of 100 tokens declared across steps\nwave 1:\n  a [tool] A · lane tool:glob · budget 10 tok · scopes src\n    b [agent] B · lane llm:scout→x · budget 5 tok\n    note: hi");
    expect(renderStructuredSummary({
      intent: "Fix it.", decisions: ["Use pnpm."], filesTouched: [], errorsAndFixes: [], pending: [], verbatimRules: ["never npm"],
    })).toBe("## Intent\nFix it.\n## Decisions\n- Use pnpm.\n## Files touched\n- (none)\n## Errors and fixes\n- (none)\n## Pending\n- (none recorded)\n## Verbatim rules\n- never npm");
    expect(renderReinjection([{ kind: "file", name: "a.ts", body: "code" }]))
      .toEndWith("### file: a.ts\ncode");
    const proof = renderProofReport({
      pack: "demo", before: { head: "abc", porcelainLines: 0, porcelainHash: "0123456789abcdef00" },
      after: { head: "abc", porcelainLines: 0, porcelainHash: "0123456789abcdef00" }, treeUntouched: true,
      baseline: { totals }, legion: { totals },
      inventory: { items: [{ label: "suites", group: "tests", kind: "glob", count: 3, countLabel: "files", detail: "a|b" }] },
      narrative: "found things",
    } as never, "2026-12-22", "bun test");
    expect(proof).toContain("# Fleet pack proof — demo test-surface inventory (2026-12-22)");
    expect(proof).toContain("| suites | tests | glob | 3 files | a\\|b |");
    expect(proof).toContain("Identical: **yes**");
    expect(proof).not.toContain("truncated in render");
  });

  test("hostile plan bounded, omissions named", () => {
    const step = { id: big, kind: big, title: big, lane: big, budgetTokens: 1, scopes: Array(10).fill(big), deps: Array(10).fill(big), note: big, children: Array(10).fill({ id: big, kind: big, title: big, lane: big, budgetTokens: 1, scopes: Array(10).fill(big) }) };
    const out = renderPlan({ name: big, description: big } as never, { totalStepBudget: 1, budgetTokens: 2, waves: Array(10).fill(Array(10).fill(step)) } as never);
    expect(out.length).toBeLessThan(2_900_000);
    expect(out).toContain("truncated in render: 10000 chars exceeds the 512-char cap");
    const many = renderPlan({ name: "w", description: "d" } as never, { totalStepBudget: 0, budgetTokens: 0, waves: Array(200).fill([{ id: "a", kind: "tool", title: "A", lane: "l", budgetTokens: 0, scopes: [], deps: [] }]) } as never);
    expect(many).toContain("100 more wave(s) omitted in render: 100-row cap");
  });

  test("hostile summary + reinjection bounded, omissions named", () => {
    const out = renderStructuredSummary({ intent: big, decisions: Array(1000).fill(big), filesTouched: Array(1000).fill(big), errorsAndFixes: Array(1000).fill(big), pending: Array(1000).fill(big), verbatimRules: Array(1000).fill(big) } as never);
    expect(out.length).toBeLessThan(1_100_000);
    expect(out).toContain("900 more decision(s) omitted in render: 100-row cap");
    expect(out).toContain("900 more rule(s) omitted in render: 100-row cap");
    const re = renderReinjection(Array(1000).fill({ kind: "file", name: big, body: big }) as never);
    expect(re.length).toBeLessThan(1_100_000);
    expect(re).toContain("more reinjection item(s) omitted in render");
  });

  test("hostile proof bounded, omissions named", () => {
    const out = renderProofReport({
      pack: big, before: { head: big, porcelainLines: 1, porcelainHash: big }, after: { head: big, porcelainLines: 1, porcelainHash: big },
      treeUntouched: false, baseline: { totals }, legion: { totals },
      inventory: { items: Array(1000).fill({ label: big, group: big, kind: big, count: 1, countLabel: big, detail: big }) },
      narrative: big,
    } as never, big, big);
    expect(out.length).toBeLessThan(500_000);
    expect(out).toContain("900 more inventory item(s) omitted in render: 100-row cap");
    expect(out).toContain("truncated in render: 10000 chars exceeds the 512-char cap");
  });

  test("null/hostile shapes render, already-marked text un-re-truncated", () => {
    expect(renderPlan(null as never, null as never)).toContain("workflow  — ");
    expect(renderStructuredSummary(null as never)).toContain("(not recorded)");
    expect(renderReinjection(null as never)).toContain("compaction re-injection");
    expect(renderProofReport(null as never, "d", "c")).toContain("Fleet pack proof");
    expect(renderStructuredSummary({ intent: "x", decisions: [null, 42, {}], filesTouched: "nope", errorsAndFixes: [], pending: [], verbatimRules: [] } as never)).toContain("- 42");
    const marked = `${"y".repeat(512)}… [id truncated in render: 10000 chars exceeds the 512-char cap]`;
    const out = renderPlan({ name: marked, description: "d" } as never, { totalStepBudget: 0, budgetTokens: 0, waves: [] } as never);
    expect(out).toContain(marked);
    expect(out.match(/truncated in render/g)!.length).toBe(1);
  });
});
