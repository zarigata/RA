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
import { appendFileSync, mkdirSync } from "node:fs";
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
  return process.env.RA_PROVIDER_HEALTH_PATH ?? join(homedir(), ".ra", "provider-health.jsonl");
}

export function recordProviderHealth(record: ProviderHealthRecord, path: string = providerHealthPath()): ProviderHealthRecord {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`, "utf-8");
  return record;
}

/** Oversized-store guard: only the tail is read (latest records win). */
export const PROVIDER_HEALTH_READ_CAP_BYTES = 1024 * 1024;

export function readProviderHealthRecords(path: string = providerHealthPath()): ProviderHealthRecord[] {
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
      const rec = JSON.parse(line) as ProviderHealthRecord;
      // Shape-filter (W2): a record without provider/at would crash
      // latestProviderHealth's sort/Date math downstream.
      if (!rec || typeof rec.provider !== "string" || !rec.provider || typeof rec.at !== "string" || !Number.isFinite(Date.parse(rec.at)) || typeof rec.ok !== "boolean") continue;
      out.push(rec);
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
  const now = opts.now ?? Date.now();
  const staleAfterMs = opts.staleAfterMs ?? 24 * 60 * 60 * 1000;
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
function boundHealthText(text: string, cap: number, what: string): string {
  if (typeof text !== "string") text = String(text ?? "");
  if (text.length <= cap) return text;
  if (text.length <= cap + 128 && PROVIDER_HEALTH_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, cap)}… [${what} truncated in provider-health render: ${text.length} chars exceeds the ${cap}-char cap]`;
}

export function formatProviderHealth(rows: ProviderHealthRow[]): string {
  // W1-m: hostile rows threw (null) / echoed latencyMs whole
  // (100,104 chars proven); filter non-objects, numeric-guard.
  const valid = (Array.isArray(rows) ? rows : []).filter((r) => !!r && typeof r === "object");
  if (!valid.length) return "provider health: no probe records yet (run `ra provider probe <name>`)";
  const lines = ["provider health (latest probe per provider/model; stale = older than 24h):"];
  const shown = valid.slice(0, PROVIDER_HEALTH_RENDER_ROWS_MAX);
  for (const r of shown) {
    const ageMs = typeof r.ageMs === "number" && Number.isFinite(r.ageMs) ? r.ageMs : 0;
    const age = ageMs < 3600_000 ? `${Math.round(ageMs / 60_000)}m` : `${(ageMs / 3600_000).toFixed(1)}h`;
    lines.push(
      `  ${boundHealthText(r.provider, PROVIDER_HEALTH_RENDER_ID_MAX_CHARS, "provider")}${r.model ? `/${boundHealthText(r.model, PROVIDER_HEALTH_RENDER_ID_MAX_CHARS, "model")}` : ""}: ${r.ok ? "OK" : `DOWN${r.errorKind ? ` (${boundHealthText(r.errorKind, PROVIDER_HEALTH_RENDER_ID_MAX_CHARS, "error kind")})` : ""}`} · ${age} ago${r.stale ? " · STALE" : ""}${typeof r.latencyMs === "number" && Number.isFinite(r.latencyMs) ? ` · ${r.latencyMs}ms` : ""} · via ${boundHealthText(r.source, PROVIDER_HEALTH_RENDER_ID_MAX_CHARS, "source")}${r.detail ? ` — ${boundHealthText(r.detail, PROVIDER_HEALTH_RENDER_DETAIL_MAX_CHARS, "detail")}` : ""}`,
    );
  }
  if (valid.length > shown.length) lines.push(`Showing ${shown.length} of ${valid.length} provider-health rows (${valid.length - shown.length} more omitted in provider-health render: exceeds the ${PROVIDER_HEALTH_RENDER_ROWS_MAX}-row cap).`);
  return lines.join("\n");
}
