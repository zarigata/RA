// Legion self-hosting pilot (P4.11 Phase D): RA's lead runs the P4.3
// slice-2 matrix expansion (50 → 75) as a Legion, against a
// single-agent baseline on the same task.
//
// Honesty contract: no model endpoint is reachable from the build VM
// (verified 2026-12-04), so LLM subagents run on the recorded lane
// (recorded.ts): real file work from templates, token counts from the
// actual prompts (chars/4), a stated latency model. Tool workers,
// the smoke gate, and the test suite are fully real. The pilot proves
// scheduling/budgets/claims/cache/tool-first routing and lands real
// profiles; live-model quality and wall-clock remain unproven until
// an endpoint is reachable (parked ask in benchmarks/RESULTS.md).

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readTextFileBounded } from "../server/bounded-json.ts";
import { armProcKill, readProcOutputCapped } from "../proc-output.ts";
import { join } from "node:path";
import type { HarnessTier } from "../harness/matrix.ts";
import { LegionLead } from "./lead.ts";
import { recordedLlmLane } from "./recorded.ts";
import type { LegionRunReport, LegionTask, TreeEmitter } from "./types.ts";
import { loadRaConfig } from "../../../anubis/src/config.ts";
import { ANUBIS_HOME } from "../paths.ts";
import { HookRuntime } from "../hooks/runtime.ts";
import { validateHooksConfig } from "../hooks/config.ts";

export interface CandidateProfile {
  id: string;
  model: string;
  family: string;
  tier: HarnessTier;
  aliases: string[];
  patch: Record<string, unknown>;
  evidence: string;
}

/** P4.3 slice 2 (51–75): queued candidates + ranking refresh 2026-12-04
 *  (OpenRouter top-50 via Tidelines archive, as of 2026-12-03). */
export const CANDIDATES_51_75: CandidateProfile[] = [
  { id: "ernie-5.5-flash", model: "ERNIE 5.5 Flash", family: "baidu", tier: "mid-cloud", aliases: ["ernie-5.5-flash", "ernie"], patch: { costTier: "low", roles: { planner: 3, builder: 3, critic: 2, scout: 4 } }, evidence: "OpenRouter #20, 1.13% (free preview; thin coding record — scout-leaning)" },
  { id: "nemotron-3.5-super-vl", model: "Nemotron 3.5 Super VL", family: "nvidia", tier: "mid-cloud", aliases: ["nemotron-3.5-super-vl", "nemotron-3.5"], patch: { roles: { planner: 3, builder: 3, critic: 3, scout: 5 } }, evidence: "OpenRouter #18, 1.16%; vision-first lane (screenshot QA scout)" },
  { id: "muse-ember", model: "Muse Ember", family: "meta", tier: "mid-cloud", aliases: ["muse-ember"], patch: { costTier: "low", roles: { planner: 3, builder: 4, critic: 3, scout: 4 } }, evidence: "OpenRouter #28, 0.62%, +0.36pp/30d; small Muse sibling of Spark" },
  { id: "inkling-2-small", model: "Inkling 2 Small", family: "generic", tier: "mid-cloud", aliases: ["inkling-2-small", "inkling"], patch: { costTier: "low", roles: { planner: 2, builder: 3, critic: 2, scout: 4 } }, evidence: "OpenRouter #30, 0.47% (Thinking Machines); thin coding record — provisional" },
  { id: "glm-4.7-flash", model: "GLM 4.7 Flash (local)", family: "zhipu-glm", tier: "local-large", aliases: ["glm-4.7-flash", "glm-4.7"], patch: { roles: { planner: 3, builder: 4, critic: 2, scout: 3 } }, evidence: "Queued slice-2 candidate; local GLM lane below the 5.x cloud line" },
  { id: "gpt-5.4-mini", model: "GPT-5.4 Mini", family: "openai", tier: "mid-cloud", aliases: ["gpt-5.4-mini"], patch: { costTier: "low", toolCall: { format: "native", repair: "strict", maxRepairAttempts: 1 }, roles: { planner: 3, builder: 4, critic: 3, scout: 4 } }, evidence: "Queued slice-2 candidate; OpenAI value lane, native calls reliable" },
  { id: "kimi-k2.5", model: "Kimi K2.5", family: "moonshot-kimi", tier: "mid-cloud", aliases: ["kimi-k2.5", "kimi-k2"], patch: { roles: { planner: 4, builder: 4, critic: 3, scout: 3 } }, evidence: "Queued slice-2 candidate; K2 line under the K3.1 Pro flagship" },
  { id: "llama-3.3-70b", model: "Llama 3.3 70B (local)", family: "meta", tier: "local-large", aliases: ["llama3.3:70b", "llama-3.3-70b", "llama3.3"], patch: { contextWindow: 128_000, roles: { planner: 3, builder: 3, critic: 2, scout: 3 } }, evidence: "Queued slice-2 candidate; 70B local workhorse class" },
  { id: "qwen3-32b", model: "Qwen3 32B (local)", family: "qwen", tier: "local-large", aliases: ["qwen3:32b", "qwen3-32b"], patch: { contextWindow: 128_000, roles: { planner: 3, builder: 4, critic: 2, scout: 3 } }, evidence: "Queued slice-2 candidate; mid-size Qwen local builder" },
  { id: "phi-4", model: "Phi-4 (local)", family: "generic", tier: "local-small", aliases: ["phi-4", "phi4"], patch: { contextWindow: 16_000, contextBudget: 12_000, roles: { planner: 2, builder: 3, critic: 1, scout: 2 } }, evidence: "Queued slice-2 candidate; small Microsoft lane, reasoning-leaning; 16k window caps the budget" },
  { id: "ergo-1.0", model: "Amazon Ergo 1.0", family: "generic", tier: "mid-cloud", aliases: ["ergo-1.0", "amazon-ergo"], patch: { roles: { planner: 3, builder: 3, critic: 2, scout: 4 } }, evidence: "OpenRouter #16, 1.25%, new entrant (865B tokens/30d); coding record thin — provisional" },
  { id: "deepseek-v4-flash-0731", model: "DeepSeek V4 Flash 0731", family: "deepseek", tier: "mid-cloud", aliases: ["deepseek-v4-flash-0731", "v4-flash-0731"], patch: { costTier: "low", roles: { planner: 3, builder: 4, critic: 2, scout: 4 } }, evidence: "OpenRouter #22, 1.00%; dated snapshot lane distinct from V4.1 Flash" },
  { id: "deepseek-v4-flash-0423", model: "DeepSeek V4 Flash 0423", family: "deepseek", tier: "mid-cloud", aliases: ["deepseek-v4-flash-0423", "v4-flash-0423"], patch: { costTier: "low", roles: { planner: 3, builder: 4, critic: 2, scout: 4 } }, evidence: "OpenRouter #26, 0.66%; earlier snapshot still routed at scale" },
  { id: "glm-5.2", model: "GLM 5.2", family: "zhipu-glm", tier: "mid-cloud", aliases: ["glm-5.2"], patch: { contextWindow: 1_000_000, contextBudget: 320_000, roles: { planner: 4, builder: 4, critic: 3, scout: 3 } }, evidence: "OpenRouter #32, 0.38%; Epoch Verified 78.7% (max); RA's cloud BIG default family member" },
  { id: "deepseek-v4-pro-0813", model: "DeepSeek V4 Pro 0813", family: "deepseek", tier: "mid-cloud", aliases: ["deepseek-v4-pro-0813", "v4-pro-0813"], patch: { roles: { planner: 4, builder: 4, critic: 3, scout: 3 } }, evidence: "OpenRouter #36, 0.32%; dated Pro snapshot lane" },
  { id: "kimi-k3", model: "Kimi K3", family: "moonshot-kimi", tier: "mid-cloud", aliases: ["kimi-k3"], patch: { roles: { planner: 4, builder: 4, critic: 3, scout: 3 } }, evidence: "OpenRouter #37, 0.30%; K3 base under K3.1 Pro" },
  { id: "mistral-small-24b", model: "Mistral Small 24B (local)", family: "mistral", tier: "local-large", aliases: ["mistral-small:24b", "mistral-small-24b", "mistral-small"], patch: { contextWindow: 128_000, roles: { planner: 3, builder: 3, critic: 2, scout: 3 } }, evidence: "Ollama local staple (24B class); Qwen3.8-27B already profiled in slice 1, so the refresh takes the next local lane" },
  { id: "gemini-3-flash-preview", model: "Gemini 3 Flash Preview", family: "google", tier: "mid-cloud", aliases: ["gemini-3-flash-preview"], patch: { costTier: "low", roles: { planner: 3, builder: 4, critic: 2, scout: 5 } }, evidence: "OpenRouter #41, 0.27%; preview Flash scout lane" },
  { id: "solar-mini-4.5", model: "Solar Mini 4.5", family: "generic", tier: "mid-cloud", aliases: ["solar-mini-4.5", "solar-mini"], patch: { costTier: "low", roles: { planner: 2, builder: 3, critic: 2, scout: 4 } }, evidence: "OpenRouter #42, 0.27% (Upstage); thin coding record — provisional" },
  { id: "gpt-6-luna-pro", model: "GPT-6 Luna Pro", family: "openai", tier: "mid-cloud", aliases: ["gpt-6-luna-pro"], patch: { toolCall: { format: "native", repair: "strict", maxRepairAttempts: 1 }, roles: { planner: 4, builder: 4, critic: 3, scout: 3 } }, evidence: "OpenRouter #43, 0.27%; Pro tier above the Luna value lane" },
  { id: "gemini-4-hydrogen", model: "Gemini 4 Hydrogen", family: "google", tier: "mid-cloud", aliases: ["gemini-4-hydrogen"], patch: { roles: { planner: 4, builder: 4, critic: 3, scout: 4 } }, evidence: "OpenRouter #44, 0.26%; Gemini 4 mid lane between Neon and Carbon" },
  { id: "gemini-3.1-flash-lite", model: "Gemini 3.1 Flash Lite", family: "google", tier: "mid-cloud", aliases: ["gemini-3.1-flash-lite", "gemini-flash-lite"], patch: { costTier: "low", roles: { planner: 2, builder: 3, critic: 2, scout: 5 } }, evidence: "OpenRouter #47, 0.25%; cheapest Gemini scout lane" },
  { id: "gemma4-31b", model: "Gemma 4 31B (local)", family: "google", tier: "local-large", aliases: ["gemma4:31b", "gemma4-31b"], patch: { contextWindow: 128_000, roles: { planner: 3, builder: 3, critic: 2, scout: 4 } }, evidence: "OpenRouter #48, 0.23% hosted; 31B local sibling of the e4b scout" },
  { id: "minimax-m3", model: "MiniMax M3", family: "minimax", tier: "code-specialized", aliases: ["minimax-m3"], patch: { roles: { planner: 3, builder: 5, critic: 3, scout: 3 } }, evidence: "OpenRouter #49, 0.22%; base M3 under the M3.1 Flash lane" },
  { id: "claude-sonnet-5", model: "Claude Sonnet 5", family: "anthropic", tier: "mid-cloud", aliases: ["claude-sonnet-5"], patch: { contextWindow: 1_000_000, contextBudget: 320_000, roles: { planner: 4, builder: 5, critic: 4, scout: 4 } }, evidence: "OpenRouter #45, 0.26%; prior Sonnet generation still routed at scale" },
];

/** PROVISIONAL entry caps (W1-m 2026-12-23): codegen inputs refuse
 *  by name on junk shapes — a NaN pin or "NaN" literal written into
 *  source is worse than a refused run. Legit candidates: 25 entries,
 *  short fields, shallow patches. */
export const PILOT_MAX_CANDIDATES = 256;
export const PILOT_MAX_FIELD_CHARS = 256;
export const PILOT_MAX_EVIDENCE_CHARS = 4_096;
const TS_LITERAL_MAX_DEPTH = 8;
const TS_LITERAL_MAX_ENTRIES = 128;
/** PROVISIONAL hostile re-read caps (W1-m 2026-12-26): entry points
 *  snapshot fields once (guarded) so a throwing/flipping getter can
 *  neither raw-throw nor pass validation then render something else.
 *  Patch keys must be plain identifiers — a hostile key previously
 *  injected arbitrary code into the generated matrix source. */
const PILOT_PATH_CHARS_MAX = 8_192;
const PILOT_SOURCE_CHARS_MAX = 4 * 1024 * 1024;
const PILOT_ENTRY_CHARS_MAX = 262_144;
const PILOT_PATCH_STRING_CHARS_MAX = 8_192;
const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function readField(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  try { return (obj as Record<string, unknown>)[key]; } catch { return undefined; }
}
function snapshotArray(v: unknown, max: number): unknown[] | null {
  if (!Array.isArray(v)) return null;
  let len: unknown;
  try { len = v.length; } catch { return null; }
  if (typeof len !== "number" || !Number.isInteger(len) || len < 0 || len > max) return null;
  const out: unknown[] = [];
  for (let i = 0; i < len; i++) {
    try { out.push(v[i]); } catch { return null; }
  }
  return out;
}
function clonePatch(v: unknown, depth: number): unknown {
  const bad = () => new Error("legion pilot: patch literal is not renderable (plain data, identifier keys, bounded strings) — refusing");
  if (depth > TS_LITERAL_MAX_DEPTH) throw bad();
  if (typeof v === "string") {
    if (v.length > PILOT_PATCH_STRING_CHARS_MAX) throw bad();
    return v;
  }
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw bad();
    return v;
  }
  if (typeof v === "boolean" || v === null) return v;
  if (Array.isArray(v)) {
    const items = snapshotArray(v, TS_LITERAL_MAX_ENTRIES);
    if (!items) throw bad();
    return items.map((x) => clonePatch(x, depth + 1));
  }
  if (v && typeof v === "object") {
    let keys: string[];
    try { keys = Object.keys(v); } catch { throw bad(); }
    if (keys.length > TS_LITERAL_MAX_ENTRIES) throw bad();
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      if (!IDENT_RE.test(k) || k === "__proto__" || k === "constructor" || k === "prototype") throw bad();
      out[k] = clonePatch(readField(v, k), depth + 1);
    }
    return out;
  }
  throw bad();
}

function tsLiteral(v: unknown, depth = 0): string {
  // v is a clonePatch snapshot: plain bounded data, safe to walk.
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") return v >= 1000 ? v.toLocaleString("en-US").replace(/,/g, "_") : String(v);
  if (Array.isArray(v)) return `[${v.map((x) => tsLiteral(x, depth + 1)).join(", ")}]`;
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>);
    return `{ ${entries.map(([k, val]) => `${k}: ${tsLiteral(val, depth + 1)}`).join(", ")} }`;
  }
  return JSON.stringify(v);
}

function saneCandidate(c: CandidateProfile): CandidateProfile {
  const bad = (what: string) => new Error(`legion pilot: candidate ${what} — refusing to render`);
  if (!c || typeof c !== "object" || Array.isArray(c)) throw bad("must be an object");
  const out = {} as CandidateProfile;
  for (const k of ["id", "model", "family", "tier"] as const) {
    const v = readField(c, k);
    if (typeof v !== "string" || !v || v.length > PILOT_MAX_FIELD_CHARS) throw bad(`${k} must be a non-empty string (max ${PILOT_MAX_FIELD_CHARS} chars)`);
    out[k] = v as never;
  }
  const aliases = snapshotArray(readField(c, "aliases"), 32);
  if (!aliases || !aliases.every((a) => typeof a === "string" && a.length <= PILOT_MAX_FIELD_CHARS)) {
    throw bad("aliases must be a string array (max 32)");
  }
  out.aliases = aliases as string[];
  const patch = readField(c, "patch");
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw bad("patch must be an object");
  out.patch = clonePatch(patch, 0) as Record<string, unknown>;
  const evidence = readField(c, "evidence");
  if (typeof evidence !== "string" || evidence.length > PILOT_MAX_EVIDENCE_CHARS) throw bad(`evidence must be a string (max ${PILOT_MAX_EVIDENCE_CHARS} chars)`);
  out.evidence = evidence;
  return out;
}

/** Render one matrix.ts profile entry from a candidate spec. */
export function renderProfileEntry(c: CandidateProfile): string {
  c = saneCandidate(c);
  const patch = { ...c.patch, notes: `P4.3 slice 2 (2026-12-04): ${c.evidence}. Smoke-passed only — not tuned until live evals land.` };
  const fields = Object.entries(patch)
    .map(([k, v]) => `    ${k}: ${tsLiteral(v)},`)
    .join("\n");
  return `  profile(${JSON.stringify(c.id)}, ${JSON.stringify(c.model)}, ${JSON.stringify(c.family)}, ${JSON.stringify(c.tier)}, [${c.aliases.map((a) => JSON.stringify(a)).join(", ")}], {\n${fields}\n  }),`;
}

/**
 * Insert rendered entries before the HARNESS_PROFILES array close,
 * preserving whatever follows it. Anchored on the array close itself
 * (first `  }),\n];` at/after HARNESS_PROFILES), NOT on the following
 * comment: the W1-m bounds block landed between the close and the
 * Bare-model-id comment (2026-12-25) and the old comment-anchored
 * marker silently stopped matching the real matrix. Returns null
 * when no such close exists.
 */
export function insertMatrixEntries(source: string, entries: string[]): string | null {
  if (typeof source !== "string" || source.length > PILOT_SOURCE_CHARS_MAX) {
    throw new Error(`legion pilot: matrix source must be a string (max ${PILOT_SOURCE_CHARS_MAX} chars) — refusing`);
  }
  const snap = snapshotArray(entries, PILOT_MAX_CANDIDATES);
  if (!snap || !snap.every((e) => typeof e === "string" && e.length <= PILOT_ENTRY_CHARS_MAX)) {
    throw new Error(`legion pilot: entries must be a string array (max ${PILOT_MAX_CANDIDATES}, ${PILOT_ENTRY_CHARS_MAX} chars each) — refusing`);
  }
  const marker = "  }),\n];\n";
  const start = source.indexOf("HARNESS_PROFILES");
  const idx = source.indexOf(marker, start >= 0 ? start : 0);
  if (idx < 0) return null;
  return source.slice(0, idx) + `  }),\n${(snap as string[]).join("\n")}\n];\n` + source.slice(idx + marker.length);
}

/** Insert entries before the HARNESS_PROFILES array close. Idempotent per id. */
export function applyCandidatesToMatrix(source: string, candidates: CandidateProfile[]): { source: string; inserted: string[] } {
  if (typeof source !== "string") throw new Error("legion pilot: matrix source must be a string — refusing");
  const snap = snapshotArray(candidates, PILOT_MAX_CANDIDATES);
  if (!snap) {
    throw new Error(`legion pilot: candidates must be an array (max ${PILOT_MAX_CANDIDATES}) — refusing`);
  }
  if (insertMatrixEntries(source, []) === null) throw new Error("matrix insertion marker not found");
  const inserted: string[] = [];
  const entries: string[] = [];
  // W1-m (2026-12-26): idempotence checked only the ORIGINAL source,
  // so a duplicate id inside one batch inserted twice. Track batch ids.
  const seen = new Set<string>();
  for (const raw of snap) {
    const c = saneCandidate(raw as CandidateProfile);
    if (seen.has(c.id) || source.includes(`profile("${c.id}"`)) continue;
    seen.add(c.id);
    entries.push(renderProfileEntry(c));
    inserted.push(c.id);
  }
  if (!entries.length) return { source, inserted };
  return { source: insertMatrixEntries(source, entries)!, inserted };
}

/** Update the harness test's profile-count pins after an expansion,
 *  plus slice-2's resolution pin (glm-5.2 now resolves to its own
 *  profile instead of the glm-5.3-flash family catch-all). */
export function updateCountPins(testSource: string, total: number): string {
  if (typeof testSource !== "string" || testSource.length > PILOT_SOURCE_CHARS_MAX) throw new Error("legion pilot: test source must be a bounded string — refusing");
  // A junk total used to write literal NaN/-5 pins into the suite.
  if (typeof total !== "number" || !Number.isInteger(total) || total <= 0 || total > 100_000) {
    throw new Error(`legion pilot: profile total must be a positive integer (got ${String(total)}) — refusing to write count pins`);
  }
  return testSource
    .replace(/expect\(HARNESS_PROFILES\.length\)\.toBe\(\d+\)/, `expect(HARNESS_PROFILES.length).toBe(${total})`)
    .replace(/expect\(new Set\(HARNESS_PROFILES\.map\(\(p\) => p\.id\)\)\.size\)\.toBe\(\d+\)/, `expect(new Set(HARNESS_PROFILES.map((p) => p.id)).size).toBe(${total})`)
    .replace(/test\("all \d+ carry smoke-passed/, `test("all ${total} carry smoke-passed`)
    .replace(/expect\(report\.totals\.profiles\)\.toBe\(\d+\)/, `expect(report.totals.profiles).toBe(${total})`)
    .replace(/profiles\.length\)\.toBe\(\d+\)/g, `profiles.length).toBe(${total})`)
    .replace(/top-\d+ \(P4\.3 slice 1\): exactly \d+ profiles/, `top-${total} (P4.3 slices 1–2): exactly ${total} profiles`)
    .replace(/\b\d+ profiles\b/g, `${total} profiles`)
    .replace(
      /expect\(resolveHarness\("ollama-cloud\/glm-5\.2"\)\.id\)\.toBe\("glm-5\.3-flash"\);/,
      'expect(resolveHarness("ollama-cloud/glm-5.2").id).toBe("glm-5.2"); // slice 2: glm-5.2 has its own profile now',
    );
}

export interface PilotPaths {
  cwd: string;
  matrixRel: string;
  testRel: string;
  rankingRel: string;
  draftsDir: string;
}

export function pilotPaths(cwd: string): PilotPaths {
  if (typeof cwd !== "string" || cwd.length > PILOT_PATH_CHARS_MAX) cwd = "";
  return {
    cwd,
    matrixRel: "ra/src/harness/matrix.ts",
    testRel: "ra/tests/harness-matrix.test.ts",
    rankingRel: "docs/HARNESS_MATRIX.md",
    draftsDir: join(cwd, ".ra-legion", "pilot-drafts"),
  };
}

function draftHandler(paths: PilotPaths, groups: CandidateProfile[][]) {
  return (prompt: string, _cwd: string) => {
    const m = prompt.match(/DRAFT_GROUP:(\d+)/);
    const idx = m ? Number(m[1]) : 0;
    const group = groups[idx] ?? [];
    mkdirSync(paths.draftsDir, { recursive: true });
    const file = join(paths.draftsDir, `group-${idx}.ts`);
    writeFileSync(file, group.map(renderProfileEntry).join("\n") + "\n");
    return `Drafted ${group.length} profile entries (${group.map((c) => c.id).join(", ")}) to ${file}. Skipped: live-eval tuning (no endpoint). Not checked: live model behaviour.`;
  };
}

export interface PilotResult {
  mode: "legion" | "baseline";
  report: LegionRunReport;
  inserted: string[];
  smokeLine: string;
}

function pilotConfig(paths: PilotPaths, mode: "legion" | "baseline") {
  return {
    maxSubagents: 128,
    llmConcurrency: mode === "legion" ? 3 : 1,
    toolConcurrency: mode === "legion" ? 8 : 1,
    projectBudgetTokens: 500_000,
    shellAllowlist: ["bun"],
    tools: {
      "apply-profiles": {
        command: ["bun", join(paths.cwd, "ra/src/legion/apply-profiles-cli.ts"), join(paths.cwd, paths.matrixRel), join(paths.cwd, paths.testRel), paths.draftsDir],
        description: "Insert drafted profile entries into matrix.ts + update count pins",
        timeoutMs: 60_000,
      },
      "harness-smoke": {
        command: ["bun", "ra/src/cli.ts", "harness", "smoke", "--json"],
        description: "Offline harness smoke gate",
        timeoutMs: 120_000,
      },
      "harness-tests": {
        command: ["bun", "test", "ra/tests/harness-matrix.test.ts"],
        description: "Harness matrix test suite",
        timeoutMs: 180_000,
      },
    },
  };
}

export async function runPilot(
  mode: "legion" | "baseline",
  opts: { cwd: string; candidates?: CandidateProfile[]; emitTree?: TreeEmitter },
): Promise<PilotResult> {
  if (mode !== "legion" && mode !== "baseline") throw new Error(`legion pilot: mode must be "legion" or "baseline" (got ${String(mode)})`);
  const optCwd = readField(opts, "cwd");
  const optCandidates = readField(opts, "candidates");
  const optEmit = readField(opts, "emitTree");
  if (!opts || typeof opts !== "object" || typeof optCwd !== "string" || !optCwd || optCwd.length > PILOT_PATH_CHARS_MAX) {
    throw new Error("legion pilot: opts.cwd must be a non-empty string (bounded) — refusing");
  }
  const candSnap = optCandidates == null ? null : snapshotArray(optCandidates, PILOT_MAX_CANDIDATES);
  if (optCandidates != null && !candSnap) {
    throw new Error(`legion pilot: candidates must be an array (max ${PILOT_MAX_CANDIDATES}) — refusing`);
  }
  const emitTree = typeof optEmit === "function" ? (optEmit as TreeEmitter) : undefined;
  const paths = pilotPaths(optCwd);
  // Snapshot+validate every candidate before anything spawns, so a
  // hostile getter cannot flip a field between grouping and drafting.
  const candidates = (candSnap ?? CANDIDATES_51_75).map((c) => saneCandidate(c as CandidateProfile));
  const groups: CandidateProfile[][] = [];
  if (mode === "legion") {
    for (let i = 0; i < candidates.length; i += 5) groups.push(candidates.slice(i, i + 5));
  } else {
    groups.push(candidates);
  }

  // Native hooks (P4.8): ra.json hooks gate the pilot like any run.
  let pilotHooks: HookRuntime | undefined;
  try {
    pilotHooks = new HookRuntime(validateHooksConfig(loadRaConfig(ANUBIS_HOME).hooks).hooks, {
      sessionId: `legion-pilot-${mode}`,
      projectRoot: optCwd,
      emitTree: emitTree ? (e) => emitTree(e) : undefined,
    });
  } catch { /* no readable ra.json on this VM: pilot runs hookless */ }
  const lead = new LegionLead({
    project: `pilot-${mode}`,
    cwd: optCwd,
    config: pilotConfig(paths, mode),
    runLlm: recordedLlmLane({ handlers: { [`${mode}-draft-`]: draftHandler(paths, groups) } }),
    emitTree,
    reuseLadder: true,
    hooks: pilotHooks,
  });

  const scoutIds: LegionTask = {
    id: "scout-ids",
    title: "grep existing profile ids",
    role: "scout",
    tool: { name: "grep", args: { pattern: 'profile\\("', dir: "ra/src/harness" }, deps: [paths.matrixRel] },
  };
  const draftTasks: LegionTask[] = groups.map((g, i) => ({
    id: `draft-${i}`,
    title: `draft profile entries: ${g.map((c) => c.id).join(", ")}`,
    role: "builder",
    scopes: [`.ra-legion/pilot-drafts/group-${i}.ts`],
    packetFiles: mode === "baseline" ? [paths.matrixRel, paths.rankingRel] : [],
    prompt: `DRAFT_GROUP:${i}\nDraft harness profile entries for: ${g.map((c) => `${c.id} (${c.model}, ${c.family}/${c.tier}) — ${c.evidence}`).join("; ")}. Follow the matrix conventions: tier defaults carry the common fields; overrides only where evidence justifies them; every note states smoke-passed, not tuned.`,
    after: ["scout-ids"],
  }));
  const draftIds = draftTasks.map((t) => t.id);

  const tasks: LegionTask[] =
    mode === "legion"
      ? [
          scoutIds,
          {
            id: "scout-ids-verify",
            title: "re-check profile ids for ranking group (cache probe)",
            role: "scout",
            tool: { name: "grep", args: { pattern: 'profile\\("', dir: "ra/src/harness" }, deps: [paths.matrixRel] },
            after: ["scout-ids"],
          },
          {
            id: "scout-ranking",
            title: "read ranking evidence",
            role: "scout",
            tool: { name: "read", args: { file: paths.rankingRel, maxLines: 60 }, deps: [paths.rankingRel] },
          },
          ...draftTasks,
          {
            id: "apply",
            title: "insert drafted profiles into matrix.ts",
            role: "builder",
            tool: { name: "apply-profiles", args: {} },
            scopes: [paths.matrixRel, paths.testRel],
            after: draftIds,
          },
          {
            id: "smoke",
            title: "run harness smoke gate",
            role: "verify",
            tool: { name: "harness-smoke", args: {} },
            after: ["apply"],
          },
          {
            id: "tests",
            title: "run harness matrix tests",
            role: "verify",
            tool: { name: "harness-tests", args: {} },
            after: ["apply"],
          },
          {
            id: "verify-summary",
            title: "summarise slice-2 outcome",
            role: "verify",
            prompt: "Summarise the slice-2 expansion from the prior results: profiles inserted, smoke outcome, test outcome. Name what remains unproven (live evals).",
            after: ["smoke", "tests"],
          },
        ]
      : [
          scoutIds,
          ...draftTasks,
          {
            id: "apply",
            title: "insert drafted profiles into matrix.ts",
            role: "builder",
            tool: { name: "apply-profiles", args: {} },
            scopes: [paths.matrixRel, paths.testRel],
            after: draftIds,
          },
          {
            id: "smoke",
            title: "run harness smoke gate",
            role: "verify",
            tool: { name: "harness-smoke", args: {} },
            after: ["apply"],
          },
          {
            id: "tests",
            title: "run harness matrix tests",
            role: "verify",
            tool: { name: "harness-tests", args: {} },
            after: ["apply"],
          },
        ];

  // Namespace task ids per mode so baseline and Legion trees coexist
  // on the Board instead of overwriting each other's nodes.
  for (const t of tasks) {
    t.id = `${mode}-${t.id}`;
    t.after = (t.after ?? []).map((d) => `${mode}-${d}`);
  }
  const report = await lead.run(tasks);
  const apply = report.results.find((r) => r.taskId === `${mode}-apply`);
  const inserted = apply ? (apply.summary.match(/inserted:([^\n]*)/)?.[1]?.split(",").filter(Boolean) ?? []) : [];
  const smoke = report.results.find((r) => r.taskId === `${mode}-smoke`);
  return { mode, report, inserted, smokeLine: smoke?.summary.split("\n")[0] ?? "" };
}

/** Revert pilot-applied files so the other mode runs the same task. */
export async function revertPilotFiles(cwd: string): Promise<void> {
  if (typeof cwd !== "string" || !cwd || cwd.length > PILOT_PATH_CHARS_MAX) throw new Error("legion pilot: revert cwd must be a non-empty string (bounded) — refusing");
  const paths = pilotPaths(cwd);
  const proc = Bun.spawn(["git", "checkout", "--", paths.matrixRel, paths.testRel], { cwd, stdout: "pipe", stderr: "pipe" });
  // Drain capped + name failure: a silent failed revert would run the
  // second mode on the first mode's tree and fake the comparison.
  const kill = armProcKill(proc, 60_000);
  let err, code: number;
  try {
    [, err, code] = await Promise.all([readProcOutputCapped(proc.stdout), readProcOutputCapped(proc.stderr), proc.exited]);
  } finally { kill.clear(); }
  if (code !== 0 || kill.timedOut()) throw new Error(`pilot revert failed (git checkout ${kill.timedOut() ? "timed out after 60000ms" : `exit ${code}`}): ${err.text.trim().slice(-400) || "no stderr"} — comparison would be invalid, refusing to continue`);
}

export function pilotDraftsExist(cwd: string): boolean {
  if (typeof cwd !== "string" || !cwd || cwd.length > PILOT_PATH_CHARS_MAX) return false;
  return existsSync(pilotPaths(cwd).draftsDir);
}

/** W1-m residual (2026-12-20): own-source matrix read was whole-file
 * unbounded (fifo blocked, huge file OOM'd); cap PROVISIONAL (real
 * matrix ~100 KB), refuse BY NAME — callers rewrite from this text,
 * so a truncated read must never reach a write. */
export const MATRIX_SOURCE_MAX_BYTES = 4 * 1024 * 1024;
/** PROVISIONAL caps for apply-profiles draft/test reads (W1-m). */
export const DRAFT_MAX_BYTES = 1024 * 1024;
export const MATRIX_TEST_MAX_BYTES = 4 * 1024 * 1024;
/** PROVISIONAL scan cap (W1-m residual): drafts dirs hold a handful
 *  of group-*.ts files. A truncated subset would silently apply
 *  only some drafts and pin wrong counts — refuse by name instead. */
export const DRAFTS_DIR_SCAN_MAX = 4096;
export class DraftsDirTooLargeError extends Error {
  constructor(dir: string, cap: number) {
    super(`drafts directory ${dir} has more than ${cap} entries — too many to scan completely for profile drafts; trim it or raise the cap deliberately`);
    this.name = "DraftsDirTooLargeError";
  }
}

export function readMatrixSource(cwd: string): string {
  if (typeof cwd !== "string" || !cwd || cwd.length > PILOT_PATH_CHARS_MAX) throw new Error("legion pilot: matrix cwd must be a non-empty string (bounded) — refusing");
  const p = join(cwd, pilotPaths(cwd).matrixRel);
  const r = readTextFileBounded(p, MATRIX_SOURCE_MAX_BYTES);
  if (!r.ok) throw new Error(`legion pilot matrix ${p}: ${r.reason === "too_large" ? `too large (${r.size} bytes, cap ${MATRIX_SOURCE_MAX_BYTES})` : r.reason === "missing" ? "missing" : "not a readable file"} — refusing (fix: restore the matrix source, then re-run)`);
  return r.text;
}
