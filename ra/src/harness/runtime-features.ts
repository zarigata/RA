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
  const rows = profile?.requiredRuntimeFeatures;
  if (!Array.isArray(rows)) return [];
  const out: RuntimeFeatureRequirement[] = [];
  const seen = new Set<string>();
  for (const row of rows.slice(0, MAX_ROWS)) {
    if (!row || typeof row !== "object") continue;
    const feature = clean((row as RuntimeFeatureRequirement).feature, 64);
    if (!FEATURE_SLUG.test(feature) || seen.has(feature)) continue;
    seen.add(feature);
    out.push({
      feature,
      degraded: clean((row as RuntimeFeatureRequirement).degraded, 500),
      verify: clean((row as RuntimeFeatureRequirement).verify, 500),
    });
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
  const raw = env.RA_VERIFIED_RUNTIME_FEATURES;
  if (typeof raw !== "string" || !raw.trim()) return [];
  const out: string[] = [];
  for (const token of raw.split(/[\s,]+/).slice(0, 32)) {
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
  const requirements = runtimeFeatureRequirements(input.profile);
  if (!requirements.length || input.lane !== "local") {
    return { verdict: "ok", warnings: [], verified: [] };
  }
  const verifiedSet = new Set(
    (input.verifiedFeatures ?? []).filter((f) => typeof f === "string" && FEATURE_SLUG.test(f)),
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
  if (typeof reason !== "string" || !reason.trim()) return null;
  const list = Array.isArray(existing)
    ? existing.filter((r) => typeof r === "string" && r.trim())
    : [];
  if (list.includes(reason) || list.length >= MAX_RUNTIME_FEATURE_WARNINGS) return null;
  return [...list, reason];
}
