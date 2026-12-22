// router-lanes.ts — the usage-aware router (P5.1-prep).
//
// Director policy (docs/PROVIDERS.md): Opus 5 is leverage-only —
// architecture, hard debugging, final synthesis, bench frontier
// cells, never volume. Before any spawn, model selection consults
// lane windows (usage-lanes.ts):
//   - leverage-class work routes to the leverage lane or queues
//     until its reset; it never silently downgrades;
//   - volume-class work routes volume → local, degrading to the
//     freest lane near caps; it NEVER routes to leverage, not even
//     when every free lane is down (queue, or deny by name);
//   - a spawn that cannot fit the window queues with a
//     wait-until-reset state — a run never discovers a window cap
//     mid-flight;
//   - big waves (bench cells, Legion waves) are paced upfront: a
//     wave that would blow the window is scheduled after the reset
//     with the exact reset time, or waits inline when the reset is
//     near (queueResetThresholdMs).
// Decisions are pure functions of (work class, candidates, ledger
// state, estimate, clock) so tests pin the whole matrix offline.

import { BudgetError } from "./exit-codes.ts";

/**
 * Longest inline pacing sleep a JS timer can arm (2^31-1 ms). A wait
 * beyond it collapses to ~1ms, so the wave/spawn would start despite
 * the spent window — pacing must schedule/deny by name instead
 * (W1-m; same ceiling as the run deadline).
 */
export const PACE_WAIT_CEILING_MS = 2_147_483_647;
import { eligibleLanes, laneForModel, LANES, type Lane, type WorkClass } from "./lanes.ts";
import type { LaneLedger, LaneState } from "./usage-lanes.ts";

export type RouteDecision =
  | { action: "route"; model: string; lane: Lane; degraded: boolean; reason: string }
  | { action: "queue"; waitUntil: string; waitMs: number; reason: string }
  | { action: "deny"; reason: string };

export interface RouteInput {
  workClass: WorkClass;
  /** Candidate model ids, best first (role-fit order at the call site). */
  candidates: string[];
  ledger: LaneLedger;
  /** Estimated tokens for this spawn; absent = any headroom fits. */
  estTokens?: number;
  now?: number;
}


// ---- W1-m core bounds (PROVISIONAL): hostile/null shapes at the
// lane-routing boundary must never throw raw TypeError and must
// never route unpaced or to the leverage lane. Designed
// deny/default: unreadable input/ledger state denies by name;
// an unrecognized work class is volume (least privilege — only
// literal "leverage" may spend the leverage lane); malformed
// candidates/cells are dropped (routeWork) or refused (paceWave,
// where dropping a cell would under-pace the wave). Normal
// (ledger-produced) state is byte-identical: validation only
// rejects fields a real LaneLedger never emits.
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const finNonNeg = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const saneNow = (v: unknown): number => {
  const n = finNonNeg(v);
  return n !== null && n <= 8.64e15 ? n : Date.now();
};

/** Ledger state that cannot throw; null = unreadable (deny/refuse). */
function safeLaneState(ledger: unknown, lane: Lane, now: number): LaneState | null {
  try {
    const state = (ledger as { state?: unknown } | null)?.state;
    if (typeof state !== "function") return null;
    const s = (state as (l: Lane, n: number) => unknown).call(ledger, lane, now);
    if (!isObj(s) || typeof s.capped !== "boolean") return null;
    const tokenCap = finNonNeg(s.tokenCap);
    const fraction = finNonNeg(s.fraction);
    const resetInMs = finNonNeg(s.resetInMs);
    const usedTokens = finNonNeg(s.usedTokens);
    // remainingTokens is Infinity exactly when uncapped (tokenCap 0).
    const remainingOk = s.remainingTokens === Number.POSITIVE_INFINITY
      ? tokenCap === 0
      : finNonNeg(s.remainingTokens) !== null;
    if (tokenCap === null || fraction === null || resetInMs === null ||
        usedTokens === null || !remainingOk) return null;
    if (typeof s.resetAt !== "string" || !Number.isFinite(Date.parse(s.resetAt))) return null;
    return {
      ...(s as LaneState),
      lane,
      tokenCap, fraction, resetInMs, usedTokens,
      degradeAt: finNonNeg(s.degradeAt) ?? Number.POSITIVE_INFINITY,
      queueResetThresholdMs: finNonNeg(s.queueResetThresholdMs) ?? 0,
    };
  } catch { return null; }
}

function fits(state: LaneState, estTokens?: number): boolean {
  if (state.capped) return false;
  if (estTokens != null && estTokens > state.remainingTokens) return false;
  return true;
}

/**
 * Route one spawn. Decision matrix (class × lane state):
 *   leverage × leverage fits            → route (leverage model)
 *   leverage × leverage capped/short    → queue until leverage reset
 *   leverage × no leverage candidate    → deny (named)
 *   volume   × volume fits, calm        → route (first volume candidate)
 *   volume   × any lane ≥ degradeAt     → route freest eligible lane (degraded)
 *   volume   × volume capped, local fits→ route local (degraded)
 *   volume   × all eligible capped      → queue until earliest reset
 *   volume   × only leverage available  → deny (director policy, named)
 *   any      × estimate > every cap     → deny (can never fit; split the work)
 */
export function routeWork(input: RouteInput): RouteDecision {
  if (!isObj(input)) {
    return { action: "deny", reason: "routing input unreadable — denying rather than routing unpaced" };
  }
  const now = saneNow(input.now);
  // Only literal "leverage" spends the leverage lane; anything else
  // (bogus/case-variant/missing) is volume-class least privilege.
  const workClass: WorkClass = input.workClass === "leverage" ? "leverage" : "volume";
  const candidates = Array.isArray(input.candidates)
    ? input.candidates.filter((c): c is string => typeof c === "string" && !!c && c.length <= 512).slice(0, 256)
    : [];
  const eligible = eligibleLanes(workClass);
  const pool = candidates.filter((m) => eligible.includes(laneForModel(m)));

  if (!pool.length) {
    if (workClass === "volume" && candidates.some((m) => laneForModel(m) === "leverage")) {
      return {
        action: "deny",
        reason: "volume-class work never routes to the leverage lane (director policy: Opus 5 leverage only — never volume); no volume/local candidate available",
      };
    }
    return {
      action: "deny",
      reason: workClass === "leverage"
        ? "no leverage-lane candidate configured for leverage-class work (add an Opus 5 model or reclassify the work)"
        : "no eligible candidate model for volume-class work",
    };
  }

  const states = new Map<Lane, LaneState>();
  for (const l of eligible) {
    const st = safeLaneState(input.ledger, l, now);
    if (!st) {
      return { action: "deny", reason: "lane pacing unavailable: ledger state unreadable — denying rather than routing unpaced" };
    }
    states.set(l, st);
  }
  const estRaw = finNonNeg(input.estTokens);
  const est = estRaw === null ? undefined : Math.min(estRaw, Number.MAX_SAFE_INTEGER);

  // An estimate that exceeds every eligible cap can never fit, even
  // after a reset — deny by name instead of queueing forever.
  if (est != null) {
    const caps = eligible.map((l) => states.get(l)!.tokenCap).filter((c) => c > 0);
    const uncapped = eligible.some((l) => states.get(l)!.tokenCap === 0);
    if (!uncapped && caps.length && est > Math.max(...caps)) {
      return { action: "deny", reason: `estimated ${est.toLocaleString()} tokens exceeds every eligible lane window cap (max ${Math.max(...caps).toLocaleString()}) — split the work` };
    }
  }

  // Near-cap degradation: once any eligible lane crosses its
  // degradeAt fraction, prefer the freest lane over candidate order.
  const pressured = eligible.some((l) => states.get(l)!.fraction >= states.get(l)!.degradeAt);
  const ordered = pressured
    ? [...pool].sort((a, b) => states.get(laneForModel(a))!.fraction - states.get(laneForModel(b))!.fraction)
    : pool;

  for (const model of ordered) {
    const lane = laneForModel(model);
    if (fits(states.get(lane)!, est)) {
      const degraded = model !== pool[0];
      return {
        action: "route",
        model,
        lane,
        degraded,
        reason: degraded
          ? `degraded to ${lane} lane (${model}): preferred lane near cap`
          : `routed to ${lane} lane (${model})`,
      };
    }
  }

  // Nothing fits now: queue until the earliest eligible reset.
  const resets = eligible
    .filter((l) => pool.some((m) => laneForModel(m) === l))
    .map((l) => states.get(l)!)
    .sort((a, b) => a.resetInMs - b.resetInMs);
  const soonest = resets[0]!;
  return {
    action: "queue",
    waitUntil: soonest.resetAt,
    waitMs: soonest.resetInMs,
    reason: `${soonest.lane} lane window spent (${soonest.usedTokens.toLocaleString()}/${soonest.tokenCap ? soonest.tokenCap.toLocaleString() : "∞"} tok); queued until reset ${soonest.resetAt}`,
  };
}

// ------------------------------------------------------------ wave pacing

export interface WaveCell {
  lane: Lane;
  estTokens: number;
  label?: string;
}

export type WaveDecision =
  | { action: "start"; perLane: Array<{ lane: Lane; estTokens: number; remainingTokens: number }> }
  | { action: "wait"; waitMs: number; waitUntil: string; reason: string }
  | { action: "schedule-after-reset"; resetAt: string; reason: string }
  | { action: "refuse"; reason: string };

/**
 * Pace a big wave (bench cells / Legion wave) against lane windows
 * BEFORE it starts. Fits → start. Doesn't fit but reset is near
 * (≤ queueResetThresholdMs) → wait inline. Reset far → schedule
 * after reset (the caller refuses now, with the exact time).
 * Estimate above the cap itself → refuse (split the wave).
 */
export function paceWave(cells: WaveCell[], ledger: LaneLedger, now = Date.now()): WaveDecision {
  now = saneNow(now);
  if (!Array.isArray(cells) || cells.length > 10_000) {
    return { action: "refuse", reason: "wave cells unreadable — refusing rather than pacing a partial wave" };
  }
  const perLaneEst = new Map<Lane, number>();
  for (const c of cells) {
    // A malformed cell refuses the wave: silently dropping it would
    // under-pace exactly the spawn the ledger never saw.
    if (!isObj(c) || !(LANES as readonly string[]).includes(c.lane as string) || finNonNeg(c.estTokens) === null) {
      return { action: "refuse", reason: "wave cell unreadable (lane/estimate) — refusing rather than pacing a partial wave" };
    }
    const est = Math.min(c.estTokens as number, Number.MAX_SAFE_INTEGER);
    perLaneEst.set(c.lane as Lane, Math.min((perLaneEst.get(c.lane as Lane) ?? 0) + est, Number.MAX_SAFE_INTEGER));
  }
  const perLane: Array<{ lane: Lane; estTokens: number; remainingTokens: number }> = [];
  let binding: LaneState | null = null;
  let bindingEst = 0;
  for (const [lane, est] of perLaneEst) {
    const s = safeLaneState(ledger, lane, now);
    if (!s) {
      return { action: "refuse", reason: "lane pacing unavailable: ledger state unreadable — refusing rather than starting unpaced" };
    }
    perLane.push({ lane, estTokens: est, remainingTokens: s.remainingTokens });
    if (s.tokenCap > 0 && est > s.tokenCap) {
      return { action: "refuse", reason: `wave estimate ${est.toLocaleString()} tok exceeds the ${lane} window cap ${s.tokenCap.toLocaleString()} even after reset — split the wave` };
    }
    if (est > s.remainingTokens && (!binding || s.resetInMs < binding.resetInMs)) {
      binding = s;
      bindingEst = est;
    }
  }
  if (!binding) return { action: "start", perLane };
  const reason = `wave needs ~${bindingEst.toLocaleString()} tok on the ${binding.lane} lane; ${binding.remainingTokens.toLocaleString()} left this window (resets ${binding.resetAt})`;
  if (binding.resetInMs <= Math.min(binding.queueResetThresholdMs, PACE_WAIT_CEILING_MS)) {
    return { action: "wait", waitMs: binding.resetInMs, waitUntil: binding.resetAt, reason };
  }
  return { action: "schedule-after-reset", resetAt: binding.resetAt, reason: `${reason} — schedule after reset` };
}

/** Pacing refusal: budget-class (exit 5) with the reset time attached. */
export class LanePacingError extends BudgetError {
  readonly resetAt?: string;
  constructor(message: string, resetAt?: string) {
    super(typeof message === "string" && message ? message.slice(0, 1000) : "lane pacing refusal");
    this.name = "BudgetError"; // classifyError maps BudgetError → 5
    this.resetAt = typeof resetAt === "string" && resetAt.length <= 64 ? resetAt : undefined;
  }
}
