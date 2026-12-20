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

export function formatProviderHealth(rows: ProviderHealthRow[]): string {
  if (!rows.length) return "provider health: no probe records yet (run `ra provider probe <name>`)";
  const lines = ["provider health (latest probe per provider/model; stale = older than 24h):"];
  for (const r of rows) {
    const age = r.ageMs < 3600_000 ? `${Math.round(r.ageMs / 60_000)}m` : `${(r.ageMs / 3600_000).toFixed(1)}h`;
    lines.push(
      `  ${r.provider}${r.model ? `/${r.model}` : ""}: ${r.ok ? "OK" : `DOWN${r.errorKind ? ` (${r.errorKind})` : ""}`} · ${age} ago${r.stale ? " · STALE" : ""}${r.latencyMs != null ? ` · ${r.latencyMs}ms` : ""} · via ${r.source}${r.detail ? ` — ${r.detail}` : ""}`,
    );
  }
  return lines.join("\n");
}
