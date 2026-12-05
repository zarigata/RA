// matrix-refresh — the P4.3 slice pattern as a saved workflow
// (P4.9). Tool workers inventory the current matrix, parallel
// builders draft one profile entry per candidate, an apply tool
// inserts the drafts, and two deterministic gates (smoke + matrix
// tests) must pass before the docs step summarises. This is the
// Legion pilot's shape (ra/src/legion/pilot.ts) expressed as a
// re-runnable plan: swap the candidates input, re-run.
//
// Recorded mode: the draft handler below does the real file work
// from the candidate specs (same contract as the pilot's recorded
// lane — tokens chars/4 over real prompts, live drafting unproven
// until an endpoint runs it).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineWorkflow } from "../ra/src/workflows/index.ts";

interface Candidate {
  id: string;
  model: string;
  family: string;
  tier: string;
  aliases: string[];
  patch: Record<string, unknown>;
  evidence: string;
}

function tsLiteral(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") return v >= 1000 ? v.toLocaleString("en-US").replace(/,/g, "_") : String(v);
  if (Array.isArray(v)) return `[${v.map(tsLiteral).join(", ")}]`;
  if (v && typeof v === "object") return `{ ${Object.entries(v as Record<string, unknown>).map(([k, val]) => `${k}: ${tsLiteral(val)}`).join(", ")} }`;
  return JSON.stringify(v);
}

function renderEntry(c: Candidate): string {
  const patch = { ...c.patch, notes: `matrix-refresh (2026-12-04): ${c.evidence}. Smoke-passed only — not tuned until live evals land.` };
  const fields = Object.entries(patch).map(([k, v]) => `    ${k}: ${tsLiteral(v)},`).join("\n");
  return `  profile(${JSON.stringify(c.id)}, ${JSON.stringify(c.model)}, ${JSON.stringify(c.family)}, ${JSON.stringify(c.tier)}, [${c.aliases.map((a) => JSON.stringify(a)).join(", ")}], {\n${fields}\n  }),`;
}

export default defineWorkflow({
  name: "matrix-refresh",
  description: "Draft + apply harness profile candidates, gated by smoke and matrix tests (P4.3 slice pattern)",
  inputs: {
    candidates: {
      type: "json",
      description: "Candidate profiles to draft: [{id, model, family, tier, aliases, patch, evidence}]",
      default: [
        { id: "claude-opus-4.5", model: "Claude Opus 4.5", family: "anthropic", tier: "frontier-cloud", aliases: ["claude-opus-4.5"], patch: { roles: { planner: 5, builder: 5, critic: 4, scout: 3 } }, evidence: "SWE-bench Verified 79.2% official (META_LOG 2026-12-04); prior Opus generation still routed" },
        { id: "claude-opus-4.7", model: "Claude Opus 4.7", family: "anthropic", tier: "frontier-cloud", aliases: ["claude-opus-4.7"], patch: { roles: { planner: 5, builder: 5, critic: 4, scout: 3 } }, evidence: "Epoch constant-scaffold 83.5% (META_LOG 2026-12-04); between Opus 4.8 and 5 in the line" },
        { id: "grok-4.5", model: "Grok 4.5", family: "xai", tier: "mid-cloud", aliases: ["grok-4.5"], patch: { roles: { planner: 3, builder: 4, critic: 3, scout: 3 } }, evidence: "Refresh-tail candidate below Grok 4.7; provisional — thin coding record" },
      ],
    },
  },
  budgetTokens: 600_000,
  tools: {
    "apply-profiles": {
      command: ["bun", "{cwd}/ra/src/legion/apply-profiles-cli.ts", "{cwd}/ra/src/harness/matrix.ts", "{cwd}/ra/tests/harness-matrix.test.ts", "{cwd}/.ra-workflows/matrix-refresh/drafts"],
      description: "Insert drafted profile entries into matrix.ts + update count pins",
      timeoutMs: 60_000,
    },
  },
  steps: [
    {
      kind: "tool",
      id: "grep-ids",
      title: "grep existing profile ids",
      tool: "grep",
      args: { pattern: 'profile\\("', dir: "ra/src/harness" },
      deps: ["ra/src/harness/matrix.ts"],
    },
    {
      kind: "parallel",
      id: "draft",
      title: "draft candidate entries in parallel",
      inputs: ["grep-ids"],
      forEach: {
        over: "input.candidates",
        maxItems: 12,
        step: {
          kind: "agent",
          id: "draft-entry",
          title: "draft one profile entry",
          role: "builder",
          prompt: "INDEX:{index}\nCANDIDATE:{item}\nDraft the harness profile entry for this candidate. Existing ids are in the prior step; follow matrix conventions: tier defaults carry common fields, overrides only where evidence justifies them, every note states smoke-passed, not tuned.",
          scopes: [".ra-workflows/matrix-refresh/drafts/group-{index}.ts"],
          budgetTokens: 30_000,
        },
      },
    },
    {
      kind: "tool",
      id: "apply",
      title: "insert drafted profiles into matrix.ts",
      tool: "apply-profiles",
      args: {},
      scopes: ["ra/src/harness/matrix.ts", "ra/tests/harness-matrix.test.ts"],
      inputs: ["draft"],
    },
    {
      kind: "gate",
      id: "smoke-gate",
      title: "harness smoke gate",
      check: { kind: "command", argv: ["bun", "{cwd}/ra/src/cli.ts", "harness", "smoke", "--json"] },
      inputs: ["apply"],
    },
    {
      kind: "gate",
      id: "tests-gate",
      title: "harness matrix tests",
      check: { kind: "test", files: ["ra/tests/harness-matrix.test.ts"] },
      inputs: ["apply"],
    },
    {
      kind: "agent",
      id: "summarise",
      title: "summarise the refresh",
      role: "docs",
      prompt: "Summarise this matrix refresh from the step evidence. Apply: {apply.summary}\nSmoke gate: {smoke-gate.summary}\nTests gate: {tests-gate.summary}\nName what remains unproven (live evals; profiles stay smoke-passed, not tuned).",
      inputs: ["apply", "smoke-gate", "tests-gate"],
      budgetTokens: 30_000,
    },
  ],
  recordedHandlers: {
    "draft-entry": (prompt, cwd) => {
      const idx = Number(prompt.match(/INDEX:(\d+)/)?.[1] ?? 0);
      const jsonLine = prompt.match(/CANDIDATE:(\{.*\})/)?.[1] ?? "{}";
      const candidate = JSON.parse(jsonLine) as Candidate;
      const dir = join(cwd, ".ra-workflows", "matrix-refresh", "drafts");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `group-${idx}.ts`);
      writeFileSync(file, `${renderEntry(candidate)}\n`);
      return `Drafted profile entry ${candidate.id} to ${file}. Skipped: live-eval tuning (no endpoint). Not checked: live model behaviour.`;
    },
    summarise: (prompt) => {
      const inserted = prompt.match(/inserted:([a-z0-9.,-]*)/)?.[1] ?? "";
      const smoke = /gate PASS/.test(prompt) ? "smoke gate PASS" : "smoke gate outcome in evidence";
      return `Matrix refresh: inserted ${inserted || "(none — candidates already present)"}; ${smoke}; matrix tests gate recorded. Profiles remain smoke-passed, not tuned — live evals still pending an endpoint.`;
    },
  },
});
