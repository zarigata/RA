// src/latency.ts — rolling per-host latency cache (ra.76).
// ~/.ra/latency.json keeps the last 6 samples per host; feeds status output
// and the balanced router's degraded-local heuristic. Probe ORDER is a
// product contract (.251 first) and is intentionally never changed here.

import { mkdirSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "../../ra/src/server/bounded-json.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const WINDOW = 6;
/** W1-m residual (2026-12-21, PROVISIONAL): store read whole
 *  unbounded (60 MB fixture: 2.0 s / 396 MB RSS; fifo blocked).
 *  Oversize/non-regular = corrupt-cache path: start fresh. */
export const LATENCY_STORE_MAX_BYTES = 1024 * 1024;
/** W1-m entry bounds (2026-12-24, PROVISIONAL): the store file and the
 *  direct args are untrusted. A null/scalar store, non-array samples,
 *  junk sample values, and prototype host names raw-threw or produced
 *  negative/Infinity medians. Sanitize on load (self-healing on save):
 *  sane host tags only, last WINDOW finite positive samples per host,
 *  each clamped to a 1h ceiling so medians/formats stay finite. */
const MAX_HOST_CHARS = 64;
const MAX_HOSTS = 64;
const MAX_SCAN = 4096;
const MAX_SAMPLE_MS = 3_600_000;
const path = (): string | null => {
  const env = process.env.RA_LATENCY_PATH;
  if (env === undefined) return join(homedir(), ".ra", "latency.json");
  return typeof env === "string" && env.length > 0 && !env.includes("\0") ? env : null;
};

type Store = Record<string, number[]>;

function saneHost(host: unknown): host is string {
  return typeof host === "string" && host.length > 0 && host.length <= MAX_HOST_CHARS
    && host !== "__proto__" && host !== "constructor" && host !== "prototype"
    && !/[\u0000-\u001f\u007f]/.test(host);
}

function saneSamples(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const v of value.slice(-MAX_SCAN)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      out.push(Math.min(MAX_SAMPLE_MS, Math.max(1, Math.round(v))));
    }
  }
  return out.slice(-WINDOW);
}

function load(): Store {
  try {
    const p = path();
    if (p === null) return {};
    const bounded = readJsonFileBounded(p, LATENCY_STORE_MAX_BYTES);
    if (bounded.ok && bounded.value !== null && typeof bounded.value === "object" && !Array.isArray(bounded.value)) {
      const raw = bounded.value as Record<string, unknown>;
      const store: Store = {};
      // Known lane tags first: junk hosts must never evict them at the cap.
      for (const host of ["251", "local", "lan", "cloud", "down"]) {
        if (Object.hasOwn(raw, host)) {
          const clean = saneSamples(raw[host]);
          if (clean.length) store[host] = clean;
        }
      }
      let scanned = 0;
      for (const [host, samples] of Object.entries(raw)) {
        if (++scanned > MAX_SCAN || Object.keys(store).length >= MAX_HOSTS) break;
        if (!saneHost(host) || Object.hasOwn(store, host)) continue;
        const clean = saneSamples(samples);
        if (clean.length) store[host] = clean;
      }
      return store;
    }
  } catch { /* corrupt cache — start fresh */ }
  return {};
}

function save(store: Store): void {
  try {
    const p = path();
    if (p === null) return;
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(store));
  } catch { /* best-effort cache */ }
}

/** Record one sample (host tag: "251" | "local" | "lan" | "cloud"). */
export function recordLatency(host: string, ms: number, ok = true): void {
  if (!saneHost(host) || typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return;
  const store = load();
  if (ok) {
    const sample = Math.min(MAX_SAMPLE_MS, Math.max(1, Math.round(ms)));
    store[host] = [...(store[host] ?? []), sample].slice(-WINDOW);
  } else if (store[host]) {
    store[host] = store[host].slice(-WINDOW); // failures don't poison latency
  }
  save(store);
}

/** Median latency for a host in ms, or null when no samples. */
export function latencyFor(host: string): number | null {
  if (!saneHost(host)) return null;
  const samples = (load()[host] ?? []).slice().sort((a, b) => a - b);
  if (!samples.length) return null;
  const mid = Math.floor(samples.length / 2);
  return samples.length % 2 ? samples[mid] : Math.round((samples[mid - 1] + samples[mid]) / 2);
}

/** True when the small/local lane is slow enough to prefer escalation.
 *  Considers the best (lowest-median) local host — a fast localhost keeps
 *  the lane healthy even when .251 is struggling. */
export function isLocalDegraded(thresholdMs = 20_000): boolean {
  const threshold = typeof thresholdMs === "number" && Number.isFinite(thresholdMs) && thresholdMs > 0
    ? thresholdMs : 20_000;
  const medians = [latencyFor("251"), latencyFor("local"), latencyFor("lan")].filter((m): m is number => m !== null);
  if (!medians.length) return false;
  return Math.min(...medians) >= threshold;
}

/** One status line for /status and `ra lane`. */
export function formatLatency(): string {
  const hosts = ["251", "local", "cloud"];
  const parts = hosts
    .map((h) => {
      const ms = latencyFor(h);
      return ms === null ? null : `${h} ${ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`}`;
    })
    .filter((x): x is string => x !== null);
  return parts.length ? `latency: ${parts.join(" · ")}` : "latency: no samples yet";
}
