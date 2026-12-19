// Adapter provenance on bench summaries (ROADMAP 518 residual).
//
// Adapter-tier numbers (weights trained inside another harness) are
// harness-paired to their training harness — never bare-model
// evidence, never tuned/selection-earning (selector.ts judgeEvidence,
// status.ts evaluateTransition). Until now that refusal covered only
// hand-built evidence records: bench summaries carried no adapter
// provenance field, so a summary whose leg ran adapter weights was
// stamped `harness-paired` by evidenceFromSummaries and laundered
// into selection evidence. This module is the single source for the
// provenance shape, its opt-in validation, and the tolerant reader
// for untrusted summary JSON on disk.

/** One leg ran adapter weights: which adapter, trained in which harness. */
export interface AdapterProvenance {
  adapterId: string;
  trainingHarness: string;
}

/** Per-leg adapter provenance, keyed by profile id. Absent = no adapter leg. */
export type AdapterProvenanceMap = Record<string, AdapterProvenance>;

/** PROVISIONAL caps (director may retune): labels, not payloads. */
export const MAX_ADAPTER_LABEL_CHARS = 128;
export const MAX_ADAPTER_LEGS = 64;

function validLabel(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.length > 0 &&
    v.length <= MAX_ADAPTER_LABEL_CHARS &&
    // No control chars / newlines: labels land in logs, reasons, JSON.
    !/[\u0000-\u001f\u007f]/.test(v) &&
    v.trim() === v
  );
}

/**
 * Validate an operator-supplied opt-in map for a run. Undefined stays
 * undefined (plain runs stamp nothing, byte-identical records).
 * Anything present but malformed refuses by name — never coerced,
 * never silently dropped (dropping is the laundering this closes).
 * Raw hostile values are not echoed.
 */
export function resolveAdapterProvenance(
  input: unknown,
  profileIds: readonly string[],
): AdapterProvenanceMap | undefined {
  if (input === undefined) return undefined;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid adapterProvenance: expected an object keyed by profile id");
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (!entries.length) {
    throw new Error("Invalid adapterProvenance: empty map — omit it for a plain run");
  }
  if (entries.length > MAX_ADAPTER_LEGS) {
    throw new Error(`Invalid adapterProvenance: ${entries.length} legs exceeds cap ${MAX_ADAPTER_LEGS}`);
  }
  const out: AdapterProvenanceMap = {};
  for (const [leg, raw] of entries) {
    if (!profileIds.includes(leg)) {
      throw new Error(`Invalid adapterProvenance: leg '${leg.slice(0, 64)}' is not a profile in this run (${profileIds.join(", ")})`);
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Invalid adapterProvenance[${leg}]: expected {adapterId, trainingHarness}`);
    }
    const rec = raw as Record<string, unknown>;
    const extra = Object.keys(rec).filter((k) => k !== "adapterId" && k !== "trainingHarness");
    if (extra.length) {
      throw new Error(`Invalid adapterProvenance[${leg}]: unknown field(s) ${extra.slice(0, 4).join(", ")}`);
    }
    if (!validLabel(rec.adapterId)) {
      throw new Error(`Invalid adapterProvenance[${leg}].adapterId: expected a non-empty label <= ${MAX_ADAPTER_LABEL_CHARS} chars, no control characters`);
    }
    if (!validLabel(rec.trainingHarness)) {
      throw new Error(`Invalid adapterProvenance[${leg}].trainingHarness: expected a non-empty label <= ${MAX_ADAPTER_LABEL_CHARS} chars, no control characters`);
    }
    out[leg] = { adapterId: rec.adapterId, trainingHarness: rec.trainingHarness };
  }
  return out;
}

/** Canonical form for resume comparison (order-independent). */
export function adapterProvenanceKey(map: AdapterProvenanceMap | undefined): string {
  if (!map) return "";
  return Object.keys(map)
    .sort()
    .map((leg) => `${leg}=${map[leg]!.adapterId}@${map[leg]!.trainingHarness}`)
    .join(",");
}

export type SummaryAdapterReading =
  | { kind: "none" }
  | { kind: "named"; adapterId: string; trainingHarness: string }
  | { kind: "unnamed" };

/**
 * Tolerant reader for summary JSON on disk (untrusted: hand-edited or
 * foreign files sit in benchmarks/runs). A leg with NO provenance
 * field is a plain leg. A leg whose provenance field is present in
 * any shape is an adapter leg: well-formed labels are carried,
 * malformed shapes read as unnamed adapter — refused downstream by
 * name, never laundered back to harness-paired.
 */
export function adapterReadingFromSummary(summary: unknown, profileId: string): SummaryAdapterReading {
  if (!summary || typeof summary !== "object") return { kind: "none" };
  const map = (summary as Record<string, unknown>).adapterProvenance;
  if (map === undefined) return { kind: "none" };
  if (!map || typeof map !== "object" || Array.isArray(map)) return { kind: "unnamed" };
  const rec = (map as Record<string, unknown>)[profileId];
  if (rec === undefined) return { kind: "none" };
  if (
    rec && typeof rec === "object" && !Array.isArray(rec) &&
    validLabel((rec as Record<string, unknown>).adapterId) &&
    validLabel((rec as Record<string, unknown>).trainingHarness)
  ) {
    const r = rec as AdapterProvenance;
    return { kind: "named", adapterId: r.adapterId, trainingHarness: r.trainingHarness };
  }
  return { kind: "unnamed" };
}
