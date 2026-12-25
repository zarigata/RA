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

/** W1-m entry bounds (PROVISIONAL, 2026-12-25): direct entry with
 *  hostile shapes broke this module's own contract — a `__proto__`
 *  leg was silently dropped by resolve (adapter provenance laundered
 *  into a plain run, the exact failure this module exists to close),
 *  throwing getters raw-threw out of all three exports (masking
 *  valid legs / crashing the evidence path), junk rows raw-threw or
 *  smuggled ESC + 50k-char labels through the resume key, and error
 *  messages echoed ESC/newline/huge leg, field and profile names
 *  despite the "raw hostile values are not echoed" claim. Now:
 *  every field read is isolated, prototype-polluting leg names
 *  refuse by name, echoes are control-stripped and capped, the key
 *  builder never throws and junk rows key as unreadable (never
 *  colliding with the plain-run empty key), and the summary reader
 *  fails closed to unnamed on anything present-but-unreadable.
 *  Valid maps/summaries byte-identical. */
const RESERVED_LEGS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_PROFILE_IDS = 256;

function safeField(obj: unknown, key: string): { ok: boolean; value: unknown } {
  try {
    return { ok: true, value: obj && typeof obj === "object" ? (obj as Record<string, unknown>)[key] : undefined };
  } catch {
    return { ok: false, value: undefined };
  }
}

/** Error-message echo: control-stripped, capped, never raw hostile. */
function echoName(v: unknown): string {
  if (typeof v !== "string") return "(non-string)";
  const clean = v.replace(/[\u0000-\u001f\u007f]/g, "?");
  return clean.length > 64 ? `${clean.slice(0, 64)}…` : clean;
}

function ownKeys(obj: object): string[] | null {
  try {
    return Object.keys(obj);
  } catch {
    return null;
  }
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
  // Profile ids are an entry surface too: junk here is a named
  // refusal, not a raw TypeError, and the echo is bounded.
  let profiles: string[] = [];
  try {
    if (Array.isArray(profileIds)) {
      const len = Math.min(profileIds.length, MAX_PROFILE_IDS);
      for (let i = 0; i < len; i++) {
        try {
          const p: unknown = profileIds[i];
          if (typeof p === "string") profiles.push(p);
        } catch { /* unreadable slot contributes no profile */ }
      }
    }
  } catch { profiles = []; }
  const legs = ownKeys(input);
  if (!legs) {
    throw new Error("Invalid adapterProvenance: legs are unreadable");
  }
  if (!legs.length) {
    throw new Error("Invalid adapterProvenance: empty map — omit it for a plain run");
  }
  if (legs.length > MAX_ADAPTER_LEGS) {
    throw new Error(`Invalid adapterProvenance: ${legs.length} legs exceeds cap ${MAX_ADAPTER_LEGS}`);
  }
  const out: AdapterProvenanceMap = {};
  for (const leg of legs) {
    if (RESERVED_LEGS.has(leg)) {
      throw new Error(`Invalid adapterProvenance: leg '${echoName(leg)}' is a reserved name, not a profile id`);
    }
    if (!profiles.includes(leg)) {
      const shown = profiles.slice(0, 16).map(echoName).join(", ");
      const more = profiles.length > 16 ? `, … +${profiles.length - 16} more` : "";
      throw new Error(`Invalid adapterProvenance: leg '${echoName(leg)}' is not a profile in this run (${shown}${more})`);
    }
    const rawRead = safeField(input, leg);
    if (!rawRead.ok) {
      throw new Error(`Invalid adapterProvenance[${echoName(leg)}]: leg value is unreadable`);
    }
    const raw = rawRead.value;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`Invalid adapterProvenance[${echoName(leg)}]: expected {adapterId, trainingHarness}`);
    }
    const recKeys = ownKeys(raw);
    if (!recKeys) {
      throw new Error(`Invalid adapterProvenance[${echoName(leg)}]: fields are unreadable`);
    }
    const extra = recKeys.filter((k) => k !== "adapterId" && k !== "trainingHarness");
    if (extra.length) {
      throw new Error(`Invalid adapterProvenance[${echoName(leg)}]: unknown field(s) ${extra.slice(0, 4).map(echoName).join(", ")}`);
    }
    const adapterId = safeField(raw, "adapterId");
    const trainingHarness = safeField(raw, "trainingHarness");
    if (!adapterId.ok || !validLabel(adapterId.value)) {
      throw new Error(`Invalid adapterProvenance[${echoName(leg)}].adapterId: expected a non-empty label <= ${MAX_ADAPTER_LABEL_CHARS} chars, no control characters`);
    }
    if (!trainingHarness.ok || !validLabel(trainingHarness.value)) {
      throw new Error(`Invalid adapterProvenance[${echoName(leg)}].trainingHarness: expected a non-empty label <= ${MAX_ADAPTER_LABEL_CHARS} chars, no control characters`);
    }
    out[leg] = { adapterId: adapterId.value, trainingHarness: trainingHarness.value };
  }
  return out;
}

/** Canonical form for resume comparison (order-independent). Junk
 *  rows key as unreadable — never the plain-run empty key, so a
 *  corrupted map mismatches and resume refuses instead of laundering. */
export function adapterProvenanceKey(map: AdapterProvenanceMap | undefined): string {
  if (!map) return "";
  if (typeof map !== "object" || Array.isArray(map)) return "(invalid)";
  const legs = ownKeys(map);
  if (!legs) return "(invalid)";
  const sorted = legs.sort();
  const shown = sorted.slice(0, MAX_ADAPTER_LEGS);
  const overflow = sorted.length > shown.length ? `,… +${sorted.length - shown.length} more legs` : "";
  return shown
    .map((leg) => {
      const rec = safeField(map, leg);
      const adapterId = rec.ok ? safeField(rec.value, "adapterId") : { ok: false, value: undefined };
      const trainingHarness = rec.ok ? safeField(rec.value, "trainingHarness") : { ok: false, value: undefined };
      if (!validLabel(adapterId.value) || !validLabel(trainingHarness.value)) {
        return `${echoName(leg)}=(unreadable)`;
      }
      return `${echoName(leg)}=${adapterId.value}@${trainingHarness.value}`;
    })
    .join(",") + overflow;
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
  const mapRead = safeField(summary, "adapterProvenance");
  // Present-but-unreadable fails closed: unnamed adapter, refused
  // downstream — never plain, never a raw throw into evidence.
  if (!mapRead.ok) return { kind: "unnamed" };
  const map = mapRead.value;
  if (map === undefined) return { kind: "none" };
  if (!map || typeof map !== "object" || Array.isArray(map)) return { kind: "unnamed" };
  if (typeof profileId !== "string" || !profileId) return { kind: "unnamed" };
  // Own property only: a plain leg named e.g. "constructor" must not
  // inherit Object.prototype and read as an unnamed adapter leg.
  let own = false;
  try {
    own = Object.prototype.hasOwnProperty.call(map, profileId);
  } catch {
    return { kind: "unnamed" };
  }
  if (!own) return { kind: "none" };
  const recRead = safeField(map, profileId);
  if (!recRead.ok) return { kind: "unnamed" };
  const rec = recRead.value;
  if (rec === undefined) return { kind: "none" };
  if (rec && typeof rec === "object" && !Array.isArray(rec)) {
    const adapterId = safeField(rec, "adapterId");
    const trainingHarness = safeField(rec, "trainingHarness");
    if (validLabel(adapterId.value) && validLabel(trainingHarness.value)) {
      return { kind: "named", adapterId: adapterId.value, trainingHarness: trainingHarness.value };
    }
  }
  return { kind: "unnamed" };
}
