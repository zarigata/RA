// usage-lanes.ts — per-lane usage windows (P5.1-prep).
//
// The persistent ledger the usage-aware router paces by: per lane
// (leverage / volume / local) it tracks windowed token + request
// usage in ~/.ra/usage-lanes.json. Windows are config (ra.json
// `lanes`); defaults are PROVISIONAL until the gateway's own
// rate-limit headers say otherwise — provider hints (retry-after /
// x-ratelimit-reset via ProviderError, P5.6) override window
// arithmetic for the reset time, and a 429 marks the lane exhausted
// until that reset regardless of local arithmetic.
//
// Every provider call records here (agent.ts, beside recordChatUsage):
// measured tokens when the provider reported usage, chars/4 estimates
// labelled estimated otherwise (P5.6 accounting). The router
// (router-lanes.ts) reads state() BEFORE spawn; the Board Band
// renders the same state. Policy: docs/PROVIDERS.md.

import { BRAND } from "./brand.ts";
import { existsSync, renameSync } from "node:fs";
import { readJsonFileBounded } from "./server/bounded-json.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeJsonAtomic, estimateTokensFromChars, tagModel, addTokenCounts } from "../../anubis/src/cost.ts";
import { LANES, laneForModel, type Lane } from "./lanes.ts";
import type { ProviderRateLimit } from "../../anubis/src/endpoint-errors.ts";

/** Named config failure for lane windows (CLI maps it to exit 3). */
export class LaneConfigError extends Error {
  readonly exitCode = 3;
  constructor(message: string) {
    super(message);
    this.name = "LaneConfigError";
  }
}

/** One lane's window shape. Caps of 0 mean uncapped. */
export interface LaneWindowConfig {
  windowMs: number;
  tokenCap: number;
  requestCap: number;
  /** Fraction of cap at which degradation prefers the freest lane. */
  degradeAt: number;
  /** Waves that don't fit wait inline only when reset is this close. */
  queueResetThresholdMs: number;
  /** True until gateway headers (or a confirmed config) vouch for the caps. */
  provisional: boolean;
}

/**
 * Provisional defaults (director policy, P5.1-prep): the gateway's
 * real windows are unknown until its headers answer, so these are
 * sane placeholders — leverage scarce, volume generous, local (own
 * hardware) uncapped. Gateway-reported limits override them.
 */
export const DEFAULT_LANE_WINDOWS: Record<Lane, LaneWindowConfig> = {
  leverage: { windowMs: 5 * 60 * 60 * 1000, tokenCap: 2_000_000, requestCap: 400, degradeAt: 0.8, queueResetThresholdMs: 15 * 60 * 1000, provisional: true },
  volume: { windowMs: 60 * 60 * 1000, tokenCap: 5_000_000, requestCap: 2000, degradeAt: 0.8, queueResetThresholdMs: 15 * 60 * 1000, provisional: true },
  local: { windowMs: 60 * 60 * 1000, tokenCap: 0, requestCap: 0, degradeAt: 0.8, queueResetThresholdMs: 15 * 60 * 1000, provisional: true },
};

/** ra.json `lanes` block shape (snake_case, like the rest of ra.json). */
export interface LaneConfigBlock {
  window_ms?: number;
  token_cap?: number;
  request_cap?: number;
  degrade_at?: number;
  queue_reset_threshold_ms?: number;
  confirmed?: boolean;
}

/** Safe value description for config errors: JSON.stringify throws
 * on BigInt/circular and Number() on Symbol/throwing valueOf (W1-m)
 * — config failures must stay named LaneConfigError, never raw. */
function describeValue(v: unknown): string {
  try {
    const j = JSON.stringify(v);
    return (j === undefined ? typeof v : j).slice(0, 80);
  } catch { return typeof v; }
}
function coerceConfigNumber(v: unknown): number {
  try { return Number(v); } catch { return NaN; }
}

function positive(name: string, v: unknown, allowZero: boolean): number {
  const n = coerceConfigNumber(v);
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) {
    throw new LaneConfigError(`lanes config: ${name} must be a ${allowZero ? "non-negative" : "positive"} number (got ${describeValue(v)})`);
  }
  return n;
}

/** Resolve per-lane windows from ra.json `lanes` over the defaults. */
export function laneWindowsFromConfig(config: { lanes?: Partial<Record<Lane, LaneConfigBlock>> }): Record<Lane, LaneWindowConfig> {
  // Fresh per-lane copies: callers must never mutate the defaults.
  const out: Record<Lane, LaneWindowConfig> = {
    leverage: { ...DEFAULT_LANE_WINDOWS.leverage },
    volume: { ...DEFAULT_LANE_WINDOWS.volume },
    local: { ...DEFAULT_LANE_WINDOWS.local },
  };
  let lanes: Partial<Record<Lane, LaneConfigBlock>> | undefined;
  try {
    lanes = config && typeof config === "object" ? config.lanes : undefined;
  } catch {
    throw new LaneConfigError("lanes config: lanes block is unreadable");
  }
  if (!lanes || typeof lanes !== "object") return out;
  for (const lane of LANES) {
    let block: LaneConfigBlock | undefined;
    try { block = lanes[lane]; } catch { throw new LaneConfigError(`lanes config: lanes.${lane} block is unreadable`); }
    if (!block || typeof block !== "object") continue;
    const base = { ...out[lane] };
    if (block.window_ms !== undefined) base.windowMs = positive(`lanes.${lane}.window_ms`, block.window_ms, false);
    if (block.token_cap !== undefined) base.tokenCap = positive(`lanes.${lane}.token_cap`, block.token_cap, true);
    if (block.request_cap !== undefined) base.requestCap = positive(`lanes.${lane}.request_cap`, block.request_cap, true);
    if (block.queue_reset_threshold_ms !== undefined) base.queueResetThresholdMs = positive(`lanes.${lane}.queue_reset_threshold_ms`, block.queue_reset_threshold_ms, true);
    if (block.degrade_at !== undefined) {
      const d = coerceConfigNumber(block.degrade_at);
      if (!Number.isFinite(d) || d <= 0 || d > 1) throw new LaneConfigError(`lanes config: lanes.${lane}.degrade_at must be in (0, 1] (got ${describeValue(block.degrade_at)})`);
      base.degradeAt = d;
    }
    if (block.confirmed) base.provisional = false;
    out[lane] = base;
  }
  return out;
}

// ------------------------------------------------------------ ledger file

interface LaneWindowState {
  windowStart: number;
  tokensIn: number;
  tokensOut: number;
  estimatedTokensIn: number;
  estimatedTokensOut: number;
  requests: number;
  /** Provider-derived reset (epoch ms); overrides window arithmetic. */
  providerResetAt?: number;
  /** A 429 landed: exhausted until providerResetAt whatever local math says. */
  exhausted?: boolean;
  updatedAt: number;
}

interface GatewayCaps {
  tokenCap?: number;
  requestCap?: number;
  /** Provider-reported remaining (ROADMAP 517) — a snapshot beside
   * the ledger, never merged into ledger arithmetic. */
  remainingTokens?: number;
  remainingRequests?: number;
  /** Provider-reported reset (ISO) for the snapshot above. */
  resetAt?: string;
  observedAt: string;
}

/** Provider-reported limit snapshot for one lane (ROADMAP 517).
 * Kept structurally separate from ledger-derived numbers so no
 * surface can silently merge the two provenances. */
export interface ProviderReportedLimits {
  remainingTokens: number | null;
  remainingRequests: number | null;
  tokenCap: number | null;
  requestCap: number | null;
  resetAt: string | null;
  resetInMs: number | null;
  observedAt: string;
}

/** Hostile-header bound: finite, non-negative, sane magnitude. */
const MAX_PROVIDER_LIMIT = 1e15;
function saneLimit(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_PROVIDER_LIMIT
    ? Math.floor(v)
    : undefined;
}

interface LaneLedgerFile {
  version: 1;
  lanes: Record<Lane, LaneWindowState>;
  gatewayCaps?: Partial<Record<Lane, GatewayCaps>>;
}

const freshWindow = (now: number): LaneWindowState => ({
  windowStart: now, tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0, requests: 0, updatedAt: now,
});

/** Derived, router-ready view of one lane's window. */
export interface LaneState {
  lane: Lane;
  /** Measured + estimated tokens this window (caps bind the total). */
  usedTokens: number;
  measuredTokens: number;
  estimatedTokens: number;
  requests: number;
  /** Effective caps (gateway-reported beats config beats default); 0 = uncapped. */
  tokenCap: number;
  requestCap: number;
  /** Tokens left before the cap (Infinity when uncapped). */
  remainingTokens: number;
  /** 0..1+ of the binding cap (tokens or requests, whichever binds first); 0 when uncapped. */
  fraction: number;
  /** True when no further spawn fits this window. */
  capped: boolean;
  /** ISO reset time: provider hint when present, else window arithmetic. */
  resetAt: string;
  resetInMs: number;
  resetSource: "provider" | "window";
  capSource: "gateway" | "config" | "default";
  /** Provider-reported snapshot, or null when no (fresh) headers
   * were observed — surfaces then stay ledger-only (ROADMAP 517). */
  providerReported: ProviderReportedLimits | null;
  provisional: boolean;
  degradeAt: number;
  queueResetThresholdMs: number;
}

export function laneLedgerPath(): string {
  return join(homedir(), ".ra", "usage-lanes.json");
}

/** Ledger read cap (W1-m, PROVISIONAL): a real ledger is ~1 KiB. */
export const LANE_LEDGER_MAX_BYTES = 1024 * 1024;

/** Largest epoch-ms a Date can represent; beyond it toISOString throws. */
export const LANE_EPOCH_MAX_MS = 8.64e15;

/** Hostile `now` (W1-m): NaN made rollover() wipe a live window
 * (NaN < resetAt is false) and huge values RangeError'd state().
 * Invalid now falls back to the wall clock; valid now unchanged. */
function saneNow(now: unknown): number {
  if (typeof now === "number" && Number.isFinite(now) && now >= 0 && now <= LANE_EPOCH_MAX_MS) return now;
  const wall = Date.now();
  return Number.isFinite(wall) && wall >= 0 && wall <= LANE_EPOCH_MAX_MS ? wall : 0;
}

/** Field-wise window sanitiser for hostile constructor windows:
 * each field falls back to its default independently (W1-m). */
function saneWindows(windows: unknown): Record<Lane, LaneWindowConfig> {
  const src = windows && typeof windows === "object" ? (windows as Record<string, unknown>) : {};
  const out = {} as Record<Lane, LaneWindowConfig>;
  for (const lane of LANES) {
    const d = DEFAULT_LANE_WINDOWS[lane];
    let w: Record<string, unknown> = {};
    try {
      const raw = src[lane];
      if (raw && typeof raw === "object") w = raw as Record<string, unknown>;
    } catch { /* unreadable lane block: defaults */ }
    const num = (v: unknown, fallback: number, ok: (n: number) => boolean): number => {
      try { return typeof v === "number" && Number.isFinite(v) && ok(v) ? v : fallback; } catch { return fallback; }
    };
    out[lane] = {
      windowMs: Math.min(num(w.windowMs, d.windowMs, (n) => n > 0), LANE_EPOCH_MAX_MS),
      tokenCap: num(w.tokenCap, d.tokenCap, (n) => n >= 0),
      requestCap: num(w.requestCap, d.requestCap, (n) => n >= 0),
      degradeAt: num(w.degradeAt, d.degradeAt, (n) => n > 0 && n <= 1),
      queueResetThresholdMs: num(w.queueResetThresholdMs, d.queueResetThresholdMs, (n) => n >= 0),
      provisional: typeof w.provisional === "boolean" ? w.provisional : d.provisional,
    };
  }
  return out;
}

export class LaneLedger {
  private file: LaneLedgerFile;
  /** Oversize/unreadable ledger on disk: never overwrite it. */
  private refuseSave = false;
  private readonly windows: Record<Lane, LaneWindowConfig>;
  private readonly nowFn: () => number;
  /** True when any lane's config came from ra.json (cap provenance). */
  private readonly configuredLanes: Set<Lane>;

  constructor(
    private readonly path: string = laneLedgerPath(),
    windows: Record<Lane, LaneWindowConfig> = DEFAULT_LANE_WINDOWS,
    now: () => number = () => Date.now(),
    configuredLanes: Set<Lane> = new Set(),
  ) {
    // Hostile constructor args (W1-m) degrade, never throw: a
    // non-string path paces in-memory only (never guesses a file),
    // windows sanitise field-wise, a broken clock falls back.
    if (typeof path !== "string" || !path) this.refuseSave = true;
    this.windows = saneWindows(windows);
    this.nowFn = typeof now === "function" ? () => saneNow((() => { try { return now(); } catch { return NaN; } })()) : () => saneNow(Date.now());
    this.configuredLanes = configuredLanes instanceof Set
      ? new Set([...configuredLanes].filter((l) => (LANES as readonly string[]).includes(l as string)))
      : new Set();
    const existed = typeof this.path === "string" && this.path ? existsSync(this.path) : false;
    this.file = this.load();
    // Materialise a fresh ledger so `ra usage` / the Band see the file
    // (and its provisional windows) from first read.
    if (!existed) this.save();
  }

  private load(): LaneLedgerFile {
    const now = this.nowFn();
    const fresh: LaneLedgerFile = { version: 1, lanes: { leverage: freshWindow(now), volume: freshWindow(now), local: freshWindow(now) } };
    if (typeof this.path !== "string" || !this.path || !existsSync(this.path)) return fresh;
    // Stat-first cap (W1-m): oversize must NOT fall into the corrupt
    // path below (rename + fresh would destroy accounting) and a
    // fifo must not block the router. Refuse by name, keep the file,
    // pace in-memory, and never save over it.
    const bounded = readJsonFileBounded(this.path, LANE_LEDGER_MAX_BYTES);
    if (!bounded.ok && bounded.reason !== "invalid") {
      this.refuseSave = true;
      console.warn(`${BRAND.proseName} lanes: ${this.path} ${bounded.reason === "too_large" ? `is ${bounded.size} bytes, over the ${LANE_LEDGER_MAX_BYTES}-byte cap` : "is not a readable regular file"} — pacing in-memory, file left untouched.`);
      return fresh;
    }
    try {
      if (!bounded.ok) throw new Error("invalid JSON");
      const parsed = bounded.value as LaneLedgerFile;
      if (!parsed || typeof parsed !== "object" || !parsed.lanes || typeof parsed.lanes !== "object") throw new Error("not a lane ledger");
      // Validate every numeric field (W2): a wrong-typed counter
      // must reset its lane window by name, never NaN the pacing math.
      const num = (v: unknown): number | null =>
        typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
      // Epoch fields additionally bounded: an absurd windowStart /
      // providerResetAt (hand-edited or hostile hint persisted) made
      // state() throw RangeError from toISOString — pacing must reset
      // that lane by name, never crash the router (W1-m).
      const epoch = (v: unknown): number | null =>
        num(v) !== null && (v as number) <= LANE_EPOCH_MAX_MS ? (v as number) : null;
      for (const lane of LANES) {
        const w = parsed.lanes[lane] as LaneWindowState | undefined;
        const valid =
          w && typeof w === "object" &&
          epoch(w.windowStart) !== null && num(w.tokensIn) !== null && num(w.tokensOut) !== null &&
          num(w.estimatedTokensIn) !== null && num(w.estimatedTokensOut) !== null &&
          num(w.requests) !== null && epoch(w.updatedAt) !== null &&
          (w.providerResetAt === undefined || epoch(w.providerResetAt) !== null);
        if (!valid) {
          console.warn(`${BRAND.proseName} lanes: ${this.path}: lane '${lane}' window was malformed — resetting that window (other lanes preserved).`);
          parsed.lanes[lane] = freshWindow(now);
        }
      }
      if (parsed.gatewayCaps !== undefined) {
        if (!parsed.gatewayCaps || typeof parsed.gatewayCaps !== "object") {
          parsed.gatewayCaps = undefined;
        } else {
          for (const lane of LANES) {
            const caps = parsed.gatewayCaps[lane];
            if (caps) {
              // Strip hostile fields individually; a bad remaining
              // value must not take the whole lane snapshot down.
              for (const k of ["tokenCap", "requestCap", "remainingTokens", "remainingRequests"] as const) {
                if (caps[k] !== undefined && saneLimit(caps[k]) === undefined) delete caps[k];
              }
              if (caps.resetAt !== undefined && !Number.isFinite(Date.parse(String(caps.resetAt)))) delete caps.resetAt;
              if (typeof caps.observedAt !== "string") delete parsed.gatewayCaps[lane];
            }
          }
        }
      }
      return parsed;
    } catch (e) {
      // Same tolerance as the cost ledger: back the corrupt file up,
      // accounting starts fresh — pacing never crashes a run.
      try { renameSync(this.path, `${this.path}.corrupt-${Date.now()}`); } catch { /* best effort */ }
      console.warn(`${BRAND.proseName} lanes: ${this.path} was corrupt (${String(e instanceof Error ? e.message : e).slice(0, 80)}) — backed up, starting fresh.`);
      return fresh;
    }
  }

  private saveWarned = false;

  private save(): void {
    if (this.refuseSave) return; // oversize ledger preserved (W1-m)
    // Best-effort (W2): a read-only ledger dir degrades pacing to
    // in-memory with one named warning — never a crash mid-run.
    try {
      // Byte-cap symmetry (2026-12-26): pretty JSON must never
      // expand a just-under-cap ledger past LANE_LEDGER_MAX_BYTES
      // (next load refuses it whole, pacing state lost).
      writeJsonAtomic(this.path, this.file, LANE_LEDGER_MAX_BYTES);
    } catch (e) {
      if (!this.saveWarned) {
        this.saveWarned = true;
        console.warn(`${BRAND.proseName} lanes: cannot write ${this.path} (${e instanceof Error ? e.message : String(e)}) — pacing continues in-memory; fix permissions to persist.`);
      }
    }
  }

  /** Effective reset for a window: provider hint wins over arithmetic. */
  private effectiveReset(lane: Lane, w: LaneWindowState): { resetAt: number; source: "provider" | "window" } {
    const arithmetic = Math.min(w.windowStart + this.windows[lane].windowMs, LANE_EPOCH_MAX_MS);
    if (w.providerResetAt && w.providerResetAt > w.windowStart) {
      return { resetAt: w.providerResetAt, source: "provider" };
    }
    return { resetAt: arithmetic, source: "window" };
  }

  /** Roll the window forward if its reset has passed. Returns true if rolled. */
  private rollover(lane: Lane, now: number): boolean {
    const w = this.file.lanes[lane];
    const { resetAt } = this.effectiveReset(lane, w);
    if (now < resetAt) return false;
    // Align to the reset boundary, then step whole windows to `now`
    // arithmetically: a tiny configured window_ms (1, or fractional)
    // over a long-idle ledger made the stepping loop iterate
    // elapsed/span times — billions, a CPU hang in the router (W1-m).
    let start = resetAt;
    const span = this.windows[lane].windowMs;
    if (span > 0 && Number.isFinite(span)) {
      const steps = Math.floor((now - resetAt) / span);
      if (steps > 0) start = resetAt + steps * span;
    }
    this.file.lanes[lane] = { ...freshWindow(start), updatedAt: now };
    return true;
  }

  private caps(lane: Lane): { tokenCap: number; requestCap: number; capSource: LaneState["capSource"] } {
    const gw = this.file.gatewayCaps?.[lane];
    const cfg = this.windows[lane];
    return {
      tokenCap: gw?.tokenCap ?? cfg.tokenCap,
      requestCap: gw?.requestCap ?? cfg.requestCap,
      capSource: gw ? "gateway" : this.configuredLanes.has(lane) ? "config" : "default",
    };
  }

  /** Invalid explicit now falls back to this ledger's clock. */
  private saneNowArg(now: unknown): number {
    return typeof now === "number" && Number.isFinite(now) && now >= 0 && now <= LANE_EPOCH_MAX_MS ? now : this.nowFn();
  }

  /** Router-ready state for one lane (rolls the window first). */
  state(lane: Lane, now = this.nowFn()): LaneState {
    if (!(LANES as readonly string[]).includes(lane)) {
      // Named refusal (W1-m): silently answering for the wrong lane
      // would pace leverage work by volume state.
      throw new LaneConfigError(`lanes: unknown lane ${describeValue(lane)}`);
    }
    now = this.saneNowArg(now);
    if (this.rollover(lane, now)) this.save();
    const w = this.file.lanes[lane];
    const cfg = this.windows[lane];
    const { tokenCap, requestCap, capSource } = this.caps(lane);
    const clampTotal = (n: number) => Math.min(n, Number.MAX_SAFE_INTEGER);
    const measured = clampTotal(w.tokensIn + w.tokensOut);
    const estimated = clampTotal(w.estimatedTokensIn + w.estimatedTokensOut);
    const used = measured + estimated;
    const { resetAt, source } = this.effectiveReset(lane, w);
    const tokenFraction = tokenCap > 0 ? used / tokenCap : 0;
    const requestFraction = requestCap > 0 ? w.requests / requestCap : 0;
    const exhausted = !!w.exhausted && now < resetAt;
    const fraction = exhausted ? Math.max(1, tokenFraction, requestFraction) : Math.max(tokenFraction, requestFraction);
    const capped = exhausted || (tokenCap > 0 && used >= tokenCap) || (requestCap > 0 && w.requests >= requestCap);
    const gw = this.file.gatewayCaps?.[lane];
    const gwReset = gw?.resetAt ? Date.parse(gw.resetAt) : NaN;
    // A snapshot whose provider reset has passed is stale evidence:
    // drop it whole rather than render yesterday's remaining.
    const providerReported: ProviderReportedLimits | null =
      gw && (gw.remainingTokens != null || gw.remainingRequests != null || gw.tokenCap != null || gw.requestCap != null) &&
      !(Number.isFinite(gwReset) && gwReset <= now)
        ? {
            remainingTokens: gw.remainingTokens ?? null,
            remainingRequests: gw.remainingRequests ?? null,
            tokenCap: gw.tokenCap ?? null,
            requestCap: gw.requestCap ?? null,
            resetAt: Number.isFinite(gwReset) ? new Date(gwReset).toISOString() : null,
            resetInMs: Number.isFinite(gwReset) ? Math.max(0, gwReset - now) : null,
            observedAt: gw.observedAt,
          }
        : null;
    return {
      lane,
      usedTokens: used,
      measuredTokens: measured,
      estimatedTokens: estimated,
      requests: w.requests,
      tokenCap,
      requestCap,
      remainingTokens: tokenCap > 0 ? Math.max(0, tokenCap - used) : Number.POSITIVE_INFINITY,
      fraction,
      capped,
      resetAt: new Date(resetAt).toISOString(),
      resetInMs: Math.max(0, resetAt - now),
      resetSource: source,
      capSource,
      providerReported,
      provisional: cfg.provisional && capSource !== "gateway",
      degradeAt: cfg.degradeAt,
      queueResetThresholdMs: cfg.queueResetThresholdMs,
    };
  }

  states(now = this.nowFn()): Record<Lane, LaneState> {
    return { leverage: this.state("leverage", now), volume: this.state("volume", now), local: this.state("local", now) };
  }

  /** Record one provider call's usage against its model's lane. */
  record(model: string, usage: { tokensIn: number; tokensOut: number; estimated: boolean }, now = this.nowFn()): Lane {
    const lane = laneForModel(model);
    // Unknown model / unreadable usage (W1-m): record nothing —
    // a phantom request must not cap a lane it never spent.
    if (typeof model !== "string" || !model || !usage || typeof usage !== "object") return lane;
    now = this.saneNowArg(now);
    this.rollover(lane, now);
    const w = this.file.lanes[lane];
    // Saturating adds (ROADMAP 509 residual): the old bitwise
    // coercion wrapped counts above 2^31 negative and the max(0, …)
    // guard erased the spend, so pacing under-counted exactly when
    // a window was most spent.
    if (usage.estimated) {
      w.estimatedTokensIn = addTokenCounts(w.estimatedTokensIn, usage.tokensIn);
      w.estimatedTokensOut = addTokenCounts(w.estimatedTokensOut, usage.tokensOut);
    } else {
      w.tokensIn = addTokenCounts(w.tokensIn, usage.tokensIn);
      w.tokensOut = addTokenCounts(w.tokensOut, usage.tokensOut);
    }
    w.requests = Math.min(w.requests + 1, Number.MAX_SAFE_INTEGER);
    w.updatedAt = now;
    this.save();
    return lane;
  }

  /**
   * Fold a provider rate-limit hint into the lane window (P5.6
   * ProviderError carries retryAfterMs/resetAt). A hint means the
   * provider said "window spent": the lane is exhausted until the
   * provider reset, whatever local arithmetic believed.
   */
  recordHint(modelOrLane: string, hints: { retryAfterMs?: number; resetAt?: string }, now = this.nowFn()): Lane {
    const lane = (LANES as readonly string[]).includes(modelOrLane) ? (modelOrLane as Lane) : laneForModel(modelOrLane);
    // Unknown model / unreadable hints (W1-m): exhaust nothing —
    // a garbage 429 must not cap the volume lane by default.
    if (typeof modelOrLane !== "string" || !modelOrLane || !hints || typeof hints !== "object") return lane;
    now = this.saneNowArg(now);
    let hintResetAt: unknown, hintRetryAfterMs: unknown;
    try { hintResetAt = hints.resetAt; hintRetryAfterMs = hints.retryAfterMs; } catch { return lane; }
    this.rollover(lane, now);
    const w = this.file.lanes[lane];
    let reset = typeof hintResetAt === "string" && hintResetAt ? Date.parse(hintResetAt) : NaN;
    // A reset already in the past (stale header) loses to a fresh
    // retry-after duration — the duration is relative to this 429.
    if ((!Number.isFinite(reset) || reset <= now) && typeof hintRetryAfterMs === "number" && Number.isFinite(hintRetryAfterMs)) reset = now + hintRetryAfterMs;
    if (Number.isFinite(reset) && reset > now && reset <= LANE_EPOCH_MAX_MS) {
      w.providerResetAt = Math.max(w.providerResetAt ?? 0, reset);
      w.exhausted = true;
      w.updatedAt = now;
      this.save();
    }
    return lane;
  }

  /**
   * Gateway-reported limits (probe headers) override provisional
   * caps; remaining/reset ride along as a labelled provider-reported
   * snapshot (ROADMAP 517). Partial headers merge over the previous
   * snapshot; malformed/negative/huge values are dropped, never
   * stored. Remaining never feeds ledger arithmetic.
   */
  recordGatewayCaps(
    lane: Lane,
    caps: { tokenCap?: number; requestCap?: number; remainingTokens?: number; remainingRequests?: number; resetAt?: string },
    now = this.nowFn(),
  ): void {
    // Hostile lane/caps (W1-m): "__proto__" must not pollute the
    // persisted snapshot; unreadable caps record nothing.
    if (!(LANES as readonly string[]).includes(lane) || !caps || typeof caps !== "object") return;
    now = this.saneNowArg(now);
    const clean: Omit<GatewayCaps, "observedAt"> = {};
    for (const k of ["tokenCap", "requestCap", "remainingTokens", "remainingRequests"] as const) {
      let raw: unknown;
      try { raw = caps[k]; } catch { continue; }
      const v = saneLimit(raw);
      if (v !== undefined) clean[k] = v;
    }
    let capsResetAt: unknown;
    try { capsResetAt = caps.resetAt; } catch { capsResetAt = undefined; }
    const reset = typeof capsResetAt === "string" && capsResetAt ? Date.parse(capsResetAt) : NaN;
    if (Number.isFinite(reset)) clean.resetAt = new Date(reset).toISOString();
    if (!Object.keys(clean).length) return;
    const prev = this.file.gatewayCaps?.[lane];
    this.file.gatewayCaps = {
      ...(this.file.gatewayCaps ?? {}),
      [lane]: { ...prev, ...clean, observedAt: new Date(now).toISOString() },
    };
    this.save();
  }
}

// ------------------------------------------------------------ shared seam

let shared: LaneLedger | null = null;

/** Process-wide ledger for CLI/agent paths (config-resolved windows). */
export function sharedLaneLedger(config?: { lanes?: Partial<Record<Lane, LaneConfigBlock>> }): LaneLedger {
  if (!shared) {
    const windows = laneWindowsFromConfig(config ?? {});
    let configured = new Set<Lane>();
    try { configured = new Set<Lane>(LANES.filter((l) => config?.lanes?.[l])); } catch { /* unreadable: provenance stays default */ }
    shared = new LaneLedger(laneLedgerPath(), windows, () => Date.now(), configured);
  }
  return shared;
}

/** Test hygiene: drop the shared ledger. */
export function resetSharedLaneLedger(): void {
  shared = null;
}

/**
 * Record one chat call into the lane ledger with the same accounting
 * recordChatUsage persists (provider usage wins; chars/4 estimates
 * labelled). Called beside recordChatUsage in agent.ts so every
 * provider call lands in a lane window.
 */
export function recordLaneFromChat(
  model: string,
  cloud: boolean,
  usage: { prompt_tokens?: number; completion_tokens?: number } | null,
  approxChars?: { in: number; out: number },
  ledger: LaneLedger = sharedLaneLedger(),
  rateLimit?: ProviderRateLimit,
): void {
  const tagged = tagModel(model, cloud);
  if (!tagged || !ledger || typeof ledger.record !== "function") return;
  // Hostile usage shapes (W1-m): string/NaN/negative/Infinity
  // counts are not measured spend — they fall to the estimate
  // path or record nothing, never a phantom request.
  const saneCount = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, Number.MAX_SAFE_INTEGER) : 0;
  let inn = 0, out = 0;
  try { inn = saneCount(usage?.prompt_tokens); out = saneCount(usage?.completion_tokens); } catch { inn = 0; out = 0; }
  let estimated = false;
  if (!inn && !out && approxChars && typeof approxChars === "object") {
    try {
      inn = estimateTokensFromChars(saneCount(approxChars.in));
      out = estimateTokensFromChars(saneCount(approxChars.out));
    } catch { inn = 0; out = 0; }
    estimated = inn > 0 || out > 0;
  }
  if (inn || out) ledger.record(tagged, { tokensIn: inn, tokensOut: out, estimated });
  // Chat-response headers refresh the provider-reported snapshot for
  // this model's lane (ROADMAP 517 residual — was probe-only). Cloud
  // only: local windows are RA's own. Snapshot stays beside the
  // ledger, never in its arithmetic; hostile values drop in
  // recordGatewayCaps. A healthy response never marks exhaustion —
  // only a 429 hint does (recordLaneHintFromError).
  if (cloud && rateLimit && typeof rateLimit === "object" && typeof ledger.recordGatewayCaps === "function") {
    ledger.recordGatewayCaps(laneForModel(tagged), rateLimit);
  }
}

/**
 * Fold a final provider failure's pacing hints into the ledger
 * (called beside markExhausted in agent.ts): a rate-limit
 * ProviderError carries retryAfterMs/resetAt (P5.6); the lane is
 * exhausted until that reset. Non-rate-limit errors record nothing.
 */
export function recordLaneHintFromError(err: unknown, model: string, ledger: LaneLedger = sharedLaneLedger(), now?: number): void {
  if (!ledger || typeof ledger.recordHint !== "function") return;
  const e = err as { name?: string; kind?: string; retryAfterMs?: number; resetAt?: string };
  let name: unknown, kind: unknown, retryAfterMs: unknown, resetAt: unknown;
  try { name = e?.name; kind = e?.kind; retryAfterMs = e?.retryAfterMs; resetAt = e?.resetAt; } catch { return; }
  if (name !== "ProviderError" || kind !== "rate-limit") return;
  if (retryAfterMs == null && !resetAt) return;
  ledger.recordHint(model, { retryAfterMs: retryAfterMs as number, resetAt: resetAt as string }, now);
}

/** Human duration for reset countdowns (Band + CLI share the shape). */
export function fmtResetIn(ms: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "now";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

/**
 * One-line provider-reported segment for status/usage/Band, or null
 * when no fresh snapshot exists (surface stays ledger-only). The
 * label is part of the string so no caller can render the numbers
 * unlabelled (ROADMAP 517).
 */
export function formatProviderReported(s: LaneState): string | null {
  let pr: ProviderReportedLimits | null;
  try { pr = s && typeof s === "object" ? s.providerReported : null; } catch { return null; }
  if (!pr || typeof pr !== "object") return null;
  // W1-m: observedAt echoed whole (10,041 chars proven) and hostile
  // numbers rendered "NaN tok left · resets in Infinityh NaNm".
  // Only finite numbers render; observedAt caps at 128 (ISO stamps
  // are ~24), truncation named, normal output byte-identical.
  const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const parts: string[] = [];
  if (finite(pr.remainingTokens)) parts.push(`${pr.remainingTokens.toLocaleString()} tok left`);
  if (finite(pr.remainingRequests)) parts.push(`${pr.remainingRequests.toLocaleString()} req left`);
  if (finite(pr.resetInMs)) parts.push(`resets in ${fmtResetIn(pr.resetInMs)}`);
  if (!parts.length) return null;
  const observed =
    typeof pr.observedAt === "string" && pr.observedAt
      ? ` (observed ${pr.observedAt.length <= 128 || (pr.observedAt.length <= 192 && /\[truncated in render: \d+ chars total\]$/.test(pr.observedAt)) ? pr.observedAt : `${pr.observedAt.slice(0, 128)}… [truncated in render: ${pr.observedAt.length} chars total]`})`
      : "";
  return `provider-reported: ${parts.join(" · ")}${observed}`;
}
