// src/last-run.ts — persist latest full-dev result for /status and bash greps
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readJsonFileBounded, readTextFileHead } from "../../ra/src/server/bounded-json.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { roleDisplayName } from "./ui.ts";
import { BRAND } from "../../ra/src/brand.ts";

export interface StageTiming {
  stage: string;
  model: string;
  host: string;
  ms: number;
}

export interface LastRun {
  status?: "completed" | "failed";
  error?: string;
  verification?: { ok: boolean; lines: string[] };
  outputs?: Array<{ stage: string; model: string; content: string }>;
  task: string;
  stages: string[];
  models: string[];
  filesWritten: string[];
  hosts?: string[];
  ms?: number;
  /** horus intent tag for scripting / ra last --json */
  intent?: string;
  /** workdir where files were written */
  cwd?: string;
  /** per-stage model/host/ms for RA TUI audits */
  timings?: StageTiming[];
  at: number;
}

export function lastRunPath(): string {
  return join(homedir(), ".ra", "last-run.json");
}

export function saveLastRun(run: Omit<LastRun, "at">): LastRun {
  const full: LastRun = { ...run, at: Date.now() };
  mkdirSync(join(homedir(), ".ra"), { recursive: true });
  const p = lastRunPath();
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(full, null, 2), "utf-8");
  renameSync(tmp, p);
  return full;
}

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Shape-check a parsed last-run/history record (W2 sweep): a
 * truncated or hand-mangled record must degrade to "no run", never
 * crash the formatters (task.slice, stages.join, Date#toISOString
 * on an out-of-range `at` all throw on wrong shapes).
 */
export function isLastRunShape(v: unknown): v is LastRun {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.task === "string" &&
    isStringArray(r.stages) &&
    isStringArray(r.models) &&
    isStringArray(r.filesWritten) &&
    typeof r.at === "number" &&
    Number.isFinite(r.at) &&
    r.at > 0 &&
    r.at < 4_102_444_800_000 // 2100-01-01: Date#toISOString-safe
  );
}

/** Drop malformed optional fields (timings/outputs/hosts/ms) from a shape-valid run. */
export function normalizeLastRun(r: LastRun): LastRun {
  const out: LastRun = { ...r };
  if (out.timings !== undefined) {
    out.timings = Array.isArray(out.timings)
      ? out.timings.filter(
          (t) =>
            t && typeof t === "object" &&
            typeof t.stage === "string" && typeof t.model === "string" && typeof t.host === "string" &&
            typeof t.ms === "number" && Number.isFinite(t.ms),
        )
      : undefined;
  }
  if (out.outputs !== undefined) {
    out.outputs = Array.isArray(out.outputs)
      ? out.outputs.filter(
          (o) => o && typeof o === "object" && typeof o.stage === "string" && typeof o.model === "string" && typeof o.content === "string",
        )
      : undefined;
  }
  if (out.hosts !== undefined && !isStringArray(out.hosts)) out.hosts = undefined;
  if (out.ms !== undefined && !(typeof out.ms === "number" && Number.isFinite(out.ms))) out.ms = undefined;
  if (out.verification !== undefined) {
    const v = out.verification as { ok?: unknown; lines?: unknown };
    if (!v || typeof v !== "object" || typeof v.ok !== "boolean" || !isStringArray(v.lines)) out.verification = undefined;
  }
  return out;
}

let lastRunWarned = false;

/** W1-m residual (2026-12-21, PROVISIONAL): last-run.json and the
 *  /show artifact were read whole unbounded (preview only ever
 *  shows 4,000 chars). Oversize/non-regular = unusable, by name. */
export const LAST_RUN_MAX_BYTES = 4 * 1024 * 1024;
export const SHOW_HEAD_MAX_BYTES = 64 * 1024;

export function loadLastRun(): LastRun | null {
  const p = lastRunPath();
  const bounded = readJsonFileBounded(p, LAST_RUN_MAX_BYTES);
  if (!bounded.ok) {
    if (bounded.reason !== "missing" && !lastRunWarned) {
      lastRunWarned = true;
      console.warn(`${BRAND.proseName} last-run: ${p} refused (${bounded.reason}${bounded.size !== undefined ? `, ${bounded.size} bytes, cap ${LAST_RUN_MAX_BYTES}` : ""}) — ignoring it (run \`ra demo\` or a task to rewrite it).`);
    }
    return null;
  }
  try {
    const parsed: unknown = bounded.value;
    if (isLastRunShape(parsed)) return normalizeLastRun(parsed);
    if (!lastRunWarned) {
      lastRunWarned = true;
      console.warn(`${BRAND.proseName} last-run: ${p} has an unusable shape — ignoring it (run \`ra demo\` or a task to rewrite it).`);
    }
    return null;
  } catch {
    return null;
  }
}

export function formatLastRun(run: LastRun | null): string {
  if (!run) return `No previous ${BRAND.proseName} full-dev run.`;
  const when = new Date(run.at).toISOString();
  return [
    `last: ${when}`,
    `task: ${run.task.slice(0, 80)}`,
    `stages: ${run.stages.join(" → ")}`,
    `models: ${run.models.join(", ")}`,
    run.hosts?.length ? `hosts: ${run.hosts.join(", ")}` : null,
    run.intent ? `intent: ${run.intent}` : null,
    run.cwd ? `cwd: ${run.cwd}` : null,
    run.timings?.length ? `timings: ${formatTimings(run.timings)}` : null,
    `files: ${run.filesWritten.join(", ") || "(none)"}`,
    run.ms != null ? `elapsed: ${(run.ms / 1000).toFixed(1)}s` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatTimings(timings: StageTiming[]): string {
  return timings
    .map((t) => `${roleDisplayName(t.stage)}@${t.host}=${(t.ms / 1000).toFixed(1)}s`)
    .join(" → ");
}

/** Bash/TUI block for last-run stage timings */
export function formatRaTimings(run: LastRun | null): string {
  if (!run?.timings?.length) return `${BRAND.proseName} timings: no stage timings yet. Run a full-dev first.`;
  const lines = [
    `${BRAND.proseName} timings`,
    formatTimings(run.timings),
    ...run.timings.map(
      (t) => `  ${roleDisplayName(t.stage)}: ${t.model} @${t.host} ${t.ms}ms`,
    ),
    formatLaneLine(run),
    formatIntentLine(run),
    formatPreferLine(run),
  ];
  return lines.join("\n");
}

/** One-line summary for bash gates */
export function formatResultLine(run: LastRun): string {
  const ms = run.ms != null ? ` ms=${run.ms}` : "";
  const hosts = run.hosts?.length ? ` hosts=${run.hosts.join(",")}` : "";
  const intent = run.intent ? ` intent=${run.intent}` : "";
  const cwd = run.cwd ? ` cwd=${run.cwd}` : "";
  const n = run.timings?.length ? ` stages_n=${run.timings.length}` : "";
  return `RA RESULT status=${run.status ?? "unknown"} stages=${run.stages.join("→")} models=${run.models.join(",")} files=${run.filesWritten.join(",") || "none"}${hosts}${ms}${intent}${cwd}${n}`;
}

/** Compact post–full-dev snapshot for bash greps */
export function formatLaneLine(run: LastRun): string {
  const small = run.timings?.find((t) => t.stage === "thoth");
  const big = run.timings?.find((t) => t.stage === "ptah");
  const a = small ? `${roleDisplayName(small.stage)}@${small.host}` : "small@?";
  const b = big ? `${roleDisplayName(big.stage)}@${big.host}` : run.hosts?.includes("cloud") ? `${roleDisplayName("ptah")}@cloud` : "big@?";
  return `RA lane ${a} → ${b}`;
}

/** Bash/TUI one-liner for last-run intent */
export function formatIntentLine(run: LastRun | null): string {
  if (!run?.intent) return "RA intent: no full-dev yet. Try ra demo or /quick.";
  return `RA intent ${run.intent}`;
}

/** Prefer line from actual last-run hosts (falls back to policy defaults) */
export function formatPreferLine(run: LastRun | null): string {
  const small = run?.timings?.find((t) => t.stage === "thoth");
  const big = run?.timings?.find((t) => t.host === "cloud");
  const a = small
    ? `small@${small.host}`
    : run?.hosts?.find((h) => h !== "cloud")
    ? `small@${run.hosts.find((h) => h !== "cloud")}`
    : "small@local";
  const b = big ? `big@${big.host}` : run?.hosts?.includes("cloud") ? "big@cloud" : "big@cloud";
  return `RA prefer ${a} → ${b}`;
}

export function formatRaSummary(run: LastRun | null): string {
  if (!run) return `${BRAND.proseName} summary: no full-dev yet. Try ra demo or /quick.`;
  return [
    `${BRAND.proseName} summary`,
    formatLastRun(run),
    formatResultLine(run),
    formatLaneLine(run),
    run.timings?.length ? `lane: ${formatTimings(run.timings)}` : null,
    formatPreferLine(run),
    run.ms != null ? `elapsed: ${(run.ms / 1000).toFixed(1)}s` : null,
    "again: ra again --quick --verify",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Print last artifact for bash/TUI `/show` */
export function formatShow(run: LastRun | null, which = 0): string {
  if (!run?.filesWritten.length) return `${BRAND.proseName} show: no files from last full-dev.`;
  const path = run.filesWritten[which] ?? run.filesWritten[0]!;
  const head = readTextFileHead(path, SHOW_HEAD_MAX_BYTES);
  if (!head.ok) return `${BRAND.proseName} show: ${head.reason === "missing" ? "missing" : "not a readable file"} ${path}`;
  const body = head.text;
  const preview = body.length > 4000 || head.truncated ? body.slice(0, 4000) + "\n…(truncated)" : body;
  const footer = [
    formatLaneLine(run),
    formatIntentLine(run),
    formatPreferLine(run),
    run.ms != null ? `elapsed: ${(run.ms / 1000).toFixed(1)}s` : null,
  ]
    .filter(Boolean)
    .join("\n");
  return `${BRAND.proseName} show ${path}\n──\n${preview}\n──\n${footer}`;
}

/** List last full-dev artifacts for bash/TUI `/files` */
export function formatRaFiles(run: LastRun | null): string {
  if (!run?.filesWritten.length) {
    return `${BRAND.proseName} files: no files from last full-dev. Try ra demo or /quick.`;
  }
  return [
    `${BRAND.proseName} files`,
    ...run.filesWritten.map((f) => `  ${f}`),
    formatLaneLine(run),
    formatIntentLine(run),
    formatPreferLine(run),
    run.ms != null ? `elapsed: ${(run.ms / 1000).toFixed(1)}s` : null,
  ]
    .filter(Boolean)
    .join("\n");
}
