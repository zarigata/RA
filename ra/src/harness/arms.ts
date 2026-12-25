// Minimal + bare harness arms (P10.4, director order 2026-12-16;
// source: docs/muse/HARNESS-REGRESSION-P0.md item 4).
//
// P10.1–P10.3 made selection evidence-gated, promotion validity-gated,
// and configs diffable. What was missing is the floor those diffs are
// measured against: a MINIMAL arm (one system instruction, one model,
// read/search/edit/execute/test tools, bounded loop, deterministic
// verifier; no automatic MoA, critique, or multi-agent recursion) and
// a BARE scaffold arm beside the generic control with the SAME tools
// and budget, so generic overhead (the tool-hint block + profile
// machinery) can be isolated instead of assumed.
//
// Arms ride the existing bench machinery — they are synthetic
// HarnessProfiles like genericProfile(), forced by id through
// resolveForcedHarness, never registry profiles, never selected for a
// model by resolveRunHarness, and never able to earn `tuned`
// (bench/status.ts). Permissions, budget, checkpointing and cancel
// propagation stay the bench runner's seams (capabilities tool set,
// budgetUsd gate, per-cell fsync rows, AbortSignal); the arm only
// narrows what those seams enforce. Recorded/mocked lanes only until
// the director budgets a live run — nothing here calls a provider.

import { genericProfile, validateProfile, type HarnessProfile } from "./matrix.ts";

export type ArmId = "generic" | "bare" | "minimal";
// W1-m arms entry bounds (PROVISIONAL, 2026-12-25): registries
// frozen (pushed poison must never widen an arm), id echo 512 /
// tools scan 100 mirror prior W1-m slices. Junk id degrades to the
// generic control honestly labelled (selector generic-default law),
// junk opts/maxSteps degrade to the bounded default, validateArm
// returns named errors instead of throwing/echoing unbounded.
export const ARM_ID_MAX_CHARS = 512;
export const ARM_TOOLS_MAX = 100;
export const ARM_IDS: readonly ArmId[] = Object.freeze(["generic", "bare", "minimal"] as const);
function boundArmId(v: unknown): string {
  const t = typeof v === "string" ? v : String(v ?? "");
  return t.length <= ARM_ID_MAX_CHARS ? t
    : `${t.slice(0, ARM_ID_MAX_CHARS)}… [truncated: ${t.length} chars exceeds the ${ARM_ID_MAX_CHARS}-char cap]`;
}
function safeArmJson(v: unknown): string {
  const seen = new WeakSet<object>();
  return JSON.stringify(v, (_k, x) => {
    if (typeof x === "string" && x.length > 4096) return `${x.slice(0, 4096)}…[${x.length} chars]`;
    if (x && typeof x === "object") { if (seen.has(x)) return "[circular]"; seen.add(x); }
    return x;
  }) ?? "undefined";
}

export function isArmId(v: unknown): v is ArmId {
  return v === "generic" || v === "bare" || v === "minimal";
}

/** Bounded loop shared by every arm (bench scaffold limit). Arms pin
 * the same bound so step budget never confounds an arm comparison. */
export const ARM_MAX_STEPS = 24;

/**
 * The generic control's tool set (bench scaffold verbs): local
 * file/shell/test only — no network, no delegation. The bare arm uses
 * this exact set; bench/run.ts re-exports it as BENCH_TOOLS so there
 * is one source of truth.
 */
// W1-m: frozen — pushed poison must never widen an arm/preset.
export const GENERIC_ARM_TOOLS = Object.freeze([
  "write", "edit", "multiedit", "read", "outline", "diagnose",
  "glob", "grep", "bash", "test", "done",
] as const);

/**
 * The minimal arm's tool allowlist: exactly read / search / edit /
 * execute / test (RA verbs read/grep/edit/bash/test) plus `done`, the
 * completion verb every RA run ends with. No write/multiedit (edit
 * covers mutation), no outline/diagnose/glob (read+grep cover
 * discovery), no task/mcp/web verbs (no delegation, no network).
 */
export const MINIMAL_ARM_TOOLS = Object.freeze(["read", "grep", "edit", "bash", "test", "done"] as const);

/**
 * Bash-only tool-set preset (P11.3 Lens delta: mini-swe-agent's
 * single bash tool vs RA generic's 11 typed verbs). Ablation
 * preset only — not an arm: `done` rides along as the completion
 * verb every RA run ends with (same convention as the minimal
 * arm), so the one WORK tool is bash. Enforced live via the
 * runTaskAgent toolSet opt-in (ra/src/tool-set.ts); the bench
 * scaffold field is not wired yet (no live ablation runner).
 */
export const BASH_ONLY_ARM_TOOLS = Object.freeze(["bash", "done"] as const);

/** Doc category per minimal verb (HARNESS-REGRESSION-P0 item 4). */
export const MINIMAL_TOOL_CATEGORIES: Readonly<Record<string, string>> = Object.freeze({
  read: "read",
  grep: "search",
  edit: "edit",
  bash: "execute",
  test: "test",
  done: "completion",
});

/** Verbs that would break an arm's no-recursion contract. */
export const DELEGATION_VERBS = Object.freeze(["task", "mcp"] as const);

/**
 * The one system instruction for the bare and minimal arms. A single
 * paragraph, no role sections, no tool grammar (native tool calls
 * carry the grammar; the text-dialect hint block is exactly the
 * generic overhead the bare arm isolates). Same text for both arms so
 * bare-vs-minimal isolates tools/profile, not wording.
 */
export const ARM_INSTRUCTION =
  "Solve the task in the working directory using only the provided tools. " +
  "Work only inside the working directory and do not use the network. " +
  "When the task is complete, reply DONE with a one-line summary.";

/** Generic control scaffold head (bench adds the profile tool-hint
 * block after it). Single source: bench/run.ts imports this. */
export const GENERIC_SCAFFOLD_HEAD = [
  "You are RA's bench agent. Solve the task in the working directory.",
  "Work only inside the working directory. Do not use the network.",
  "When the task is complete, reply DONE with a one-line summary.",
].join("\n");

/**
 * Bare arm profile: the generic control's numbers EXACTLY (same
 * context budget, retry, reasoning, sampling — same budget), only the
 * identity differs. The arm difference lives in the scaffold (one
 * instruction, no tool-hint block), so a generic-vs-bare resolved
 * diff shows identity + system-prompt fields and nothing else: that
 * diff IS the generic overhead, measured.
 */
export function bareProfile(): HarnessProfile {
  const g = genericProfile();
  return {
    ...g,
    id: "bare",
    model: "Bare scaffold (generic budget, no tool hint)",
    aliases: [],
    evalStatus: "provisional",
    notes: "P10.4 bare scaffold arm: generic tools+budget, one instruction, no tool-hint block. Not a tuned profile.",
  };
}

/**
 * Minimal arm profile: generic budget class (same context window/
 * budget, temperature, reasoning level — the arm isolates scaffold,
 * not model settings) with the machinery stripped: minimal prompt
 * style, strict tool-call repair with zero repair attempts, one
 * attempt, no self-review. No MoA/critique/delegation is structural:
 * the tool allowlist has no task/mcp verb and selfReview is none.
 */
export function minimalProfile(): HarnessProfile {
  const g = genericProfile();
  return {
    ...g,
    id: "minimal",
    model: "Minimal harness (one instruction, five tools)",
    aliases: [],
    promptStyle: "minimal",
    toolCall: { format: "native", repair: "strict", maxRepairAttempts: 0 },
    retry: { maxAttempts: 1, selfReview: "none" },
    roles: { planner: 0, builder: 5, critic: 0, scout: 0 },
    evalStatus: "provisional",
    notes: "P10.4 minimal arm: one instruction, read/search/edit/execute/test, bounded loop, deterministic verifier, no MoA/critique/delegation. Not a tuned profile.",
  };
}

/** Synthetic profile for an arm id (generic = the P4.10 control). */
export function armProfile(id: ArmId): HarnessProfile {
  switch (id) {
    case "bare": return bareProfile();
    case "minimal": return minimalProfile();
    // Generic control + any junk id (never undefined, never a
    // mislabelled bare/minimal): generic-default law.
    default: return genericProfile();
  }
}

export interface HarnessArm {
  id: ArmId;
  profile: HarnessProfile;
  /** Tool verbs the arm may use (capabilities allowlist). */
  tools: readonly string[];
  /**
   * The arm's system instruction. Bare/minimal: the single
   * ARM_INSTRUCTION, nothing else. Generic: the scaffold head; the
   * bench appends the profile tool-hint block (the overhead under
   * measurement), so generic's full system text is head + hint.
   */
  systemInstruction: string;
  /** True when systemInstruction is the WHOLE system text. */
  singleInstruction: boolean;
  /** Bounded loop limit (same for every arm). */
  maxSteps: number;
  /** One served model, pinned; no routing/fallback inside the arm. */
  singleModel: true;
  /** Structural, not a prompt promise: no task/mcp verb, no review. */
  delegation: false;
  moa: false;
  critique: false;
  /** The bench's independent deterministic verifier judges the cell. */
  verifier: "deterministic-independent";
}

export function harnessArm(id: ArmId, opts: { maxSteps?: number } = {}): HarnessArm {
  const safeId: ArmId = isArmId(id) ? id : "generic";
  const o = opts && typeof opts === "object" && !Array.isArray(opts) ? opts : {};
  const maxSteps = typeof o.maxSteps === "number" && Number.isInteger(o.maxSteps)
    && o.maxSteps >= 1 && o.maxSteps <= 256 ? o.maxSteps : ARM_MAX_STEPS;
  return {
    id: safeId,
    profile: armProfile(safeId),
    tools: safeId === "minimal" ? MINIMAL_ARM_TOOLS : GENERIC_ARM_TOOLS,
    systemInstruction: safeId === "generic" ? GENERIC_SCAFFOLD_HEAD : ARM_INSTRUCTION,
    singleInstruction: safeId !== "generic",
    maxSteps,
    singleModel: true,
    delegation: false,
    moa: false,
    critique: false,
    verifier: "deterministic-independent",
  };
}

/**
 * Arm invariants, checked mechanically (empty = valid). This is the
 * contract ablation variants and scaffold builders are judged
 * against: a variant that breaks it is not the arm it claims to be.
 */
export function validateArm(arm: HarnessArm): string[] {
  const errors: string[] = [];
  if (!arm || typeof arm !== "object" || Array.isArray(arm)) {
    return ["arm is not an object — refused, never coerced"];
  }
  const a: any = arm;
  if (!isArmId(a.id)) errors.push(`unknown arm id '${boundArmId(a.id)}' (expected generic, bare or minimal)`);
  const profileOk = a.profile && typeof a.profile === "object" && !Array.isArray(a.profile);
  if (!profileOk) {
    errors.push("profile is not an object — refused, never coerced");
  } else {
    try {
      errors.push(...validateProfile(a.profile).map((e) => `profile: ${boundArmId(e)}`));
    } catch {
      errors.push("profile: invalid shape (nested profile fields refused, never coerced)");
    }
    if (a.profile.id !== a.id) {
      errors.push(`profile id '${boundArmId(a.profile.id)}' does not match arm '${boundArmId(a.id)}'`);
    }
  }
  if (!Number.isInteger(a.maxSteps) || a.maxSteps < 1 || a.maxSteps > 256) {
    errors.push("maxSteps must be an integer in 1..256 (bounded loop)");
  }
  if (a.singleModel !== true) errors.push("arm must pin a single model");
  if (a.delegation !== false) errors.push("arm must not delegate");
  if (a.moa !== false) errors.push("arm must not run MoA");
  if (a.critique !== false) errors.push("arm must not critique");
  if (a.verifier !== "deterministic-independent") errors.push("arm verifier must be deterministic-independent");
  const tools: unknown[] = Array.isArray(a.tools) ? a.tools : [];
  if (!Array.isArray(a.tools)) errors.push("tools must be an array of tool verbs");
  if (tools.length > ARM_TOOLS_MAX) {
    errors.push(`tools list has ${tools.length} entries, exceeds the ${ARM_TOOLS_MAX}-item cap`);
  }
  const scanned = tools.slice(0, ARM_TOOLS_MAX);
  for (const verb of DELEGATION_VERBS) {
    if (scanned.includes(verb)) errors.push(`delegation verb '${verb}' is not allowed in any arm`);
  }
  const gotTools = scanned.map((t) => boundArmId(t)).sort().join(",");
  if (a.id === "minimal") {
    const want = [...MINIMAL_ARM_TOOLS].sort().join(",");
    if (gotTools !== want) errors.push(`minimal tools must be exactly ${want} (got ${boundArmId(gotTools)})`);
    if (!a.singleInstruction) errors.push("minimal arm must be a single system instruction");
    if (a.systemInstruction !== ARM_INSTRUCTION) errors.push("minimal instruction drifted from ARM_INSTRUCTION");
    if (profileOk && a.profile.retry?.selfReview !== "none") errors.push("minimal arm must not self-review (critique)");
    if (profileOk && a.profile.retry?.maxAttempts !== 1) errors.push("minimal arm must be single-attempt");
  }
  if (a.id === "bare") {
    const g = genericProfile();
    if (scanned.join(",") !== [...GENERIC_ARM_TOOLS].join(",")) {
      errors.push("bare tools must equal the generic control's tools");
    }
    if (profileOk) {
      // Same budget as generic: every behaviour number identical.
      const budgetFields: Array<keyof HarnessProfile> = [
        "contextWindow", "contextBudget", "temperature", "reasoning", "editFormat", "promptStyle",
      ];
      for (const f of budgetFields) {
        if (safeArmJson(a.profile[f]) !== safeArmJson(g[f])) {
          errors.push(`bare ${f} must equal generic (same budget)`);
        }
      }
      for (const f of ["pressure", "toolCall", "retry", "compaction", "toolOutput"] as const) {
        if (safeArmJson(a.profile[f]) !== safeArmJson(g[f])) {
          errors.push(`bare ${f} must equal generic (same budget)`);
        }
      }
    }
    if (!a.singleInstruction) errors.push("bare arm must be a single system instruction (no tool hint)");
    if (a.systemInstruction !== ARM_INSTRUCTION) errors.push("bare instruction drifted from ARM_INSTRUCTION");
  }
  if (a.id === "generic") {
    if (a.singleInstruction) {
      errors.push("generic control carries head + tool hint, not a single instruction");
    }
    if (scanned.join(",") !== [...GENERIC_ARM_TOOLS].join(",")) {
      errors.push("generic tools must equal the generic control's tools");
    }
    if (a.systemInstruction !== GENERIC_SCAFFOLD_HEAD) errors.push("generic instruction drifted from GENERIC_SCAFFOLD_HEAD");
  }
  return errors;
}


/** W1-m harness render bounds (PROVISIONAL, 2026-12-22): formatArm
 * echoed ids/prose/lists whole, rows uncapped — hostile inputs
 * rendered multi-MB (see docs/assets/w1m-harness-render-bounds.txt).
 * Identifier 512 / prose 2,048 / rows 1,000 / list 100 mirror prior
 * W1-m render slices; truncation/omission named, normal output
 * byte-identical, already-marked text un-re-truncated, hostile
 * shapes render instead of throwing. */
export const ARM_RENDER_ID_MAX_CHARS = 512;
export const ARM_RENDER_PROSE_MAX_CHARS = 2_048;
export const ARM_RENDER_ROWS_MAX = 1_000;
export const ARM_RENDER_LIST_MAX = 100;
const ARM_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundArmRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : text == null ? "" : String(text);
  if (s.length <= cap || ARM_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function armRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }

/** One-line arm summary (CLI). */
export function formatArm(arm: HarnessArm): string {
  const a: any = arm ?? {};
  const p: any = a.profile ?? {};
  const id = (t: unknown, l: string) => boundArmRender(t, l, ARM_RENDER_ID_MAX_CHARS);
  const tools = armRenderArr(a.tools);
  const shownTools = tools.slice(0, ARM_RENDER_LIST_MAX).map((t) => id(t, "tool")).join(", ");
  return [
    `${id(a.id, "arm id")}: ${id(p.model, "model")}`,
    `  tools: ${shownTools}${tools.length > ARM_RENDER_LIST_MAX ? `, ${tools.length - ARM_RENDER_LIST_MAX} more tool(s) omitted in render (${ARM_RENDER_LIST_MAX}-item cap)` : ""} · max steps ${id(a.maxSteps, "max steps")} · single model, pinned`,
    `  instruction: ${a.singleInstruction ? "single" : "head + profile tool hint"} (${typeof a.systemInstruction === "string" ? a.systemInstruction.length : 0} chars)`,
    `  profile: prompt ${id(p.promptStyle, "prompt style")} · tool calls ${id(p.toolCall?.format, "tool call format")}/${id(p.toolCall?.repair, "repair")} (repair ≤${id(p.toolCall?.maxRepairAttempts, "max repair attempts")}) · edit ${id(p.editFormat, "edit format")} · reasoning ${id(p.reasoning, "reasoning")} · temperature ${id(p.temperature, "temperature")}`,
    `  review/retry: self-review ${id(p.retry?.selfReview, "self-review")} · max attempts ${id(p.retry?.maxAttempts, "max attempts")} · no MoA/critique/delegation · verifier deterministic-independent`,
    `  budget: context ${id(p.contextBudget, "context budget")}/${id(p.contextWindow, "context window")} tokens (same class as generic control)`,
  ].join("\n");
}
