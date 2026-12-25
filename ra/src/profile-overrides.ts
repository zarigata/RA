// Profile-field overrides (P11.3 residual): the seven ablation
// variables that mutate a HarnessProfile field — tool-dialect
// (toolCall.format), edit-protocol (editFormat), reasoning-effort
// (reasoning), truncation (toolOutput.headTailChars), review-loop
// (retry.selfReview), retry-backoff (retry.maxAttempts), and
// compaction threshold (compaction.thresholdFrac). The planner
// (harness/ablation.ts) clones the base profile and moves exactly
// one of these; before this seam the bench dropped the clone and
// the live lane forced the registry profile by id, so a variant
// would silently run the registry profile under its variant label.
//
// Enforcement is one seam: runTaskAgent's opt-in profileOverrides
// applied to the resolved harness profile (forced bench profile or
// per-model resolution, re-applied on provider fallback), so every
// consumer — tool hint dialect/edit sections, edit-format refusal,
// effort decision, tool-output shaping, self-review gate,
// transient/completion retry bounds, compaction threshold — reads
// the overridden profile, exactly as it reads a registry profile.
// The bench Scaffold carries the same overrides as a policy
// (scaffoldPoliciesFromArmRunConfig diffs the variant profile
// against its registry/arm base; buildScaffold builds the hint
// from the effective profile; the live lane spreads them into run
// options). Unset = current behaviour, records byte-identical.
//
// Bounds are the planner's bounds, single-sourced here so planner
// and live resolver can never drift: a value the planner accepts
// is a value the lane honours, and vice versa.

import type {
  EditFormat,
  HarnessProfile,
  ReasoningLevel,
  SelfReview,
  ToolCallFormat,
} from "./harness/matrix.ts";

export const TOOL_CALL_FORMATS: readonly ToolCallFormat[] = ["native", "xml-invoke", "json-fence", "ra-text"];
export const EDIT_FORMATS: readonly EditFormat[] = ["search-replace", "diff", "whole-file"];
export const REASONING_LEVELS: readonly ReasoningLevel[] = ["none", "low", "medium", "high", "max"];
export const SELF_REVIEWS: readonly SelfReview[] = ["none", "on-failure", "always"];
/** Truncation variable bound: tool-output head/tail char budget. */
export const HEAD_TAIL_CHARS_MIN = 1_000;
export const HEAD_TAIL_CHARS_MAX = 100_000;
/** Retry-backoff variable bound: max attempts. */
export const RETRY_MAX_ATTEMPTS_MIN = 1;
export const RETRY_MAX_ATTEMPTS_MAX = 10;

/** Opt-in profile-field overrides; absent field = registry value. */
export interface ProfileOverrides {
  /** tool-dialect variable → profile.toolCall.format */
  toolCallFormat?: ToolCallFormat;
  /** edit-protocol variable → profile.editFormat */
  editFormat?: EditFormat;
  /** reasoning-effort variable → profile.reasoning */
  reasoning?: ReasoningLevel;
  /** truncation variable → profile.toolOutput.headTailChars */
  toolOutputHeadTailChars?: number;
  /** review-loop variable → profile.retry.selfReview */
  selfReview?: SelfReview;
  /** retry-backoff variable → profile.retry.maxAttempts */
  retryMaxAttempts?: number;
  /** compaction variable → profile.compaction.thresholdFrac */
  compactionThresholdFrac?: number;
}

export const PROFILE_OVERRIDE_KEYS = [
  "toolCallFormat",
  "editFormat",
  "reasoning",
  "toolOutputHeadTailChars",
  "selfReview",
  "retryMaxAttempts",
  "compactionThresholdFrac",
] as const;

const KEYS_TEXT = PROFILE_OVERRIDE_KEYS.join(" | ");

// W1-m entry bounds (PROVISIONAL): hostile shapes at this seam —
// throwing getters/proxies, junk override values reaching apply/
// label un-resolved, cyclic variant profiles, unbounded differing-
// key echoes — refuse by name, never raw-throw, never inject
// unbounded/newline text into labels or run records. Normal
// (planner/registry-produced) values are byte-identical.
function readField(raw: Record<string, unknown>, key: string): unknown {
  try { return raw[key]; } catch {
    throw new Error(`Invalid profileOverrides.${key}: unreadable (throwing getter/proxy refused by name)`);
  }
}

function refuse(field: string, value: unknown, expected: string): never {
  throw new Error(
    `Invalid profileOverrides.${field}: ${JSON.stringify(String(value)).slice(0, 80)} (expected ${expected})`,
  );
}

/**
 * Validate opt-in profile overrides by name. Unset stays unset
 * (undefined = not opted in, current behaviour, run record
 * unchanged); a present-but-unknown value, a non-object, an
 * unknown key, or an empty object (a no-op opt-in marker) is
 * REFUSED — never coerced, which would mislabel the run record.
 */
export function resolveProfileOverrides(input: unknown): ProfileOverrides | undefined {
  if (input === undefined) return undefined;
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error(
      `Invalid profileOverrides: ${JSON.stringify(String(input)).slice(0, 80)} (expected an object with ${KEYS_TEXT})`,
    );
  }
  const raw = input as Record<string, unknown>;
  let keys: string[];
  try { keys = Object.keys(raw); } catch {
    throw new Error("Invalid profileOverrides: unreadable (throwing proxy refused by name)");
  }
  for (const key of keys) {
    if (!(PROFILE_OVERRIDE_KEYS as readonly string[]).includes(key)) {
      throw new Error(
        `Invalid profileOverrides key: ${JSON.stringify(key).slice(0, 80)} (expected ${KEYS_TEXT})`,
      );
    }
  }
  const out: ProfileOverrides = {};
  if (readField(raw, "toolCallFormat") !== undefined) {
    if (!TOOL_CALL_FORMATS.includes(readField(raw, "toolCallFormat") as ToolCallFormat)) {
      refuse("toolCallFormat", readField(raw, "toolCallFormat"), TOOL_CALL_FORMATS.join(" | "));
    }
    out.toolCallFormat = readField(raw, "toolCallFormat") as ToolCallFormat;
  }
  if (readField(raw, "editFormat") !== undefined) {
    if (!EDIT_FORMATS.includes(readField(raw, "editFormat") as EditFormat)) {
      refuse("editFormat", readField(raw, "editFormat"), EDIT_FORMATS.join(" | "));
    }
    out.editFormat = readField(raw, "editFormat") as EditFormat;
  }
  if (readField(raw, "reasoning") !== undefined) {
    if (!REASONING_LEVELS.includes(readField(raw, "reasoning") as ReasoningLevel)) {
      refuse("reasoning", readField(raw, "reasoning"), REASONING_LEVELS.join(" | "));
    }
    out.reasoning = readField(raw, "reasoning") as ReasoningLevel;
  }
  if (readField(raw, "toolOutputHeadTailChars") !== undefined) {
    const v = readField(raw, "toolOutputHeadTailChars");
    if (typeof v !== "number" || !Number.isInteger(v) || v < HEAD_TAIL_CHARS_MIN || v > HEAD_TAIL_CHARS_MAX) {
      refuse("toolOutputHeadTailChars", v, `an integer head/tail char budget in ${HEAD_TAIL_CHARS_MIN}..${HEAD_TAIL_CHARS_MAX}`);
    }
    out.toolOutputHeadTailChars = v;
  }
  if (readField(raw, "selfReview") !== undefined) {
    if (!SELF_REVIEWS.includes(readField(raw, "selfReview") as SelfReview)) {
      refuse("selfReview", readField(raw, "selfReview"), SELF_REVIEWS.join(" | "));
    }
    out.selfReview = readField(raw, "selfReview") as SelfReview;
  }
  if (readField(raw, "retryMaxAttempts") !== undefined) {
    const v = readField(raw, "retryMaxAttempts");
    if (typeof v !== "number" || !Number.isInteger(v) || v < RETRY_MAX_ATTEMPTS_MIN || v > RETRY_MAX_ATTEMPTS_MAX) {
      refuse("retryMaxAttempts", v, `an integer max-attempts in ${RETRY_MAX_ATTEMPTS_MIN}..${RETRY_MAX_ATTEMPTS_MAX}`);
    }
    out.retryMaxAttempts = v;
  }
  if (readField(raw, "compactionThresholdFrac") !== undefined) {
    const v = readField(raw, "compactionThresholdFrac");
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0.05 || v > 1) {
      refuse("compactionThresholdFrac", v, "a threshold fraction in (0.05, 1]");
    }
    out.compactionThresholdFrac = v;
  }
  if (Object.keys(out).length === 0) {
    throw new Error(`Invalid profileOverrides: empty object (expected at least one of ${KEYS_TEXT}; omit the opt-in instead)`);
  }
  return out;
}

/**
 * Pure: the effective profile under overrides. The base profile is
 * never mutated (nested containers are copied), so registry/arm
 * profiles stay pristine for the next cell. No overrides = the
 * base profile itself (identity).
 */
export function applyProfileOverrides(
  profile: HarnessProfile,
  overrides: ProfileOverrides | undefined,
): HarnessProfile {
  if (!overrides) return profile;
  if (!profile || typeof profile !== "object" || Array.isArray(profile)) {
    throw new Error("Invalid profile: unreadable base profile (expected a harness profile object)");
  }
  // Re-resolve: junk values must refuse by name here too, never
  // pass through into the effective profile / run record. An
  // empty object keeps its historical copy behaviour.
  let keys: string[];
  try { keys = Object.keys(overrides); } catch {
    throw new Error("Invalid profileOverrides: unreadable (throwing proxy refused by name)");
  }
  if (keys.length) overrides = resolveProfileOverrides(overrides)!;
  return {
    ...profile,
    toolCall: overrides.toolCallFormat !== undefined
      ? { ...profile.toolCall, format: overrides.toolCallFormat }
      : profile.toolCall,
    editFormat: overrides.editFormat ?? profile.editFormat,
    reasoning: overrides.reasoning ?? profile.reasoning,
    toolOutput: overrides.toolOutputHeadTailChars !== undefined
      ? { ...profile.toolOutput, headTailChars: overrides.toolOutputHeadTailChars }
      : profile.toolOutput,
    retry: {
      maxAttempts: overrides.retryMaxAttempts ?? profile.retry.maxAttempts,
      selfReview: overrides.selfReview ?? profile.retry.selfReview,
    },
    compaction: overrides.compactionThresholdFrac !== undefined
      ? { ...profile.compaction, thresholdFrac: overrides.compactionThresholdFrac }
      : profile.compaction,
  };
}

function canonical(value: unknown, seen = new Set<object>(), depth = 0): string {
  // Cycle/depth-safe (W1-m): a cyclic or absurdly deep variant
  // must refuse by name downstream, never RangeError here.
  if (value && typeof value === "object") {
    if (seen.has(value) || depth > 32) return '"<cyclic-or-deep>"';
    seen.add(value);
    try {
      if (Array.isArray(value)) return `[${value.map((v) => canonical(v, seen, depth + 1)).join(",")}]`;
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v, seen, depth + 1)}`).join(",")}}`;
    } catch {
      return '"<unreadable>"';
    } finally {
      seen.delete(value);
    }
  }
  return JSON.stringify(value) ?? "undefined";
}

/**
 * The overrides that turn `base` into `variant`, or undefined when
 * the seven ablatable fields match. Any OTHER profile difference
 * refuses by name: the bridge can only carry these seven fields
 * into the live lane, so silently dropping a temperature/context/
 * repair difference would run a different profile than the variant
 * label claims. Raw values are never echoed (field names only).
 */
export function profileOverridesBetween(
  base: HarnessProfile,
  variant: HarnessProfile,
): ProfileOverrides | undefined {
  if (!base || typeof base !== "object" || Array.isArray(base) ||
      !variant || typeof variant !== "object" || Array.isArray(variant)) {
    throw new Error("Invalid profile: unreadable base/variant profile (expected harness profile objects)");
  }
  const out: ProfileOverrides = {};
  if (variant.toolCall?.format !== base.toolCall.format) out.toolCallFormat = variant.toolCall?.format;
  if (variant.editFormat !== base.editFormat) out.editFormat = variant.editFormat;
  if (variant.reasoning !== base.reasoning) out.reasoning = variant.reasoning;
  if (variant.toolOutput?.headTailChars !== base.toolOutput.headTailChars) {
    out.toolOutputHeadTailChars = variant.toolOutput?.headTailChars;
  }
  if (variant.retry?.selfReview !== base.retry.selfReview) out.selfReview = variant.retry?.selfReview;
  if (variant.retry?.maxAttempts !== base.retry.maxAttempts) out.retryMaxAttempts = variant.retry?.maxAttempts;
  if (variant.compaction?.thresholdFrac !== base.compaction.thresholdFrac) {
    out.compactionThresholdFrac = variant.compaction?.thresholdFrac;
  }
  const resolved = Object.keys(out).length ? resolveProfileOverrides(out) : undefined;
  const expected = applyProfileOverrides(base, resolved);
  if (canonical(expected) !== canonical(variant)) {
    const differing = [...new Set([...Object.keys(base), ...Object.keys(variant)])]
      .filter((k) => canonical((expected as unknown as Record<string, unknown>)[k])
        !== canonical((variant as unknown as Record<string, unknown>)[k]));
    const shown = differing.slice(0, 12).map((k) => k.slice(0, 64)).join(", ");
    const more = differing.length > 12 ? `, +${differing.length - 12} more` : "";
    throw new Error(
      `Invalid profile: variant differs from base '${String(base.id).slice(0, 64)}' outside the seven ablatable profile fields (${shown}${more}); the bench seam cannot carry that difference, so the variant would run a different profile than its label claims`,
    );
  }
  return resolved;
}

/** Deterministic one-line label for version suffixes/stamps, in
 * ablation-variable order. Values are enums/bounded numbers only. */
export function profileOverridesLabel(overrides: ProfileOverrides): string {
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
    throw new Error("Invalid profileOverrides: unreadable (expected an overrides object)");
  }
  // Re-resolve so the label only ever carries enum/bounded-number
  // values — never unbounded or newline-bearing junk text. An
  // empty object keeps its historical empty label.
  let keys: string[];
  try { keys = Object.keys(overrides); } catch {
    throw new Error("Invalid profileOverrides: unreadable (throwing proxy refused by name)");
  }
  if (keys.length) overrides = resolveProfileOverrides(overrides)!;
  const parts: string[] = [];
  if (overrides.toolCallFormat !== undefined) parts.push(`tool-dialect:${overrides.toolCallFormat}`);
  if (overrides.editFormat !== undefined) parts.push(`edit-protocol:${overrides.editFormat}`);
  if (overrides.reasoning !== undefined) parts.push(`reasoning-effort:${overrides.reasoning}`);
  if (overrides.toolOutputHeadTailChars !== undefined) parts.push(`truncation:${overrides.toolOutputHeadTailChars}`);
  if (overrides.selfReview !== undefined) parts.push(`review-loop:${overrides.selfReview}`);
  if (overrides.retryMaxAttempts !== undefined) parts.push(`retry-backoff:${overrides.retryMaxAttempts}`);
  if (overrides.compactionThresholdFrac !== undefined) parts.push(`compaction-threshold:${overrides.compactionThresholdFrac}`);
  return parts.join(",");
}
