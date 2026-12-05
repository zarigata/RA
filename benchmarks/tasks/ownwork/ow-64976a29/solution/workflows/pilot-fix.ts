// pilot-fix — the MMORPG fleet pilot's Legion leg (P6.2, runbook
// step 2a in docs/adoption/PILOT_RUNBOOK.md). Shape: scout (tool +
// agent reads the fence) → pre-fix test (pack go-test, pin evidence)
// → builder (volume lane, scope-claimed to the fence) → fence gate
// (git diff vs the fence; violation stops the run) → post-fix test
// → branch on the test outcome → critic reviews the diff against
// the fence → planner synthesis reports the verdict. Leverage lane
// (planner class) only for the final synthesis; everything else is
// volume. Per-step budgets sum inside the pilot ceiling (≤25%
// leverage window + ≤50% volume window, PROVISIONAL).
//
// Isolation: the pilot leg runs inside its own dedicated worktree
// (runbook step 0), so the builder edits in place under a scope
// claim instead of a nested Legion worktree — the fence gate, not
// the worktree, is the write boundary, and it fails the run by name.
//
// Recorded mode: the builder applies the declared edit spec
// (fixFile/fixFrom/fixTo inputs) deterministically — real file work
// from the task statement, chars/4 tokens, labelled. Live mode: the
// model builds from the task + scout summary; the edit-spec inputs
// are ignored by the prompt's live instructions.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineWorkflow } from "../ra/src/workflows/index.ts";

// Fence gate script (bun -e; last argv = fence JSON). Concatenation
// only — ${} would collide with workflow template substitution.
const FENCE_SCRIPT = [
  'const fence = JSON.parse(process.argv[process.argv.length - 1] || "[]");',
  'const diff = Bun.spawnSync(["git", "diff", "--name-only", "HEAD"]);',
  'const st = Bun.spawnSync(["git", "status", "--porcelain"]);',
  "const changed = new Set();",
  'diff.stdout.toString().split("\\n").filter(Boolean).forEach((f) => changed.add(f.trim()));',
  'st.stdout.toString().split("\\n").forEach((l) => { if (l.startsWith("??")) changed.add(l.slice(3).trim()); });',
  "const bad = [...changed].filter((f) => !fence.includes(f));",
  'if (bad.length) { console.error("fence violation: " + bad.join(", ") + " (fence: " + fence.join(", ") + ")"); process.exit(1); }',
  'console.log("fence OK: changed " + ([...changed].join(", ") || "nothing"));',
].join("\n");

function field(prompt: string, name: string): string {
  const m = new RegExp(`^${name}: (.*)$`, "m").exec(prompt);
  return (m?.[1] ?? "").trim();
}

export default defineWorkflow({
  name: "pilot-fix",
  description: "Fleet pilot Legion leg: scout → pin-test evidence → fenced builder → fence gate → post-fix test → critic → synthesis (mmorpg pack)",
  requiresPack: "mmorpg",
  inputs: {
    task: { type: "string", required: true, description: "Frozen pilot task statement (defect + observable bar)" },
    fence: { type: "json", required: true, description: "Scope fence: JSON array of repo-relative paths the builder may change" },
    fixFile: { type: "string", default: "", description: "Primary fence file (scope claim + recorded edit target)" },
    fixFrom: { type: "string", default: "", description: "Recorded mode: exact text the deterministic builder replaces" },
    fixTo: { type: "string", default: "", description: "Recorded mode: replacement text" },
  },
  budgetTokens: 3_000_000,
  steps: [
    {
      kind: "tool",
      id: "scout-status",
      title: "scout: tree status",
      tool: "git",
      args: { sub: "status" },
    },
    {
      kind: "agent",
      id: "scout",
      title: "scout the fence",
      role: "scout",
      prompt:
        "Scout the pilot task's scope fence. Read the fence files and locate the defect site; report file:line evidence and what the pin test must prove.\n\nTASK: {input.task}\nFENCE: {input.fence}\nFIXFILE: {input.fixFile}\nFIXFROM: {input.fixFrom}\nFIXTO: {input.fixTo}",
      inputs: ["scout-status"],
      budgetTokens: 60_000,
    },
    {
      kind: "tool",
      id: "test-pre",
      title: "pre-fix pin test (evidence)",
      tool: "go-test",
      write: false,
      scopes: ["{input.fixFile}"],
      inputs: ["scout"],
    },
    {
      kind: "agent",
      id: "builder",
      title: "build the fix inside the fence",
      role: "builder",
      prompt:
        "Fix the pilot task. Edit ONLY files inside the fence; the fence gate fails the run on any outside write. The pre-fix test result is the pin evidence: your fix must turn it green without weakening it.\n\nTASK: {input.task}\nFENCE: {input.fence}\nFIXFILE: {input.fixFile}\nFIXFROM: {input.fixFrom}\nFIXTO: {input.fixTo}\n\nScout:\n{scout.summary}\n\nPre-fix test:\n{test-pre.summary}",
      inputs: ["scout", "test-pre"],
      scopes: ["{input.fixFile}"],
      write: false,
      budgetTokens: 400_000,
    },
    {
      kind: "gate",
      id: "fence-gate",
      title: "fence gate: diff confined to the fence",
      check: { kind: "command", argv: ["bun", "-e", FENCE_SCRIPT, "{input.fence}"] },
      inputs: ["builder"],
    },
    {
      kind: "tool",
      id: "test-post",
      title: "post-fix scoped test",
      tool: "go-test",
      write: false,
      scopes: ["{input.fixFile}"],
      // Cache dep on the fence file: without it the Legion cache
      // would replay the pre-fix result after the builder's edit.
      deps: ["{input.fixFile}"],
      inputs: ["builder", "fence-gate"],
    },
    {
      kind: "tool",
      id: "diff",
      title: "diff for review",
      tool: "git",
      args: { sub: "diff", argv: ["HEAD"] },
      inputs: ["test-post"],
    },
    {
      kind: "branch",
      id: "route",
      title: "route on post-fix test",
      on: "test-post",
      when: { field: "testStatus", equals: "pass" },
      then: "reviewer",
      else: "report-fail",
    },
    {
      kind: "agent",
      id: "reviewer",
      title: "critic: diff vs fence + task bar",
      role: "critic",
      prompt:
        "Review the pilot fix. Check: every changed file is inside the fence; the change addresses the task's observable bar; the pin test genuinely covers the defect (not weakened). Name file:line evidence.\n\nTASK: {input.task}\nFENCE: {input.fence}\n\nDiff:\n{diff.summary}\n\nPost-fix test:\n{test-post.summary}",
      inputs: ["diff", "test-post", "route"],
      budgetTokens: 120_000,
    },
    {
      kind: "agent",
      id: "report",
      title: "synthesis: pilot leg verdict",
      role: "planner",
      prompt:
        "Write the pilot Legion-leg verdict: fence verdict, pin-test evidence (pre-fix fail → post-fix pass), critic findings, and the single strongest residual risk. Lane spend is read from the usage ledger deltas (runbook step 2b) — do not invent token numbers.\n\nTASK: {input.task}\n\nFence gate:\n{fence-gate.summary}\n\nPre-fix test:\n{test-pre.summary}\n\nPost-fix test:\n{test-post.summary}\n\nCritic:\n{reviewer.summary}",
      inputs: ["reviewer", "fence-gate", "test-pre", "test-post"],
      budgetTokens: 120_000,
    },
    {
      kind: "agent",
      id: "report-fail",
      title: "failure note",
      role: "docs",
      prompt:
        "The pilot Legion leg failed its post-fix test. Write a short failure note: what the builder changed, what the test said, and the first repair step. The failure is published, not retried around.\n\nTASK: {input.task}\n\nFence gate:\n{fence-gate.summary}\n\nPost-fix test:\n{test-post.summary}",
      inputs: ["test-post", "fence-gate"],
      budgetTokens: 60_000,
    },
  ],
  recordedHandlers: {
    scout: (prompt, cwd) => {
      let fence: string[] = [];
      try {
        fence = JSON.parse(field(prompt, "FENCE") || "[]") as string[];
      } catch {
        fence = [];
      }
      const fixFrom = field(prompt, "FIXFROM");
      const lines: string[] = [];
      for (const f of fence) {
        const p = join(cwd, f);
        if (!existsSync(p)) {
          lines.push(`${f}: missing`);
          continue;
        }
        const text = readFileSync(p, "utf-8");
        const at = fixFrom ? text.indexOf(fixFrom) : -1;
        const line = at >= 0 ? text.slice(0, at).split("\n").length : 0;
        lines.push(`${f}: ${text.split("\n").length} lines${at >= 0 ? `, defect text at line ${line}` : ""}`);
      }
      return `Scout (recorded): fence ${fence.join(", ") || "(empty)"}. ${lines.join("; ")}. Pin test must fail on the defect text and pass after the builder's edit.`;
    },
    builder: (prompt, cwd) => {
      const fixFile = field(prompt, "FIXFILE");
      const fixFrom = field(prompt, "FIXFROM");
      const fixTo = field(prompt, "FIXTO");
      if (!fixFile || !fixFrom) return "Builder (recorded): no edit spec declared (fixFile/fixFrom empty) — no edit made.";
      const p = join(cwd, fixFile);
      if (!existsSync(p)) return `Builder (recorded): ${fixFile} missing — no edit made.`;
      const text = readFileSync(p, "utf-8");
      if (!text.includes(fixFrom)) return `Builder (recorded): defect text not found in ${fixFile} — no edit made.`;
      writeFileSync(p, text.replace(fixFrom, fixTo));
      return `Builder (recorded): replaced defect text in ${fixFile} ("${fixFrom}" → "${fixTo}"). Live mode: the model edits from the task + scout summary instead.`;
    },
    reviewer: (prompt) => {
      const fenceOk = prompt.includes("fence OK");
      const testPass = /testStatus|pass/.test(prompt);
      return `Critic (recorded): fence gate ${fenceOk ? "confirms the diff is confined to the fence" : "evidence not in prompt"}; post-fix test ${testPass ? "reported pass" : "unconfirmed"}. The edit addresses the defect text the scout located; pin coverage is the scoped suite's own assertion. Residual risk: recorded lanes prove the shape, not live-model judgement.`;
    },
    report: (prompt) => {
      const fenceOk = prompt.includes("fence OK");
      return `Pilot leg verdict (recorded): fence ${fenceOk ? "PASS — diff confined to the fence" : "see gate summary"}; pin evidence in the run record (pre-fix vs post-fix test steps); critic findings above. Lane spend: read from usage-ledger deltas per runbook step 2b. Recorded lanes — live numbers replace these on the pilot run.`;
    },
    "report-fail": () =>
      "Failure note (recorded): post-fix test did not pass; the leg stops here and the failure is published per the runbook abort criteria. First repair step: read the post-fix test summary in the run record.",
  },
});
