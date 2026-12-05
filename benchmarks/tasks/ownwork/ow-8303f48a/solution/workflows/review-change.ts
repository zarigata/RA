// review-change — MoA review over a diff, gated by scoped tests
// (P4.9). Tool workers fetch the diff, a MoA step (proposals →
// critics → synthesis) reviews it, a test gate runs the scoped
// suites, and a branch routes to a verdict or a failure note. The
// hand-run equivalent is `ra moa` + a manual test run; the workflow
// makes the shape re-runnable with budgets and a run record.
//
// Recorded mode: MoA proposals/synthesis come from the handlers
// below (deterministic, file-referencing); live mode runs the real
// layered mixture.

import { defineWorkflow } from "../ra/src/workflows/index.ts";

export default defineWorkflow({
  name: "review-change",
  description: "MoA review of a git diff, gated by scoped tests, with a routed verdict",
  inputs: {
    range: { type: "string", default: "HEAD~1..HEAD", description: "Git range to review" },
    testFiles: { type: "json", default: ["tests/hooks.test.ts"], description: "Scoped test files for the gate (relative to ra/)" },
  },
  budgetTokens: 300_000,
  steps: [
    {
      kind: "tool",
      id: "diff-stat",
      title: "diff stat",
      tool: "git",
      args: { sub: "diff", argv: ["{input.range}", "--stat"] },
    },
    {
      kind: "tool",
      id: "diff-patch",
      title: "diff patch",
      tool: "git",
      args: { sub: "diff", argv: ["{input.range}"] },
    },
    {
      kind: "moa",
      id: "review",
      title: "MoA review of the change",
      prompt: "Review this change for correctness, scope discipline, and test coverage. Name files and risks concretely.\n\nStat:\n{diff-stat.summary}\n\nPatch:\n{diff-patch.summary}",
      inputs: ["diff-stat", "diff-patch"],
      layers: 2,
      budgetTokens: 120_000,
    },
    {
      kind: "gate",
      id: "tests-gate",
      title: "scoped tests",
      check: { kind: "test", files: { ref: "input.testFiles" } as unknown as string[], cwd: "ra" },
      onFail: { routeTo: "failure-note" },
      inputs: ["review"],
    },
    {
      kind: "branch",
      id: "route",
      title: "route on test outcome",
      on: "tests-gate",
      when: { field: "testStatus", equals: "pass" },
      then: "verdict",
      else: "failure-note",
    },
    {
      kind: "agent",
      id: "verdict",
      title: "final verdict",
      role: "verify",
      prompt: "Give the final verdict on this change. MoA synthesis:\n{review.summary}\nScoped tests: {tests-gate.summary}\nState: ship / ship-with-notes / hold, with the single strongest reason.",
      inputs: ["review", "tests-gate", "route"],
      budgetTokens: 30_000,
    },
    {
      kind: "agent",
      id: "failure-note",
      title: "failure note",
      role: "docs",
      prompt: "The scoped tests failed for this change. Write a short failure note: what the MoA review flagged and what to fix first.\nMoA synthesis:\n{review.summary}\nGate:\n{tests-gate.summary}",
      inputs: ["review", "tests-gate"],
      budgetTokens: 30_000,
    },
  ],
  recordedHandlers: {
    "moa:review": (task) => {
      const files = [...new Set(task.match(/(?:[\w.-]+\/)*[\w.-]+\.(?:ts|py|go|md|json)\b/g) ?? [])].slice(0, 8);
      if (task.includes("Critique them")) {
        return `Recorded critique: proposals converge on ${files.join(", ") || "the changed files"}; strongest element is the scoped test coverage; residual risk is untested edge paths the gate does not reach.`;
      }
      return `Recorded proposal: the change touches ${files.join(", ") || "no named files"}; scope reads disciplined (single concern per file), tests accompany the behaviour change; watch for drift between help text and dispatch.`;
    },
    "moa:review:synthesis": (_task, _cwd) =>
      "Synthesis (recorded): reviewers agree the change is scoped and test-backed; the main residual risk is edge paths outside the scoped suites. Ship-with-notes, gated on the scoped tests passing.",
    verdict: (prompt) => {
      const gatePass = /gate PASS|tests-gate.*PASS|exit 0/.test(prompt) || prompt.includes("PASS");
      return `Verdict: ${gatePass ? "ship-with-notes" : "hold"} — MoA synthesis and scoped-test gate recorded in the run record; strongest reason: ${gatePass ? "scoped tests pass and reviewers found the change disciplined" : "scoped tests did not pass"}.`;
    },
    "failure-note": () =>
      "Failure note (recorded): scoped tests failed; fix the failing suite first, then re-run review-change. MoA-flagged risks are in the run record's review step.",
  },
});
