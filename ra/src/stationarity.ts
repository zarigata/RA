// Stationarity guard policy (P11.3 Lens-audit delta, grok-build
// fragment): consecutive identical tool steps stall even when each
// succeeds and mutates. The trigger itself lives in stall-detector.ts
// (default bound 8, intervention resets the streak); this leaf names
// the ablatable bound so planner, resolved-config, agent loop, and
// bench seam enforce one vocabulary.
//
// Arms (opt-in only; unset = current behaviour byte-identical —
// tracker at the default bound, interventions only under a
// configured intelligence block):
// - integer 2..256: stall after that many consecutive identical
//   tool signatures. Opting in also arms a LOCAL watchdog nudge
//   when intelligence is unconfigured (no memory/mentor escalation,
//   no extra model call) — otherwise a bench variant would silently
//   run unguarded under its label. Under a configured intelligence
//   block the existing intervention path applies at this bound.
// - "off": stationarity trigger disabled (other stall triggers
//   unchanged).

/** Default identical-step bound (reported grok-build nudge point). */
export const STATIONARITY_DEFAULT = 8;
export const STATIONARITY_MIN = 2;
export const STATIONARITY_MAX = 256;

/** Stationarity bound a run can enforce (P11.3). */
export type StationarityBound = number | "off";

/**
 * Validate an opt-in stationarity bound by name. Unset stays unset
 * (undefined = not opted in, current behaviour, run record
 * unchanged); a present-but-hostile value is REFUSED (throws,
 * naming it) — never clamped/coerced, which would mislabel the run.
 */
// W1-m entry bounds (PROVISIONAL, 2026-12-24): the refusal label
// never invokes hostile code (throwing toString/Symbol.toPrimitive/
// proxy traps escaped as raw foreign errors) and never materialises
// an unbounded string before the 80-char cap (huge toString/array
// join). Primitive labels stay byte-identical; non-primitives are
// named by type only. stationarityThreshold likewise never passes a
// hostile bound through verbatim (NaN would silently disable the
// trigger, 0/negative stall instantly, non-numbers leak into the
// tracker): invalid direct entry falls back to the default bound,
// mirroring stall-detector threshold handling. Only "off" opts out.
function refusalLabel(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value.slice(0, 80)).slice(0, 80);
  }
  if (value === null || typeof value === "number"
    || typeof value === "boolean" || typeof value === "bigint") {
    return JSON.stringify(String(value)).slice(0, 80);
  }
  return JSON.stringify(`<${typeof value}>`);
}

export function resolveStationarity(value: unknown): StationarityBound | undefined {
  if (value === undefined) return undefined;
  if (value === "off") return "off";
  if (typeof value === "number" && Number.isInteger(value)
    && value >= STATIONARITY_MIN && value <= STATIONARITY_MAX) {
    return value;
  }
  throw new Error(
    `Invalid stationarity: ${refusalLabel(value)} (expected an integer identical-step bound in ${STATIONARITY_MIN}..${STATIONARITY_MAX} or "off")`,
  );
}

/** StallTracker threshold for a bound: "off" = never fires. */
export function stationarityThreshold(bound: StationarityBound): number {
  if (bound === "off") return Number.POSITIVE_INFINITY;
  return typeof bound === "number" && Number.isInteger(bound)
    && bound >= STATIONARITY_MIN && bound <= STATIONARITY_MAX
    ? bound
    : STATIONARITY_DEFAULT;
}
