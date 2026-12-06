// Harness smoke gate (P4.2): offline, deterministic proof that each
// profile's harness machinery works — tool-call repair corpus, edit-format
// corpus, budget/pressure checks, schema validation. No live model calls,
// no spend. Live-model evals are P4.3; a profile is "tuned" only after those.
//
// A repair case tagged `requires: "aggressive"` is an expected miss for a
// strict profile (strict profiles legitimately reject that garbage) — it
// counts against the profile only when its repair rank covers the case.
// `requires: "reject"` must fail for every profile.

import {
  bestRole,
  listHarnessProfiles,
  pressureState,
  validateProfile,
  type EditFormat,
  type HarnessProfile,
  type RepairStrategy,
} from "./matrix.ts";
import { applyEdit, repairToolCall, REPAIR_RANK } from "./repair.ts";

interface ToolCase {
  name: string;
  raw: string;
  /** Expected RA verb prefix when repaired; null = must be rejected. */
  expectVerb: string | null;
  requires: RepairStrategy | "reject";
}

export const TOOL_CORPUS: ToolCase[] = [
  { name: "clean-json", raw: '{"name":"read","arguments":{"path":"src/a.ts"}}', expectVerb: "READ", requires: "strict" },
  { name: "fenced-json", raw: "```json\n{\"name\":\"bash\",\"arguments\":{\"command\":\"bun test\"}}\n```", expectVerb: "BASH", requires: "strict" },
  { name: "xml-invoke", raw: '<invoke name="read"><parameter name="path">src/b.ts</parameter></invoke>', expectVerb: "READ", requires: "strict" },
  // P5.2 live iteration (2026-12-06): GLM served live wraps RA verb text in
  // its native <tool_call> dialect — 65/96 glm-5.3 failures were this shape.
  { name: "toolcall-verb-orphan", raw: "<tool_call>GLOB tests/**/*.py</arg_value></tool_call>", expectVerb: "GLOB", requires: "strict" },
  { name: "toolcall-verb-read", raw: "<tool_call>READ ledger.py</arg_value></tool_call>", expectVerb: "READ", requires: "strict" },
  { name: "toolcall-argkey", raw: "<tool_call>glob<arg_key>pattern</arg_key><arg_value>**/*.ts</arg_value></tool_call>", expectVerb: "GLOB", requires: "strict" },
  { name: "toolcall-json", raw: '<tool_call>{"name":"read","arguments":{"path":"src/h.ts"}}</tool_call>', expectVerb: "READ", requires: "strict" },
  { name: "toolcall-unterminated", raw: "<tool_call>BASH bun test", expectVerb: "BASH", requires: "strict" },
  { name: "toolcall-unknown", raw: "<tool_call>TELEPORT mars</tool_call>", expectVerb: null, requires: "reject" },
  { name: "ra-text", raw: "GREP TODO src", expectVerb: "GREP", requires: "strict" },
  { name: "trailing-comma", raw: '{"name":"read","arguments":{"path":"src/c.ts",},}', expectVerb: "READ", requires: "lenient" },
  { name: "prose-wrapped", raw: 'I will read the file now.\n```json\n{"name":"read","arguments":{"path":"src/d.ts"}}\n```\nThat should work.', expectVerb: "READ", requires: "lenient" },
  { name: "prose-braces", raw: 'Calling the tool: {"name":"glob","arguments":{"pattern":"**/*.ts"}} — done.', expectVerb: "GLOB", requires: "lenient" },
  { name: "single-quotes", raw: "{'name':'read','arguments':{'path':'src/e.ts'}}", expectVerb: "READ", requires: "aggressive" },
  { name: "truncated", raw: '{"name":"read","arguments":{"path":"src/f.ts"', expectVerb: "READ", requires: "aggressive" },
  { name: "lowercase-verb", raw: "read src/g.ts", expectVerb: "READ", requires: "aggressive" },
  { name: "garbage-prose", raw: "I think the answer is probably in the config file somewhere.", expectVerb: null, requires: "reject" },
  { name: "unknown-tool", raw: '{"name":"teleport","arguments":{"where":"mars"}}', expectVerb: null, requires: "reject" },
  { name: "empty", raw: "", expectVerb: null, requires: "reject" },
];

interface EditCase {
  name: string;
  format: EditFormat;
  content: string;
  edit: string;
  expected: string | null; // null = must be rejected
}

const BASE_FILE = "export function add(a: number, b: number) {\n  return a - b;\n}\n";

export const EDIT_CORPUS: EditCase[] = [
  {
    name: "sr-fix-operator",
    format: "search-replace",
    content: BASE_FILE,
    edit: "<<<<<<< OLD\n  return a - b;\n=======\n  return a + b;\n>>>>>>> NEW",
    expected: "export function add(a: number, b: number) {\n  return a + b;\n}\n",
  },
  {
    name: "sr-missing-old",
    format: "search-replace",
    content: BASE_FILE,
    edit: "<<<<<<< OLD\n  return a * b;\n=======\n  return a + b;\n>>>>>>> NEW",
    expected: null,
  },
  {
    name: "sr-ambiguous",
    format: "search-replace",
    content: "x\nx\n",
    edit: "<<<<<<< OLD\nx\n=======\ny\n>>>>>>> NEW",
    expected: null,
  },
  {
    name: "diff-fix-operator",
    format: "diff",
    content: BASE_FILE,
    edit: "@@ -1,3 +1,3 @@\n export function add(a: number, b: number) {\n-  return a - b;\n+  return a + b;\n }",
    expected: "export function add(a: number, b: number) {\n  return a + b;\n}\n",
  },
  {
    name: "diff-context-mismatch",
    format: "diff",
    content: BASE_FILE,
    edit: "@@ -1,3 +1,3 @@\n export function sub(a: number, b: number) {\n-  return a - b;\n+  return a + b;\n }",
    expected: null,
  },
  {
    name: "whole-file-rewrite",
    format: "whole-file",
    content: BASE_FILE,
    edit: "export function add(a: number, b: number) {\n  return a + b;\n}\n",
    expected: "export function add(a: number, b: number) {\n  return a + b;\n}\n",
  },
  {
    name: "whole-file-rejects-diff",
    format: "whole-file",
    content: BASE_FILE,
    edit: "@@ -1,3 +1,3 @@\n-  return a - b;\n+  return a + b;",
    expected: null,
  },
  {
    name: "diff-rejects-search-replace",
    format: "diff",
    content: BASE_FILE,
    edit: "<<<<<<< OLD\n  return a - b;\n=======\n  return a + b;\n>>>>>>> NEW",
    expected: null,
  },
];

export interface ProfileSmoke {
  id: string;
  checks: number;
  passed: number;
  failed: number;
  failures: string[];
}

export interface SmokeReport {
  generatedAt: string;
  profiles: ProfileSmoke[];
  totals: { profiles: number; checks: number; passed: number; failed: number };
  ok: boolean;
}

export function smokeProfile(p: HarnessProfile): ProfileSmoke {
  const failures: string[] = [];
  let checks = 0;
  const check = (name: string, ok: boolean, detail = "") => {
    checks++;
    if (!ok) failures.push(detail ? `${name}: ${detail}` : name);
  };

  // Schema + budget sanity.
  const errors = validateProfile(p);
  check("schema", errors.length === 0, errors.join("; "));
  check("budget-floor", p.contextBudget >= 8192, `budget ${p.contextBudget} below 8192 floor`);
  check("best-role", p.roles[bestRole(p)] >= 3, "no role fits at 3+");

  // Compaction contract sanity (P6.4): the effective threshold
  // (min of budget×low-watermark and window×frac, mirroring
  // compactionThresholdTokens) must fire before the critical
  // watermark, and mega-windows must compact at ≤45% of window —
  // the Dec-1 Claude Code point; filling a 1M window is context rot.
  const thresholdTokens = Math.min(
    p.contextBudget,
    Math.floor(p.contextWindow * p.compaction.thresholdFrac),
    Math.floor(p.contextBudget * p.pressure.low),
  );
  check("compaction/threshold-before-critical", thresholdTokens <= p.contextBudget * p.pressure.critical,
    `threshold ${thresholdTokens} after critical watermark`);
  if (p.contextWindow >= 1_000_000) {
    check("compaction/mega-window-frac", p.compaction.thresholdFrac <= 0.45,
      `1M-class window compacts at ${p.compaction.thresholdFrac} (>0.45)`);
  }
  check("compaction/verbatim-tail", p.compaction.verbatimTail >= 2, "verbatim tail under 2 messages");
  check("tool-output/budget", p.toolOutput.headTailChars >= 2000, "tool-output budget under 2000 chars");

  // Pressure thresholds fire at the profile's own watermarks.
  const b = p.contextBudget;
  check("pressure-ok", pressureState(p, 0) === "ok");
  check("pressure-low", pressureState(p, Math.ceil(b * p.pressure.low)) === "low");
  check("pressure-critical", pressureState(p, Math.ceil(b * p.pressure.critical)) === "critical");
  check("pressure-over", pressureState(p, b * 2) === "critical");

  // Tool-call repair corpus (applicable cases only).
  for (const c of TOOL_CORPUS) {
    const result = repairToolCall(c.raw, p);
    if (c.requires === "reject") {
      check(`tool/${c.name}`, !result.ok, "garbage was accepted");
    } else if (REPAIR_RANK[c.requires] <= REPAIR_RANK[p.toolCall.repair]) {
      check(
        `tool/${c.name}`,
        result.ok && (result.text ?? "").startsWith(c.expectVerb!),
        result.ok ? `got ${JSON.stringify(result.text)}` : (result.error ?? "repair failed"),
      );
    }
  }

  // Edit corpus: the profile's own format must apply cleanly and reject bad payloads.
  for (const c of EDIT_CORPUS.filter((e) => e.format === p.editFormat)) {
    const result = applyEdit(c.content, c.edit, p.editFormat);
    if (c.expected === null) {
      check(`edit/${c.name}`, !result.ok, "bad edit was applied");
    } else {
      check(`edit/${c.name}`, result.ok && result.content === c.expected, result.error ?? "content mismatch");
    }
  }
  // Cross-format corruption guard: another format's payload must not apply.
  const foreign = EDIT_CORPUS.find((e) => e.format !== p.editFormat && e.expected !== null);
  if (foreign) {
    const result = applyEdit(foreign.content, foreign.edit, p.editFormat);
    check("edit/cross-format-guard", !result.ok, `foreign ${foreign.format} payload applied as ${p.editFormat}`);
  }

  return { id: p.id, checks, passed: checks - failures.length, failed: failures.length, failures };
}

export function runHarnessSmoke(profiles: HarnessProfile[] = listHarnessProfiles()): SmokeReport {
  const results = profiles.map(smokeProfile);
  const totals = {
    profiles: results.length,
    checks: results.reduce((n, r) => n + r.checks, 0),
    passed: results.reduce((n, r) => n + r.passed, 0),
    failed: results.reduce((n, r) => n + r.failed, 0),
  };
  return { generatedAt: new Date().toISOString(), profiles: results, totals, ok: totals.failed === 0 };
}

export function formatSmokeReport(report: SmokeReport): string {
  const lines = [
    `RA harness smoke — ${report.totals.profiles} profiles, ${report.totals.passed}/${report.totals.checks} checks passed, ${report.totals.failed} failed`,
    "(offline gate: repair corpus + edit corpus + budget/pressure + schema; live-model evals are P4.3)",
  ];
  for (const p of report.profiles) {
    lines.push(`  ${p.failed === 0 ? "✓" : "✗"} ${p.id.padEnd(22)} ${p.passed}/${p.checks}`);
    for (const f of p.failures) lines.push(`      ${f}`);
  }
  lines.push(report.ok ? "RA harness smoke: PASS" : "RA harness smoke: FAIL");
  return lines.join("\n");
}
