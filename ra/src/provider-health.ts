// provider-health.ts — persisted provider health (P7 M5, §10).
//
// Probe results are recorded with timestamps to
// ~/.ra/provider-health.jsonl (append-only) so health is registry
// evidence, not probe-time folklore. Reads fold to the latest record
// per provider/model and label stale records (default >24h) — stale
// health is shown as stale, never as current. Sources: `ra provider
// probe` (this module's writer), bench evidence (capability
// registry), manual records (tests).

import { BRAND } from "./brand.ts";
import { appendFileSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { readTextFileTail } from "./server/bounded-json.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface ProviderHealthRecord {
  provider: string;
  model?: string;
  /** ISO timestamp of the observation. */
  at: string;
  ok: boolean;
  latencyMs?: number;
  /** Typed provider-error kind when !ok (anubis/src/provider-error.ts). */
  errorKind?: string;
  source: "probe" | "bench" | "manual";
  detail?: string;
}

export interface ProviderHealthRow extends ProviderHealthRecord {
  ageMs: number;
  stale: boolean;
}

export function providerHealthPath(): string {
  const env = process.env.RA_PROVIDER_HEALTH_PATH;
  return env ? env : join(homedir(), ".ra", "provider-health.jsonl");
}

// W1-m entry bounds (PROVISIONAL, 2026-12-24): hostile records threw
// (circular), polluted the store (null/getter -> "null"/"{}" lines),
// or persisted 200k-char ids/details and NaN latency; hostile store
// rows kept numeric model/source/detail for downstream sort/render;
// null/getter/NaN latest opts threw or yielded NaN age labelled
// fresh. Sanitize at every entry: ids cap 512, detail 2,048 (render
// caps), unknown source downgrades to "manual" (never probe/bench
// evidence), invalid core (provider/at/ok) is dropped, never
// written. Normal records serialize byte-identically (field order
// preserved from the probe caller).
const MAX_ID_CHARS = 512;
const MAX_DETAIL_CHARS = 2_048;
function safeGet(obj: unknown, key: string): unknown {
  try {
    return obj !== null && (typeof obj === "object" || typeof obj === "function")
      ? (obj as Record<string, unknown>)[key]
      : undefined;
  } catch { return undefined; }
}
function cleanText(value: unknown, cap: number): string | undefined {
  return typeof value === "string" && value ? value.slice(0, cap) : undefined;
}
function sanitizeRecord(input: unknown): ProviderHealthRecord | null {
  const provider = cleanText(safeGet(input, "provider"), MAX_ID_CHARS);
  const at = safeGet(input, "at");
  const ok = safeGet(input, "ok");
  if (!provider || typeof at !== "string" || at.length > 128
    || !Number.isFinite(Date.parse(at)) || typeof ok !== "boolean") return null;
  const model = cleanText(safeGet(input, "model"), MAX_ID_CHARS);
  const latency = safeGet(input, "latencyMs");
  const source = safeGet(input, "source");
  const errorKind = cleanText(safeGet(input, "errorKind"), MAX_ID_CHARS);
  const detail = cleanText(safeGet(input, "detail"), MAX_DETAIL_CHARS);
  return {
    provider,
    ...(model ? { model } : {}),
    at,
    ok,
    ...(typeof latency === "number" && Number.isFinite(latency) && latency >= 0
      ? { latencyMs: Math.min(latency, Number.MAX_SAFE_INTEGER) } : {}),
    source: source === "probe" || source === "bench" ? source : "manual",
    ...(errorKind ? { errorKind } : {}),
    ...(detail ? { detail } : {}),
  };
}

/** Append-store compaction cap (2026-12-26, PROVISIONAL): readers
 *  only fold the newest PROVIDER_HEALTH_READ_CAP_BYTES tail, so an
 *  append-only store past this size is pure invisible disk growth
 *  (skills-usage/routing-journal already rotate; this store and
 *  hooks-audit did not). Over cap, the next record rewrites the
 *  store to latest-per-provider/model — exactly what readers fold
 *  to — plus itself, atomically; any failure falls back to the
 *  plain append so a record is never lost to compaction. */
export const PROVIDER_HEALTH_COMPACT_BYTES = 2 * 1024 * 1024;

export function recordProviderHealth(record: ProviderHealthRecord, path: string = providerHealthPath()): ProviderHealthRecord {
  const clean = sanitizeRecord(record);
  if (!clean || typeof path !== "string" || !path) {
    return clean ?? { provider: "", at: new Date(0).toISOString(), ok: false, source: "manual" };
  }
  mkdirSync(dirname(path), { recursive: true });
  try {
    if (statSync(path).size > PROVIDER_HEALTH_COMPACT_BYTES) {
      const latest = new Map<string, ProviderHealthRecord>();
      for (const rec of readProviderHealthRecords(path)) {
        latest.set(`${rec.provider}\n${rec.model ?? ""}`, rec);
      }
      latest.set(`${clean.provider}\n${clean.model ?? ""}`, clean);
      const tmp = `${path}.tmp-${process.pid}`;
      writeFileSync(tmp, [...latest.values()].map((r) => JSON.stringify(r)).join("\n") + "\n", "utf-8");
      renameSync(tmp, path);
      console.warn(`${BRAND.proseName} provider health: compacted ${path} to latest record per provider/model (${latest.size} kept) — store exceeded the ${PROVIDER_HEALTH_COMPACT_BYTES}-byte compaction cap.`);
      return clean;
    }
  } catch { /* compaction is housekeeping; plain append below */ }
  appendFileSync(path, `${JSON.stringify(clean)}\n`, "utf-8");
  return clean;
}

/** Oversized-store guard: only the tail is read (latest records win). */
export const PROVIDER_HEALTH_READ_CAP_BYTES = 1024 * 1024;

export function readProviderHealthRecords(path: string = providerHealthPath()): ProviderHealthRecord[] {
  if (typeof path !== "string" || !path) return [];
  // Already tail-capped (1 MiB); W1-m makes it fifo-safe via the
  // shared stat-first helper (a fifo previously blocked the read).
  const bounded = readTextFileTail(path, PROVIDER_HEALTH_READ_CAP_BYTES);
  if (!bounded.ok) {
    if (bounded.reason !== "missing") console.warn(`${BRAND.proseName} provider health: cannot read ${path} (not a readable regular file) — treating health as unrecorded.`);
    return [];
  }
  const text = bounded.text;
  const out: ProviderHealthRecord[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      // Shape-filter (W2) + W1-m sanitize: hostile field types/caps
      // never reach latestProviderHealth's sort/Date math downstream.
      const rec = sanitizeRecord(JSON.parse(line));
      if (rec) out.push(rec);
    } catch {
      continue; // corrupt lines skipped, never fatal
    }
  }
  return out;
}

/** Latest record per provider(+model), with staleness labelled. */
export function latestProviderHealth(
  path: string = providerHealthPath(),
  opts: { now?: number; staleAfterMs?: number } = {},
): ProviderHealthRow[] {
  const rawNow = safeGet(opts, "now");
  const now = typeof rawNow === "number" && Number.isFinite(rawNow) ? rawNow : Date.now();
  const rawStale = safeGet(opts, "staleAfterMs");
  const staleAfterMs = typeof rawStale === "number" && Number.isFinite(rawStale) && rawStale >= 0
    ? rawStale : 24 * 60 * 60 * 1000;
  const latest = new Map<string, ProviderHealthRecord>();
  for (const rec of readProviderHealthRecords(path)) {
    latest.set(`${rec.provider}\n${rec.model ?? ""}`, rec);
  }
  return [...latest.values()]
    .map((rec) => {
      const ageMs = Math.max(0, now - Date.parse(rec.at));
      return { ...rec, ageMs, stale: ageMs > staleAfterMs };
    })
    .sort((a, b) => a.provider.localeCompare(b.provider) || (a.model ?? "").localeCompare(b.model ?? ""));
}

/** W1-m render bounds (PROVISIONAL, 2026-12-22): rows echoed
 *  provider/model/errorKind/source/detail whole and rows were
 *  uncapped, so one hostile store record rendered 400,111 chars
 *  and 10,000 normal rows 328,964. Identifier cap 512 / prose
 *  cap 2,048 / row cap 1,000 mirror prior render slices;
 *  truncation/omission named, normal output byte-identical,
 *  already-marked text un-re-truncated, stored records untouched. */
export const PROVIDER_HEALTH_RENDER_ID_MAX_CHARS = 512;
export const PROVIDER_HEALTH_RENDER_DETAIL_MAX_CHARS = 2_048;
export const PROVIDER_HEALTH_RENDER_ROWS_MAX = 1_000;
const PROVIDER_HEALTH_RENDER_TRUNCATED_RE = /… \[[^\]]*truncated[^\]]*\]$/;
function boundHealthText(text: unknown, cap: number, what: string): string {
  if (typeof text !== "string") {
    try { text = String(text ?? ""); } catch { text = ""; }
  }
  text = text as string;
  if (text.length <= cap) return text;
  if (text.length <= cap + 128 && PROVIDER_HEALTH_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, cap)}… [${what} truncated in provider-health render: ${text.length} chars exceeds the ${cap}-char cap]`;
}

export function formatProviderHealth(rows: ProviderHealthRow[]): string {
  // W1-m: hostile rows threw (null) / echoed latencyMs whole
  // (100,104 chars proven); filter non-objects, numeric-guard.
  const valid: unknown[] = [];
  if (Array.isArray(rows)) {
    for (let i = 0; i < rows.length; i++) {
      const r = safeGet(rows, String(i));
      if (!!r && typeof r === "object") valid.push(r);
    }
  }
  if (!valid.length) return "provider health: no probe records yet (run `ra provider probe <name>`)";
  const lines = ["provider health (latest probe per provider/model; stale = older than 24h):"];
  const shown = valid.slice(0, PROVIDER_HEALTH_RENDER_ROWS_MAX);
  for (const r of shown) {
    const rawAge = safeGet(r, "ageMs");
    const ageMs = typeof rawAge === "number" && Number.isFinite(rawAge) ? rawAge : 0;
    const age = ageMs < 3600_000 ? `${Math.round(ageMs / 60_000)}m` : `${(ageMs / 3600_000).toFixed(1)}h`;
    const model = safeGet(r, "model");
    const errorKind = safeGet(r, "errorKind");
    const latencyMs = safeGet(r, "latencyMs");
    const detail = safeGet(r, "detail");
    lines.push(
      `  ${boundHealthText(safeGet(r, "provider"), PROVIDER_HEALTH_RENDER_ID_MAX_CHARS, "provider")}${model ? `/${boundHealthText(model, PROVIDER_HEALTH_RENDER_ID_MAX_CHARS, "model")}` : ""}: ${safeGet(r, "ok") ? "OK" : `DOWN${errorKind ? ` (${boundHealthText(errorKind, PROVIDER_HEALTH_RENDER_ID_MAX_CHARS, "error kind")})` : ""}`} · ${age} ago${safeGet(r, "stale") ? " · STALE" : ""}${typeof latencyMs === "number" && Number.isFinite(latencyMs) ? ` · ${latencyMs}ms` : ""} · via ${boundHealthText(safeGet(r, "source"), PROVIDER_HEALTH_RENDER_ID_MAX_CHARS, "source")}${detail ? ` — ${boundHealthText(detail, PROVIDER_HEALTH_RENDER_DETAIL_MAX_CHARS, "detail")}` : ""}`,
    );
  }
  if (valid.length > shown.length) lines.push(`Showing ${shown.length} of ${valid.length} provider-health rows (${valid.length - shown.length} more omitted in provider-health render: exceeds the ${PROVIDER_HEALTH_RENDER_ROWS_MAX}-row cap).`);
  return lines.join("\n");
}
