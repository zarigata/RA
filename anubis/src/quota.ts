// src/quota.ts — provider quota/rate-limit tracking (ra.77).
// When a provider answers with a quota-style error (429, "rate limit",
// "insufficient quota", billing), RA marks it exhausted for a cooldown and
// the capability router fails over to the next-best provider for the job.
// State persists in ~/.ra/quota.json (RA_QUOTA_PATH overrides, for tests).

import { providerKindOf } from "./provider-error.ts";
import { capRenderField, renderNum, renderOmitted, renderStr, safeEntries, safeGet, RENDER_ITEMS_MAX } from "./truncate.ts";

import { mkdirSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "../../ra/src/server/bounded-json.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_COOLDOWN_MS = 15 * 60_000;
/** W1-m residual (2026-12-21, PROVISIONAL): store read whole
 *  unbounded; a fifo quota.json blocked quotaHealth forever
 *  (timeout 124 proven). Oversize/non-regular = corrupt path. */
export const QUOTA_STORE_MAX_BYTES = 1024 * 1024;
/** Store entries cap (PROVISIONAL): 1 MiB of tiny entries is ~10k
 *  providers; real pools are dozens. Health/sort saturate here. */
export const QUOTA_ENTRIES_MAX = 4096;

const storePath = (): string => process.env.RA_QUOTA_PATH ?? join(homedir(), ".ra", "quota.json");

type Store = Record<string, { until: number; reason: string; hits: number }>;

function load(): Store {
  try {
    const bounded = readJsonFileBounded(storePath(), QUOTA_STORE_MAX_BYTES);
    if (bounded.ok && bounded.value && typeof bounded.value === "object" && !Array.isArray(bounded.value)) {
      // Null-prototype copy (W1-m): a "__proto__" provider key was
      // silently swallowed by prototype assignment on save, so that
      // provider could never be marked exhausted. Entries capped.
      const store: Store = Object.create(null);
      for (const [k, v] of safeEntries(bounded.value).slice(0, QUOTA_ENTRIES_MAX)) store[k] = v as Store[string];
      return store;
    }
  } catch { /* corrupt — start fresh */ }
  return Object.create(null);
}

const saveWarned = new Set<string>();

function save(store: Store): void {
  try {
    const p = storePath();
    // Save/load cap symmetry (2026-12-26): load bounds bytes
    // (QUOTA_STORE_MAX_BYTES) and entries (QUOTA_ENTRIES_MAX), but
    // save wrote unbounded — one mark past either cap made the next
    // load drop every mark (over-cap = corrupt/fresh; over-entries =
    // newest mark silently sliced off). Shed expired first, then
    // oldest-inserted, else refuse by name
    // with the prior file untouched.
    const now = Date.now();
    const untilOf = (k: string): number => {
      const u = safeGet(store[k], "until");
      return typeof u === "number" && Number.isFinite(u) ? u : 0;
    };
    let body = JSON.stringify(store);
    const over = (): boolean =>
      Buffer.byteLength(body, "utf-8") > QUOTA_STORE_MAX_BYTES
      || Object.keys(store).length > QUOTA_ENTRIES_MAX;
    if (over()) {
      for (const k of Object.keys(store)) if (untilOf(k) <= now) delete store[k];
      body = JSON.stringify(store);
    }
    if (over()) {
      // Chunked shed, oldest-inserted first (the just-added mark is
      // last and survives; earliest-expiry would shed it first when
      // its cooldown is shortest) so a full store does not
      // re-serialise per entry; never shed the last entry.
      const keys = Object.keys(store);
      let i = 0;
      while (over() && keys.length - i > 1) {
        const chunk = Math.max(1, Math.floor((keys.length - i) / 10));
        for (let n = 0; n < chunk && keys.length - i > 1; n++) delete store[keys[i++]!];
        body = JSON.stringify(store);
      }
      if (i > 0) console.warn(`quota: shed ${i} oldest mark(s) from ${p} to fit the ${QUOTA_STORE_MAX_BYTES}-byte / ${QUOTA_ENTRIES_MAX}-entry store caps — shed providers may be retried and re-marked.`);
    }
    if (Buffer.byteLength(body, "utf-8") > QUOTA_STORE_MAX_BYTES) {
      if (!saveWarned.has(p)) {
        if (saveWarned.size >= 128) saveWarned.clear();
        saveWarned.add(p);
        console.warn(`quota: store ${p} would serialise over the ${QUOTA_STORE_MAX_BYTES}-byte read cap — refusing to write an unloadable store, left untouched (fix: clear stale providers, then retry)`);
      }
      return;
    }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  } catch { /* best-effort */ }
}

/**
 * Quota-style failures: HTTP 429s and provider quota/billing messages.
 * Deliberately DISTINCT from auth errors (401/403, wrong key) — auth errors
 * never fail over; quota errors must.
 */
export function isQuotaError(e: unknown): boolean {
  // Typed errors win (P5.6): only rate-limit is quota; a typed auth
  // error whose body mentions "quota" must not fail over.
  const kind = providerKindOf(e);
  if (kind) return kind === "rate-limit";
  let msg = "";
  try { msg = e instanceof Error ? renderStr(e.message) : String(e); } catch { return false; }
  if (/\b429\b/.test(msg)) return true;
  return /quota|rate[ _-]?limit|too many requests|insufficient(?:\s+\w+)?\s*(?:credits?|balance|funds)?|billing|exceeded your|payment required|capacity/i.test(msg);
}

/** Derive the tracker key for a model or provider id. */
/** W1-m bounds (PROVISIONAL): provider keys cap at the render-field
 *  512; real provider ids are far under, normal keys byte-identical. */
export const QUOTA_KEY_MAX_CHARS = 512;
/** Minutes-left saturates at one year; cooldowns are minutes/hours. */
export const QUOTA_MINUTES_LEFT_MAX = 525_600;

const finiteOr = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

export function quotaKey(modelOrProvider: string): string {
  // provider-prefixed model → provider; bare → the model itself
  const id = renderStr(modelOrProvider);
  const slash = id.indexOf("/");
  return (slash > 0 ? id.slice(0, slash) : id).slice(0, QUOTA_KEY_MAX_CHARS);
}

/** Mark a provider exhausted until `until` (default: now + cooldown). */
export function markExhausted(provider: string, reason: string, until = Date.now() + DEFAULT_COOLDOWN_MS): void {
  const key = quotaKey(provider);
  const store = load();
  const prev = store[key];
  store[key] = {
    until: finiteOr(until, Date.now() + DEFAULT_COOLDOWN_MS),
    reason: renderStr(reason).slice(0, 160),
    hits: Math.min(renderNum(safeGet(prev, "hits")), 1_000_000) + 1,
  };
  save(store);
}

/** Exhaustion expiry timestamp, or null when healthy (expired entries drop). */
export function exhaustedUntil(provider: string, now = Date.now()): number | null {
  const at = finiteOr(now, Date.now());
  const entry = load()[quotaKey(provider)];
  const until = safeGet(entry, "until");
  if (typeof until !== "number" || !Number.isFinite(until)) return null;
  if (until <= at) {
    const store = load();
    delete store[quotaKey(provider)];
    save(store);
    return null;
  }
  return until;
}

export function isExhausted(provider: string, now = Date.now()): boolean {
  return exhaustedUntil(provider, now) !== null;
}

/** Clear one provider (a request succeeded again, or the user intervened). */
export function clearExhausted(provider: string): void {
  const store = load();
  delete store[quotaKey(provider)];
  save(store);
}

export interface QuotaHealth {
  provider: string;
  exhaustedUntil: number | null;
  minutesLeft: number;
  hits: number;
  reason: string;
}

/** Snapshot for /providers and `ra providers`. */
export function quotaHealth(now = Date.now()): QuotaHealth[] {
  const at = finiteOr(now, Date.now());
  const store = load();
  const out: QuotaHealth[] = [];
  for (const [provider, entry] of safeEntries(store)) {
    const until = safeGet(entry, "until");
    if (typeof until !== "number" || !Number.isFinite(until) || until <= at) continue;
    out.push({ provider: provider.slice(0, QUOTA_KEY_MAX_CHARS), exhaustedUntil: until, minutesLeft: Math.min(QUOTA_MINUTES_LEFT_MAX, Math.ceil((until - at) / 60_000)), hits: renderNum(safeGet(entry, "hits")), reason: renderStr(safeGet(entry, "reason")).slice(0, 160) });
  }
  return out.sort((a, b) => a.minutesLeft - b.minutesLeft);
}

export function formatQuota(now = Date.now()): string {
  const health = quotaHealth(now);
  if (!health.length) return "quota: all providers healthy";
  const lines = health.slice(0, RENDER_ITEMS_MAX).map((h) => `  ${capRenderField(h.provider)} exhausted — ${h.minutesLeft}m left (${h.hits}× ${capRenderField(h.reason, 60)})`);
  const omitted = renderOmitted(health.length, RENDER_ITEMS_MAX, "providers");
  return ["quota:", ...lines, ...(omitted ? [omitted] : [])].join("\n");
}
