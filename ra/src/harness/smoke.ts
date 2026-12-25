// Harness smoke gate (P4.2): offline, deterministic proof that each
// profile's harness machinery works — tool-call repair corpus, edit-format
// corpus, budget/pressure checks, schema validation. No live model calls,
// no spend. Live-model evals are P4.3; a profile is "tuned" only after those.
//
// A repair case tagged `requires: "aggressive"` is an expected miss for a
// strict profile (strict profiles legitimately reject that garbage) — it
// counts against the profile only when its repair rank covers the case.
// `requires: "reject"` must fail for every profile.

import { BRAND } from "../brand.ts";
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
import { harnessHintLines } from "./wiring.ts";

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
  // W3 family dialects (2026-12-08): native encodings are strict-level
  // (unambiguous envelopes, like XML invoke); leakage shapes gate at
  // lenient/aggressive. Each case plants one family's dialect shape.
  { name: "function-calls-wrapper", raw: '<function_calls><invoke name="read"><parameter name="path">src/i.ts</parameter></invoke></function_calls>', expectVerb: "READ", requires: "strict" },
  { name: "kimi-toolcall", raw: '<|tool_call_begin|>functions.read:0<|tool_call_argument_begin|>{"path": "src/j.ts"}<|tool_call_end|>', expectVerb: "READ", requires: "strict" },
  { name: "deepseek-toolsep", raw: '<｜tool▁call▁begin｜>function<｜tool▁sep｜>bash\n```json\n{"command": "bun test"}\n```<｜tool▁call▁end｜>', expectVerb: "BASH", requires: "strict" },
  { name: "mistral-toolcalls", raw: '[TOOL_CALLS] [{"name": "grep", "arguments": {"pattern": "TODO"}}]', expectVerb: "GREP", requires: "strict" },
  { name: "nemotron-toolcall", raw: '<TOOLCALL>[{"name": "glob", "arguments": {"pattern": "src/**/*.ts"}}]</TOOLCALL>', expectVerb: "GLOB", requires: "strict" },
  { name: "qwen-function-tag", raw: '<function=read><parameter=path>src/k.ts</parameter></function>', expectVerb: "READ", requires: "strict" },
  { name: "thinking-strip-ra", raw: "<think>I should check the parser first.</think>\nREAD src/l.ts", expectVerb: "READ", requires: "lenient" },
  { name: "thinking-strip-json", raw: '<thinking>plan: read it</thinking>\n{"name":"read","arguments":{"path":"src/m.ts"}}', expectVerb: "READ", requires: "lenient" },
  { name: "harmony-strip", raw: "<|start|>assistant<|channel|>analysis<|message|>thinking about it<|end|><|start|>assistant<|channel|>final<|message|>READ src/n.ts<|end|>", expectVerb: "READ", requires: "lenient" },
  { name: "pythonic-call", raw: 'read(path="src/o.ts")', expectVerb: "READ", requires: "lenient" },
  { name: "thinking-unclosed", raw: "<think>long reasoning that never closes\nREAD src/p.ts", expectVerb: "READ", requires: "aggressive" },
  { name: "js-object", raw: '{name: "read", arguments: {path: "src/q.ts"}}', expectVerb: "READ", requires: "aggressive" },
  { name: "thinking-only", raw: "<think>I am still deciding what to do.</think>", expectVerb: null, requires: "reject" },
  { name: "pythonic-unknown", raw: 'teleport(where="mars")', expectVerb: null, requires: "reject" },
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

// W1-m smoke entry bounds (PROVISIONAL, 2026-12-25): corpora are
// shared gate fixtures — freeze them (matrix registry precedent) so
// no caller can poison later smoke runs by pushing junk/huge cases.
function deepFreezeCorpus<T>(v: T): T {
  if (v && typeof v === "object") {
    for (const child of Object.values(v as Record<string, unknown>)) deepFreezeCorpus(child);
    Object.freeze(v);
  }
  return v;
}
deepFreezeCorpus(TOOL_CORPUS);
deepFreezeCorpus(EDIT_CORPUS);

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

// W1-m smoke entry bounds (PROVISIONAL, 2026-12-25): hostile probe
// found null/junk profiles and non-array profile lists threw raw, a
// 200k id rode whole into the report, 5,000 profiles ran unbounded,
// and an empty run reported ok:true (a gate passing nothing). Caps
// mirror prior slices (id 512 / rows 1,000 / prose 2,048); junk
// degrades to failed checks, never a throw or a silent pass; valid
// profiles are byte-identical (before/after dump diff).
export const SMOKE_ID_MAX_CHARS = 512;
export const SMOKE_MAX_PROFILES = 1_000;
export const SMOKE_FAILURE_MAX_CHARS = 2_048;
function safeGet(o: unknown, key: string): unknown {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[key] : undefined; }
  catch { return undefined; }
}
function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : NaN;
}
function boundSmokeId(v: unknown): string {
  if (typeof v !== "string") return "";
  if (v.length <= SMOKE_ID_MAX_CHARS) return v;
  const marker = `\u2026 [truncated: ${v.length} chars exceeds the ${SMOKE_ID_MAX_CHARS}-char cap]`;
  return v.slice(0, SMOKE_ID_MAX_CHARS - marker.length) + marker;
}
function boundFailure(text: string): string {
  if (text.length <= SMOKE_FAILURE_MAX_CHARS) return text;
  const marker = `\u2026 [failure truncated: ${text.length} chars exceeds the ${SMOKE_FAILURE_MAX_CHARS}-char cap]`;
  return text.slice(0, SMOKE_FAILURE_MAX_CHARS - marker.length) + marker;
}

export function smokeProfile(p: HarnessProfile): ProfileSmoke {
  const failures: string[] = [];
  let checks = 0;
  const check = (name: string, ok: boolean, detail = "") => {
    checks++;
    if (!ok) failures.push(boundFailure(detail ? `${name}: ${detail}` : name));
  };
  // Extract every field once through safeGet: hostile getters and
  // junk nesting degrade to NaN/"" (failed checks), never a throw.
  const q = asObj(p);
  const compaction = asObj(safeGet(q, "compaction"));
  const pressure = asObj(safeGet(q, "pressure"));
  const toolOutput = asObj(safeGet(q, "toolOutput"));
  const toolCall = asObj(safeGet(q, "toolCall"));
  const roles = asObj(safeGet(q, "roles"));
  const contextBudget = num(safeGet(q, "contextBudget"));
  const contextWindow = num(safeGet(q, "contextWindow"));
  const thresholdFrac = num(safeGet(compaction, "thresholdFrac"));
  const verbatimTail = num(safeGet(compaction, "verbatimTail"));
  const pressureLow = num(safeGet(pressure, "low"));
  const pressureCritical = num(safeGet(pressure, "critical"));
  const headTailChars = num(safeGet(toolOutput, "headTailChars"));
  const format = safeGet(toolCall, "format");
  const repair = safeGet(toolCall, "repair");
  const editFormat = safeGet(q, "editFormat");
  // Normalized view for delegates: repairToolCall dereferences
  // profile.toolCall.repair raw; junk repair degrades to strict
  // (schema check already fails the profile). Valid = identical.
  const view = {
    contextBudget, contextWindow, editFormat,
    pressure: { low: pressureLow, critical: pressureCritical },
    roles: {
      builder: num(safeGet(roles, "builder")), planner: num(safeGet(roles, "planner")),
      critic: num(safeGet(roles, "critic")), scout: num(safeGet(roles, "scout")),
    },
    toolCall: {
      format, maxRepairAttempts: safeGet(toolCall, "maxRepairAttempts"),
      repair: repair === "lenient" || repair === "aggressive" ? repair : "strict",
    },
  } as unknown as HarnessProfile;

  // Schema + budget sanity.
  let errors: string[];
  try { errors = validateProfile(p); } catch { errors = ["profile could not be read"]; }
  check("schema", errors.length === 0, errors.join("; "));
  check("budget-floor", contextBudget >= 8192, `budget ${contextBudget} below 8192 floor`);
  check("best-role", view.roles[bestRole(view)] >= 3, "no role fits at 3+");

  // Compaction contract (P6.4/W3): threshold before critical,
  // mega-windows compact at <=45%, tool output a small budget slice,
  // budget leaves window headroom (see git history for rationale).
  const thresholdTokens = Math.min(
    contextBudget,
    Math.floor(contextWindow * thresholdFrac),
    Math.floor(contextBudget * pressureLow),
  );
  check("compaction/threshold-before-critical", thresholdTokens <= contextBudget * pressureCritical,
    `threshold ${thresholdTokens} after critical watermark`);
  if (contextWindow >= 1_000_000) {
    check("compaction/mega-window-frac", thresholdFrac <= 0.45,
      `1M-class window compacts at ${thresholdFrac} (>0.45)`);
  }
  check("compaction/verbatim-tail", verbatimTail >= 2, "verbatim tail under 2 messages");
  check("tool-output/budget", headTailChars >= 2000, "tool-output budget under 2000 chars");
  check("compaction/tool-output-ratio", headTailChars / 4 <= contextBudget * 0.08,
    `tool output ${headTailChars} chars > 8% of budget ${contextBudget}`);
  check("compaction/budget-window-ratio", contextBudget <= contextWindow * 0.85,
    `budget ${contextBudget} > 85% of window ${contextWindow}`);
  check("compaction/effective-window-frac", thresholdTokens <= contextWindow * 0.65,
    `effective compaction at ${thresholdTokens} > 65% of window ${contextWindow}`);

  // W3: hint must name the profile's real tool-call format.
  const hint = harnessHintLines(view).join("\n");
  const hintNeedle =
    format === "native" ? "native function calls"
    : format === "json-fence" ? "fenced JSON"
    : format === "xml-invoke" ? "<invoke"
    : "RA text verbs";
  const knownFormat = format === "native" || format === "json-fence" || format === "xml-invoke" || format === "ra-text";
  check("prompt/hint-format", knownFormat && hint.includes(hintNeedle), `hint does not name format ${String(format)}`);

  const b = contextBudget;
  check("pressure-ok", pressureState(view, 0) === "ok");
  check("pressure-low", pressureState(view, Math.ceil(b * pressureLow)) === "low");
  check("pressure-critical", pressureState(view, Math.ceil(b * pressureCritical)) === "critical");
  check("pressure-over", pressureState(view, b * 2) === "critical");

  // Tool-call repair corpus (applicable cases only).
  for (const c of TOOL_CORPUS) {
    const result = repairToolCall(c.raw, view);
    if (c.requires === "reject") {
      check(`tool/${c.name}`, !result.ok, "garbage was accepted");
    } else if (REPAIR_RANK[c.requires] <= REPAIR_RANK[view.toolCall.repair]) {
      check(
        `tool/${c.name}`,
        result.ok && (result.text ?? "").startsWith(c.expectVerb!),
        result.ok ? `got ${JSON.stringify(result.text)}` : (result.error ?? "repair failed"),
      );
    }
  }

  // Edit corpus: own format applies/rejects; foreign payload guard.
  for (const c of EDIT_CORPUS.filter((e) => e.format === editFormat)) {
    const result = applyEdit(c.content, c.edit, editFormat as EditFormat);
    if (c.expected === null) {
      check(`edit/${c.name}`, !result.ok, "bad edit was applied");
    } else {
      check(`edit/${c.name}`, result.ok && result.content === c.expected, result.error ?? "content mismatch");
    }
  }
  const foreign = EDIT_CORPUS.find((e) => e.format !== editFormat && e.expected !== null);
  if (foreign) {
    const result = applyEdit(foreign.content, foreign.edit, editFormat as EditFormat);
    check("edit/cross-format-guard", !result.ok, `foreign ${foreign.format} payload applied as ${String(editFormat)}`);
  }

  return { id: boundSmokeId(safeGet(q, "id")), checks, passed: checks - failures.length, failed: failures.length, failures };
}

export function runHarnessSmoke(profiles: HarnessProfile[] = listHarnessProfiles()): SmokeReport {
  const list: unknown[] = Array.isArray(profiles) ? profiles : [];
  const results: ProfileSmoke[] = [];
  const n = Math.min(list.length, SMOKE_MAX_PROFILES);
  for (let i = 0; i < n; i++) {
    let entry: unknown;
    try { entry = list[i]; } catch { entry = undefined; }
    results.push(smokeProfile(entry as HarnessProfile));
  }
  if (list.length > SMOKE_MAX_PROFILES) {
    results.push({
      id: "[smoke: profiles truncated]", checks: 1, passed: 0, failed: 1,
      failures: [`profiles: ${list.length} exceeds the ${SMOKE_MAX_PROFILES}-profile cap; ${list.length - SMOKE_MAX_PROFILES} omitted, gate cannot pass on a truncated run`],
    });
  }
  const totals = {
    profiles: results.length,
    checks: results.reduce((sum, r) => sum + r.checks, 0),
    passed: results.reduce((sum, r) => sum + r.passed, 0),
    failed: results.reduce((sum, r) => sum + r.failed, 0),
  };
  // An empty/junk run must never read as a passing gate.
  return { generatedAt: new Date().toISOString(), profiles: results, totals, ok: totals.profiles > 0 && totals.failed === 0 };
}

/** W1-m render bounds (PROVISIONAL, 2026-12-22): fields echoed whole
 *  flooded this render (see docs/assets/w1m-report-render-bounds.txt).
 *  Identifier 512 / prose 2,048 / rows 1,000 / list 100 mirror prior
 *  render slices; truncation/omission named, normal output
 *  byte-identical, already-marked text un-re-truncated. */
export const SMOKE_RENDER_ID_MAX_CHARS = 512;
export const SMOKE_RENDER_PROSE_MAX_CHARS = 2_048;
export const SMOKE_RENDER_MAX_ROWS = 1_000;
export const SMOKE_RENDER_MAX_LIST = 100;
const SMOKE_TRUNC_RE = /… \[[^\]]*truncated[^\]]*\]$/;
function boundSmokeText(text: unknown, cap: number, what: string): string {
  const s = typeof text === "string" ? text : String(text ?? "");
  if (s.length <= cap) return s;
  if (s.length <= cap + 160 && SMOKE_TRUNC_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${what} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}

export function formatSmokeReport(report: SmokeReport): string {
  const totals = (report?.totals ?? {}) as SmokeReport["totals"];
  const profiles = Array.isArray(report?.profiles) ? report.profiles : [];
  const lines = [
    `${BRAND.proseName} harness smoke — ${totals.profiles} profiles, ${totals.passed}/${totals.checks} checks passed, ${totals.failed} failed`,
    "(offline gate: repair corpus + edit corpus + budget/pressure + schema; live-model evals are P4.3)",
  ];
  for (const p of profiles.slice(0, SMOKE_RENDER_MAX_ROWS)) {
    const failures = Array.isArray(p?.failures) ? p.failures : [];
    lines.push(`  ${p?.failed === 0 ? "✓" : "✗"} ${boundSmokeText(p?.id ?? "", SMOKE_RENDER_ID_MAX_CHARS, "profile id").padEnd(22)} ${p?.passed}/${p?.checks}`);
    for (const f of failures.slice(0, SMOKE_RENDER_MAX_LIST)) lines.push(`      ${boundSmokeText(f, SMOKE_RENDER_PROSE_MAX_CHARS, "failure")}`);
    if (failures.length > SMOKE_RENDER_MAX_LIST) lines.push(`      … ${failures.length - SMOKE_RENDER_MAX_LIST} more failure(s) omitted in render (${SMOKE_RENDER_MAX_LIST}-item cap)`);
  }
  if (profiles.length > SMOKE_RENDER_MAX_ROWS) lines.push(`  … ${profiles.length - SMOKE_RENDER_MAX_ROWS} more profile row(s) omitted in render (${SMOKE_RENDER_MAX_ROWS}-row cap)`);
  lines.push(report?.ok ? `${BRAND.proseName} harness smoke: PASS` : `${BRAND.proseName} harness smoke: FAIL`);
  return lines.join("\n");
}
