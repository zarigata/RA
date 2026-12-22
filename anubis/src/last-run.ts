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

/** Render bounds (W1-m residual, 2026-12-22; PROVISIONAL): the
 *  last-run/history formatters echoed stages/models/files/hosts/
 *  intent/cwd/timings whole with uncapped rows — a shape-valid
 *  4 MiB last-run.json (or direct caller) rendered unbounded
 *  (proven: 10K-char fields x 100 rows -> formatLastRun
 *  6,022,381 chars, formatHistory 60,218,103; hostile shapes
 *  threw). Fields cap at 512, lists at 100 items, truncation/
 *  omission named, normal output byte-identical. */
export const LAST_RUN_RENDER_FIELD_MAX_CHARS = 512;
export const LAST_RUN_RENDER_ITEMS_MAX = 100;

const renderStr = (v: unknown): string => (typeof v === "string" ? v : "");
const renderArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const renderMs = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

export function capLastRunField(v: unknown, max = LAST_RUN_RENDER_FIELD_MAX_CHARS): string {
  const text = renderStr(v);
  if (text.length <= max) return text;
  if (/\[truncated in last-run render: \d+ chars total\]$/.test(text)) return text;
  return `${text.slice(0, max)}… [truncated in last-run render: ${text.length} chars total]`;
}

export function capLastRunList(
  v: unknown,
  sep: string,
  maxItems = LAST_RUN_RENDER_ITEMS_MAX,
  maxField = LAST_RUN_RENDER_FIELD_MAX_CHARS,
): string {
  const items = renderArr(v);
  const shown = items.slice(0, maxItems).map((x) => capLastRunField(x, maxField));
  const joined = shown.join(sep);
  if (items.length <= maxItems) return joined;
  return `${joined}${joined ? sep : ""}… [+${items.length - maxItems} more omitted in last-run render]`;
}

function renderWhen(at: unknown): string {
  const d = typeof at === "number" && Number.isFinite(at) ? new Date(at) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : "unknown";
}

function capTaskPreview(v: unknown, max: number): string {
  const text = renderStr(v);
  if (text.length <= max) return text;
  return `${text.slice(0, max)}… [task truncated in last-run render: ${text.length} chars total]`;
}

const timingsOf = (run: LastRun | null): StageTiming[] =>
  renderArr(run?.timings).filter(
    (t): t is StageTiming => !!t && typeof t === "object",
  ) as StageTiming[];
const hostsOf = (run: LastRun | null): unknown[] => renderArr(run?.hosts);
const elapsed = (run: LastRun | null): string | null => {
  const ms = renderMs(run?.ms);
  return ms != null ? `elapsed: ${(ms / 1000).toFixed(1)}s` : null;
};

export function formatLastRun(run: LastRun | null): string {
  if (!run || typeof run !== "object") return `No previous ${BRAND.proseName} full-dev run.`;
  const hosts = hostsOf(run);
  const timings = timingsOf(run);
  return [
    `last: ${renderWhen(run.at)}`,
    `task: ${capTaskPreview(run.task, 80)}`,
    `stages: ${capLastRunList(run.stages, " → ")}`,
    `models: ${capLastRunList(run.models, ", ")}`,
    hosts.length ? `hosts: ${capLastRunList(hosts, ", ")}` : null,
    run.intent ? `intent: ${capLastRunField(run.intent)}` : null,
    run.cwd ? `cwd: ${capLastRunField(run.cwd)}` : null,
    timings.length ? `timings: ${formatTimings(timings)}` : null,
    `files: ${capLastRunList(run.filesWritten, ", ") || "(none)"}`,
    elapsed(run),
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatTimings(timings: StageTiming[]): string {
  const rows = renderArr(timings).filter((t) => !!t && typeof t === "object") as StageTiming[];
  const shown = rows.slice(0, LAST_RUN_RENDER_ITEMS_MAX).map((t) => {
    const ms = renderMs(t.ms) ?? 0;
    return `${capLastRunField(roleDisplayName(capLastRunField(t.stage)))}@${capLastRunField(t.host)}=${(ms / 1000).toFixed(1)}s`;
  });
  if (rows.length > LAST_RUN_RENDER_ITEMS_MAX)
    shown.push(`… [+${rows.length - LAST_RUN_RENDER_ITEMS_MAX} more omitted in last-run render]`);
  return shown.join(" → ");
}

/** Bash/TUI block for last-run stage timings */
export function formatRaTimings(run: LastRun | null): string {
  const timings = timingsOf(run);
  if (!timings.length) return `${BRAND.proseName} timings: no stage timings yet. Run a full-dev first.`;
  const lines = [
    `${BRAND.proseName} timings`,
    formatTimings(timings),
    ...timings.slice(0, LAST_RUN_RENDER_ITEMS_MAX).map(
      (t) => `  ${capLastRunField(roleDisplayName(capLastRunField(t.stage)))}: ${capLastRunField(t.model)} @${capLastRunField(t.host)} ${renderMs(t.ms) ?? 0}ms`,
    ),
    ...(timings.length > LAST_RUN_RENDER_ITEMS_MAX
      ? [`  … [+${timings.length - LAST_RUN_RENDER_ITEMS_MAX} more omitted in last-run render]`]
      : []),
    formatLaneLine(run!),
    formatIntentLine(run),
    formatPreferLine(run),
  ];
  return lines.join("\n");
}

/** One-line summary for bash gates */
export function formatResultLine(run: LastRun): string {
  const r = (run && typeof run === "object" ? run : {}) as LastRun;
  const ms = renderMs(r.ms);
  const hosts = hostsOf(r);
  const timings = timingsOf(r);
  const msPart = ms != null ? ` ms=${ms}` : "";
  const hostsPart = hosts.length ? ` hosts=${capLastRunList(hosts, ",")}` : "";
  const intent = r.intent ? ` intent=${capLastRunField(r.intent)}` : "";
  const cwd = r.cwd ? ` cwd=${capLastRunField(r.cwd)}` : "";
  const n = timings.length ? ` stages_n=${timings.length}` : "";
  const status = r.status ? capLastRunField(r.status, 128) : "unknown";
  return `RA RESULT status=${status} stages=${capLastRunList(r.stages, "→")} models=${capLastRunList(r.models, ",")} files=${capLastRunList(r.filesWritten, ",") || "none"}${hostsPart}${msPart}${intent}${cwd}${n}`;
}

/** Compact post–full-dev snapshot for bash greps */
export function formatLaneLine(run: LastRun): string {
  const timings = timingsOf(run);
  const small = timings.find((t) => t.stage === "thoth");
  const big = timings.find((t) => t.stage === "ptah");
  const a = small ? `${capLastRunField(roleDisplayName(capLastRunField(small.stage)))}@${capLastRunField(small.host)}` : "small@?";
  const b = big ? `${capLastRunField(roleDisplayName(capLastRunField(big.stage)))}@${capLastRunField(big.host)}` : hostsOf(run).includes("cloud") ? `${roleDisplayName("ptah")}@cloud` : "big@?";
  return `RA lane ${a} → ${b}`;
}

/** Bash/TUI one-liner for last-run intent */
export function formatIntentLine(run: LastRun | null): string {
  if (!run?.intent) return "RA intent: no full-dev yet. Try ra demo or /quick.";
  return `RA intent ${capLastRunField(run.intent)}`;
}

/** Prefer line from actual last-run hosts (falls back to policy defaults) */
export function formatPreferLine(run: LastRun | null): string {
  const timings = timingsOf(run);
  const hosts = hostsOf(run);
  const small = timings.find((t) => t.stage === "thoth");
  const big = timings.find((t) => t.host === "cloud");
  const otherHost = hosts.find((h) => h !== "cloud");
  const a = small
    ? `small@${capLastRunField(small.host)}`
    : otherHost !== undefined
    ? `small@${capLastRunField(otherHost)}`
    : "small@local";
  const b = big ? `big@${capLastRunField(big.host)}` : "big@cloud";
  return `RA prefer ${a} → ${b}`;
}

export function formatRaSummary(run: LastRun | null): string {
  if (!run || typeof run !== "object") return `${BRAND.proseName} summary: no full-dev yet. Try ra demo or /quick.`;
  const timings = timingsOf(run);
  return [
    `${BRAND.proseName} summary`,
    formatLastRun(run),
    formatResultLine(run),
    formatLaneLine(run),
    timings.length ? `lane: ${formatTimings(timings)}` : null,
    formatPreferLine(run),
    elapsed(run),
    "again: ra again --quick --verify",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Print last artifact for bash/TUI `/show` */
export function formatShow(run: LastRun | null, which = 0): string {
  const files = renderArr(run?.filesWritten).filter((f): f is string => typeof f === "string");
  if (!files.length) return `${BRAND.proseName} show: no files from last full-dev.`;
  const idx = Number.isInteger(which) && which >= 0 && which < files.length ? which : 0;
  const path = files[idx]!;
  const shownPath = capLastRunField(path);
  const head = readTextFileHead(path, SHOW_HEAD_MAX_BYTES);
  if (!head.ok) return `${BRAND.proseName} show: ${head.reason === "missing" ? "missing" : "not a readable file"} ${shownPath}`;
  const body = head.text;
  const preview = body.length > 4000 || head.truncated ? body.slice(0, 4000) + "\n…(truncated)" : body;
  const footer = [
    formatLaneLine(run!),
    formatIntentLine(run),
    formatPreferLine(run),
    elapsed(run),
  ]
    .filter(Boolean)
    .join("\n");
  return `${BRAND.proseName} show ${shownPath}\n──\n${preview}\n──\n${footer}`;
}

/** List last full-dev artifacts for bash/TUI `/files` */
export function formatRaFiles(run: LastRun | null): string {
  const files = renderArr(run?.filesWritten);
  if (!files.length) {
    return `${BRAND.proseName} files: no files from last full-dev. Try ra demo or /quick.`;
  }
  return [
    `${BRAND.proseName} files`,
    ...files.slice(0, LAST_RUN_RENDER_ITEMS_MAX).map((f) => `  ${capLastRunField(f)}`),
    ...(files.length > LAST_RUN_RENDER_ITEMS_MAX
      ? [`  … [+${files.length - LAST_RUN_RENDER_ITEMS_MAX} more omitted in last-run render]`]
      : []),
    formatLaneLine(run!),
    formatIntentLine(run),
    formatPreferLine(run),
    elapsed(run),
  ]
    .filter(Boolean)
    .join("\n");
}
