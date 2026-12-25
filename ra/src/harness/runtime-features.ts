// Local degraded-load warning (ROADMAP 796, meta-watch 2026-12-18).
//
// Some open weights only run at full strength on a patched runtime;
// stock llama.cpp/vLLM/SGLang/Ollama load them silently degraded
// (Sabi Noema-1.5 LoopRes class — a third shallower, answers still
// plausible), so local bench numbers under-rate the model and
// nothing names why. Profiles declare `requiredRuntimeFeatures`
// (matrix.ts); this assessor judges a served local model against
// them at discovery (doctor) and bind (agent) time.
//
// Law: warn BY NAME, never refuse — a degraded model still answers,
// and refusing would punish the operator for a runtime RA cannot
// inspect. RA cannot verify a runtime feature from the wire (no
// stock server reports it), so verification is the operator's act:
// after confirming the patched runtime is in force (e.g. startup
// log), they record it in RA_VERIFIED_RUNTIME_FEATURES and the
// warning for that feature stops. Cloud lanes are out of scope
// (PROVISIONAL): the hazard is a stock local runtime silently
// dropping compute; a hosted endpoint is the vendor's runtime.
// No-feature profiles are byte-unchanged (empty warnings).

import type { HarnessProfile, RuntimeFeatureRequirement } from "./matrix.ts";

export interface RuntimeFeatureWarning {
  feature: string;
  /** Named, operator-facing reason (model, feature, degradation, verify step). */
  reason: string;
}

export interface RuntimeFeatureAssessment {
  verdict: "ok" | "warn-unverified";
  warnings: RuntimeFeatureWarning[];
  /** Declared features the operator has recorded as verified. */
  verified: string[];
}

const MAX_ROWS = 4;
/** Rows scanned for the MAX_ROWS valid ones (W1-m entry bounds,
 * loop 1616Z): junk rows must never mask a valid requirement
 * behind them (that suppresses the warning — fail-open), but the
 * scan itself stays bounded. */
const MAX_ROW_SCAN = 64;
/** Env value scanned for verified slugs: 32 slugs of ≤64 chars plus
 * separators fit well inside; junk past the cap is never tokenised
 * and never verifies. */
const MAX_ENV_SCAN = 4096;
/** Verified-slug list scanned at assess time (≤ MAX_ROWS can match). */
const MAX_VERIFIED_SCAN = 64;
/** Stamped warning reason cap: a legitimate reason (model/profile
 * 128 + feature 64 + degraded/verify 500 each + fixed text) fits
 * well inside; anything longer is hostile or pathological. */
const MAX_REASON_CHARS = 2048;
const FEATURE_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Strip control chars / collapse whitespace / cap — profile text is
 * repo-trusted, but a hostile cast must never smuggle terminal
 * escapes or unbounded text into a warning surface. */
function clean(value: unknown, cap: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, cap);
}

/** Sanitised requirement rows from a profile (hostile shapes drop). */
export function runtimeFeatureRequirements(
  profile: Pick<HarnessProfile, "requiredRuntimeFeatures"> | null | undefined,
): RuntimeFeatureRequirement[] {
  let rows: unknown;
  try {
    rows = profile?.requiredRuntimeFeatures;
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out: RuntimeFeatureRequirement[] = [];
  const seen = new Set<string>();
  for (const row of rows.slice(0, MAX_ROW_SCAN)) {
    if (out.length >= MAX_ROWS) break;
    if (!row || typeof row !== "object") continue;
    let feature: string, degraded: string, verify: string;
    try {
      feature = clean((row as RuntimeFeatureRequirement).feature, 64);
      degraded = clean((row as RuntimeFeatureRequirement).degraded, 500);
      verify = clean((row as RuntimeFeatureRequirement).verify, 500);
    } catch {
      continue;
    }
    if (!FEATURE_SLUG.test(feature) || seen.has(feature)) continue;
    seen.add(feature);
    out.push({ feature, degraded, verify });
  }
  return out;
}

/**
 * Operator-verified features from RA_VERIFIED_RUNTIME_FEATURES
 * (comma/space separated slugs). Unknown/hostile tokens drop by
 * shape; an empty/absent value verifies nothing — silence is never
 * treated as verification.
 */
export function verifiedRuntimeFeatures(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): string[] {
  let raw: unknown;
  try {
    raw = env?.RA_VERIFIED_RUNTIME_FEATURES;
  } catch {
    return [];
  }
  if (typeof raw !== "string" || !raw.trim()) return [];
  const out: string[] = [];
  for (const token of raw.slice(0, MAX_ENV_SCAN).split(/[\s,]+/).slice(0, 32)) {
    const slug = token.trim().toLowerCase();
    if (FEATURE_SLUG.test(slug) && !out.includes(slug)) out.push(slug);
  }
  return out;
}

/**
 * Judge a served model against its profile's required runtime
 * features. Pure. `lane` is the serving lane ("local" warns;
 * anything else is out of scope and returns ok with no warnings).
 */
export function assessRuntimeFeatures(input: {
  profile: Pick<HarnessProfile, "id" | "requiredRuntimeFeatures"> | null | undefined;
  /** Served model id as discovered/bound (named in the warning). */
  model: string;
  lane: string;
  /** Operator-verified feature slugs (see verifiedRuntimeFeatures). */
  verifiedFeatures?: readonly string[];
}): RuntimeFeatureAssessment {
  if (!input || typeof input !== "object") {
    return { verdict: "ok", warnings: [], verified: [] };
  }
  const requirements = runtimeFeatureRequirements(input.profile);
  if (!requirements.length || input.lane !== "local") {
    return { verdict: "ok", warnings: [], verified: [] };
  }
  const verifiedSet = new Set(
    (Array.isArray(input.verifiedFeatures) ? input.verifiedFeatures.slice(0, MAX_VERIFIED_SCAN) : [])
      .filter((f) => typeof f === "string" && FEATURE_SLUG.test(f)),
  );
  const model = clean(input.model, 128) || "local model";
  const profileId = clean(input.profile?.id, 128);
  const warnings: RuntimeFeatureWarning[] = [];
  const verified: string[] = [];
  for (const row of requirements) {
    if (verifiedSet.has(row.feature)) {
      verified.push(row.feature);
      continue;
    }
    warnings.push({
      feature: row.feature,
      reason:
        `local degraded-load warning: ${model}${profileId ? ` (profile ${profileId})` : ""} ` +
        `requires runtime feature "${row.feature}" that RA cannot verify on this local runtime` +
        `${row.degraded ? ` — ${row.degraded}` : ""}` +
        `${row.verify ? `. Verify: ${row.verify}` : ""}` +
        ` Bench numbers from this serve may under-rate the model until verified.`,
    });
  }
  return { verdict: warnings.length ? "warn-unverified" : "ok", warnings, verified };
}

/** Cap on stamped warnings per run record (PROVISIONAL): distinct
 * (model, feature) pairs are few; the cap only bounds a hostile or
 * pathological rebind loop. */
export const MAX_RUNTIME_FEATURE_WARNINGS = 16;

/**
 * Append one warning reason to a run record's stamped list, deduped
 * by exact reason. Continuation/escalation segments re-enter the
 * agent bind with a fresh per-segment dedupe set but SHARED run
 * stats, so without this the same (model, feature) warning stamps
 * (and renders) once per segment. Returns the new list, or null
 * when the reason is already stamped, empty/hostile, or the cap is
 * reached — the caller renders only on a non-null return, so the
 * operator sees each distinct warning exactly once per run while a
 * genuinely new rebind (escalation/downshift onto another degraded
 * model) still warns by name.
 */
export function appendRuntimeFeatureWarning(
  existing: readonly string[] | undefined,
  reason: string,
): string[] | null {
  const cleaned = clean(reason, MAX_REASON_CHARS);
  if (!cleaned) return null;
  const list: string[] = [];
  if (Array.isArray(existing)) {
    for (const entry of existing.slice(0, MAX_ROW_SCAN)) {
      const value = clean(entry, MAX_REASON_CHARS);
      if (value && !list.includes(value)) list.push(value);
      if (list.length >= MAX_RUNTIME_FEATURE_WARNINGS) break;
    }
  }
  if (list.includes(cleaned) || list.length >= MAX_RUNTIME_FEATURE_WARNINGS) return null;
  return [...list, cleaned];
}
