// src/last-run.ts — persist latest full-dev result for /status and bash greps
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readJsonFileBounded, readTextFileHead } from "../../ra/src/server/bounded-json.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { roleDisplayName } from "./ui.ts";
import { BRAND } from "../../ra/src/brand.ts";
import { safeGet } from "./truncate.ts";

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

/** W1-m write bounds (2026-12-24; PROVISIONAL): saveLastRun/
 *  appendHistory serialized the caller's run raw — cyclic/toJSON/
 *  throwing-getter runs threw into the runner's success path, and
 *  an 8 MiB outputs payload wrote a last-run.json the 4 MiB loader
 *  then refused (history: one huge line evicted every record,
 *  loadHistory returned 0; null/scalar appends polluted the file).
 *  Fast path keeps normal writes byte-identical; hostile/oversize
 *  runs rebuild from safeGet'd known fields, big text truncated
 *  with a named marker, total under the loader/tail caps. */
export const LAST_RUN_WRITE_MAX_BYTES = 3 * 1024 * 1024;
const STORE_TRUNC_RE = /\n\u2026 \[truncated in store: (\d+) chars total\]$/;
const byteLen = (s: string): number => new TextEncoder().encode(s).length;
function capStoreText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  if (v.length <= max) return v;
  const prior = v.match(STORE_TRUNC_RE);
  const total = prior ? Number(prior[1]) : v.length;
  const marker = `\n\u2026 [truncated in store: ${total} chars total]`;
  return v.slice(0, Math.max(0, max - marker.length)) + marker;
}
const storeStrList = (v: unknown, items: number, chars: number): string[] =>
  coreArr(v, items).filter((x): x is string => typeof x === "string").map((x) => x.slice(0, chars));

export function boundLastRunWrite(
  run: unknown, maxBytes: number, atOverride?: number, pretty = false,
): { run: LastRun; json: string } | null {
  if (!run || typeof run !== "object" || Array.isArray(run)) return null;
  const budget = typeof maxBytes === "number" && Number.isFinite(maxBytes) && maxBytes > 1024
    ? Math.floor(maxBytes) : LAST_RUN_WRITE_MAX_BYTES;
  const dump = (r: LastRun): string => pretty ? JSON.stringify(r, null, 2) : JSON.stringify(r);
  try {
    const full = { ...(run as object), ...(atOverride !== undefined ? { at: atOverride } : {}) } as LastRun;
    const json = dump(full);
    if (byteLen(json) <= budget && isLastRunShape(full)) return { run: full, json };
  } catch { /* hostile getters/cycles/toJSON: rebuild below */ }
  const atRaw = atOverride ?? safeGet(run, "at");
  const status = safeGet(run, "status");
  const verification = safeGet(run, "verification");
  const out: LastRun = {
    ...(status === "completed" || status === "failed" ? { status } : {}),
    ...(typeof safeGet(run, "error") === "string" ? { error: capStoreText(safeGet(run, "error"), 65_536) } : {}),
    ...(verification && typeof verification === "object" && typeof safeGet(verification, "ok") === "boolean"
      ? { verification: { ok: safeGet(verification, "ok") as boolean, lines: storeStrList(safeGet(verification, "lines"), 100, 1024) } } : {}),
    outputs: coreArr(safeGet(run, "outputs"), 64)
      .filter((o) => !!o && typeof o === "object")
      .map((o) => ({
        stage: capStoreText(safeGet(o, "stage"), 512),
        model: capStoreText(safeGet(o, "model"), 512),
        content: capStoreText(safeGet(o, "content"), budget),
      })),
    task: capStoreText(safeGet(run, "task"), 65_536),
    stages: storeStrList(safeGet(run, "stages"), 256, 1024),
    models: storeStrList(safeGet(run, "models"), 256, 1024),
    filesWritten: storeStrList(safeGet(run, "filesWritten"), 256, 1024),
    hosts: storeStrList(safeGet(run, "hosts"), 256, 1024),
    ...(typeof safeGet(run, "ms") === "number" && Number.isFinite(safeGet(run, "ms")) ? { ms: safeGet(run, "ms") as number } : {}),
    ...(typeof safeGet(run, "intent") === "string" ? { intent: capStoreText(safeGet(run, "intent"), 4096) } : {}),
    ...(typeof safeGet(run, "cwd") === "string" ? { cwd: capStoreText(safeGet(run, "cwd"), 4096) } : {}),
    timings: coreArr(safeGet(run, "timings"), 256)
      .filter((t) => !!t && typeof t === "object")
      .map((t) => ({
        stage: capStoreText(safeGet(t, "stage"), 512),
        model: capStoreText(safeGet(t, "model"), 512),
        host: capStoreText(safeGet(t, "host"), 512),
        ms: typeof safeGet(t, "ms") === "number" && Number.isFinite(safeGet(t, "ms")) ? safeGet(t, "ms") as number : 0,
      })),
    at: typeof atRaw === "number" && Number.isFinite(atRaw) && atRaw > 0 && atRaw < 4_102_444_800_000 ? atRaw : Date.now(),
  };
  let json = dump(out);
  for (let i = 0; byteLen(json) > budget && i < 64; i++) {
    const texts: Array<[string, (v: string) => void]> = [
      ...(out.outputs ?? []).map((o): [string, (v: string) => void] => [o.content, (v) => { o.content = v; }]),
      [out.task, (v) => { out.task = v; }],
      ...(out.error ? [[out.error, (v: string) => { out.error = v; }] as [string, (v: string) => void]] : []),
    ];
    texts.sort((a, b) => b[0].length - a[0].length);
    const [biggest, set] = texts[0] ?? ["", () => {}];
    if (biggest.length <= 128) { out.outputs = []; out.task = capStoreText(out.task, 128); }
    else set(capStoreText(biggest, Math.floor(biggest.length / 2)));
    json = dump(out);
  }
  return { run: out, json };
}

export function saveLastRun(run: Omit<LastRun, "at">): LastRun {
  const bound = boundLastRunWrite(run ?? {}, LAST_RUN_WRITE_MAX_BYTES, Date.now(), true)!;
  try {
    mkdirSync(join(homedir(), ".ra"), { recursive: true });
    const p = lastRunPath();
    const tmp = `${p}.tmp.${process.pid}`;
    writeFileSync(tmp, bound.json, "utf-8");
    renameSync(tmp, p);
  } catch { /* best-effort: persistence must not crash a finished run */ }
  return bound.run;
}

/* W1-m core bounds (2026-12-23; PROVISIONAL deny/default): the
 * last-run/history delegate cores read run/entry fields directly,
 * so throwing getters and proxy arrays crashed every formatter,
 * isLastRunShape and normalizeLastRun raw (proven live); cap
 * helpers accepted NaN/negative/Infinity maxima (unbounded or
 * "[+NaN more]"), loadHistory(-1) returned nearly all runs.
 * Runs snapshot once via safeGet (unreadable = absent), scans cap
 * at 4096 with exact length totals, normal renders identical. */
const CORE_SCAN_MAX = 4096;
export function coreArr(v: unknown, cap = CORE_SCAN_MAX): unknown[] {
  try { return Array.isArray(v) ? v.slice(0, cap) : []; } catch { return []; }
}
export function coreLen(v: unknown): number {
  try { return Array.isArray(v) ? v.length : 0; } catch { return 0; }
}
const isStringArray = (v: unknown): v is string[] => {
  let isArr = false;
  try { isArr = Array.isArray(v); } catch { return false; }
  if (!isArr) return false;
  const n = coreLen(v);
  return n <= 100_000 && coreArr(v, 100_000).length === n &&
    coreArr(v, 100_000).every((x) => typeof x === "string");
};

/**
 * Shape-check a parsed last-run/history record (W2 sweep): a
 * truncated or hand-mangled record must degrade to "no run", never
 * crash the formatters (task.slice, stages.join, Date#toISOString
 * on an out-of-range `at` all throw on wrong shapes).
 */
export function isLastRunShape(v: unknown): v is LastRun {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const at = safeGet(v, "at");
  return (
    typeof safeGet(v, "task") === "string" &&
    isStringArray(safeGet(v, "stages")) &&
    isStringArray(safeGet(v, "models")) &&
    isStringArray(safeGet(v, "filesWritten")) &&
    typeof at === "number" &&
    Number.isFinite(at) &&
    at > 0 &&
    at < 4_102_444_800_000 // 2100-01-01: Date#toISOString-safe
  );
}

/** Drop malformed optional fields (timings/outputs/hosts/ms) from a shape-valid run. */
export function normalizeLastRun(r: LastRun): LastRun {
  let out: LastRun;
  try { out = { ...(r as object) } as LastRun; } catch {
    out = {} as LastRun;
    for (const k of ["task", "stages", "models", "filesWritten", "at"] as const)
      (out as Record<string, unknown>)[k] = safeGet(r, k);
  }
  const timings = safeGet(r, "timings");
  out.timings = timings === undefined ? undefined : Array.isArray(timings)
    ? coreArr(timings, 100_000).filter((t) => {
        const ms = safeGet(t, "ms");
        return !!t && typeof t === "object" &&
          typeof safeGet(t, "stage") === "string" && typeof safeGet(t, "model") === "string" &&
          typeof safeGet(t, "host") === "string" && typeof ms === "number" && Number.isFinite(ms);
      }) as StageTiming[]
    : undefined;
  const outputs = safeGet(r, "outputs");
  out.outputs = outputs === undefined ? undefined : Array.isArray(outputs)
    ? coreArr(outputs, 100_000).filter((o) =>
        !!o && typeof o === "object" && typeof safeGet(o, "stage") === "string" &&
        typeof safeGet(o, "model") === "string" && typeof safeGet(o, "content") === "string",
      ) as LastRun["outputs"]
    : undefined;
  const hosts = safeGet(r, "hosts");
  out.hosts = hosts === undefined || isStringArray(hosts) ? hosts as string[] | undefined : undefined;
  const ms = safeGet(r, "ms");
  out.ms = typeof ms === "number" && Number.isFinite(ms) ? ms : undefined;
  const verification = safeGet(r, "verification");
  out.verification = verification !== undefined && verification && typeof verification === "object" &&
    typeof safeGet(verification, "ok") === "boolean" && isStringArray(safeGet(verification, "lines"))
    ? verification as LastRun["verification"] : undefined;
  for (const k of ["status", "error", "intent", "cwd"] as const) {
    const v = safeGet(r, k);
    (out as Record<string, unknown>)[k] = typeof v === "string" ? v : undefined;
  }
  return out;
}

/** Plain snapshot of the fields formatters read; unreadable = absent. */
export function snapshotLastRun(run: unknown): LastRun | null {
  if (!run || typeof run !== "object") return null;
  const timings = coreArr(safeGet(run, "timings"))
    .filter((t) => !!t && typeof t === "object")
    .map((t) => ({
      stage: safeGet(t, "stage"), model: safeGet(t, "model"),
      host: safeGet(t, "host"), ms: safeGet(t, "ms"),
    })) as unknown as StageTiming[];
  return {
    status: safeGet(run, "status"), error: safeGet(run, "error"),
    task: safeGet(run, "task"), stages: coreArr(safeGet(run, "stages")),
    models: coreArr(safeGet(run, "models")),
    filesWritten: coreArr(safeGet(run, "filesWritten")),
    hosts: coreArr(safeGet(run, "hosts")), ms: safeGet(run, "ms"),
    intent: safeGet(run, "intent"), cwd: safeGet(run, "cwd"),
    timings, at: safeGet(run, "at"),
  } as unknown as LastRun;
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

const saneCap = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;

export function capLastRunField(v: unknown, max = LAST_RUN_RENDER_FIELD_MAX_CHARS): string {
  max = saneCap(max, LAST_RUN_RENDER_FIELD_MAX_CHARS);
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
  maxItems = saneCap(maxItems, LAST_RUN_RENDER_ITEMS_MAX);
  if (typeof sep !== "string") sep = ",";
  const total = coreLen(v);
  const shown = coreArr(v, maxItems).map((x) => capLastRunField(x, maxField));
  const joined = shown.join(sep);
  if (total <= maxItems) return joined;
  return `${joined}${joined ? sep : ""}… [+${total - maxItems} more omitted in last-run render]`;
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
  (snapshotLastRun(run)?.timings ?? []) as StageTiming[];
const hostsOf = (run: LastRun | null): unknown[] => snapshotLastRun(run)?.hosts ?? [];
const elapsed = (run: LastRun | null): string | null => {
  const ms = renderMs(safeGet(run, "ms"));
  return ms != null ? `elapsed: ${(ms / 1000).toFixed(1)}s` : null;
};

export function formatLastRun(runIn: LastRun | null): string {
  const run = snapshotLastRun(runIn);
  if (!run) return `No previous ${BRAND.proseName} full-dev run.`;
  const hosts = hostsOf(run);
  const timings = timingsOf(run);
  return [
    `last: ${renderWhen(run.at)}`,
    `task: ${capTaskPreview(run.task, 80)}`,
    `stages: ${capLastRunList(safeGet(runIn, "stages"), " → ")}`,
    `models: ${capLastRunList(safeGet(runIn, "models"), ", ")}`,
    hosts.length ? `hosts: ${capLastRunList(safeGet(runIn, "hosts"), ", ")}` : null,
    run.intent ? `intent: ${capLastRunField(run.intent)}` : null,
    run.cwd ? `cwd: ${capLastRunField(run.cwd)}` : null,
    timings.length ? `timings: ${formatTimings(timings)}` : null,
    `files: ${capLastRunList(safeGet(runIn, "filesWritten"), ", ") || "(none)"}`,
    elapsed(run),
  ]
    .filter(Boolean)
    .join("\n");
}

export function formatTimings(timings: StageTiming[]): string {
  const total = coreLen(timings);
  const rows = coreArr(timings).filter((t) => !!t && typeof t === "object")
    .map((t) => ({ stage: safeGet(t, "stage"), model: safeGet(t, "model"), host: safeGet(t, "host"), ms: safeGet(t, "ms") })) as unknown as StageTiming[];
  const shown = rows.slice(0, LAST_RUN_RENDER_ITEMS_MAX).map((t) => {
    const ms = renderMs(t.ms) ?? 0;
    return `${capLastRunField(roleDisplayName(capLastRunField(t.stage)))}@${capLastRunField(t.host)}=${(ms / 1000).toFixed(1)}s`;
  });
  if (total > LAST_RUN_RENDER_ITEMS_MAX)
    shown.push(`… [+${total - LAST_RUN_RENDER_ITEMS_MAX} more omitted in last-run render]`);
  return shown.join(" → ");
}

/** Bash/TUI block for last-run stage timings */
export function formatRaTimings(runIn: LastRun | null): string {
  const run = snapshotLastRun(runIn);
  const timings = timingsOf(run);
  const totalTimings = coreLen(safeGet(runIn, "timings"));
  if (!timings.length) return `${BRAND.proseName} timings: no stage timings yet. Run a full-dev first.`;
  const lines = [
    `${BRAND.proseName} timings`,
    formatTimings(safeGet(runIn, "timings") as StageTiming[]),
    ...timings.slice(0, LAST_RUN_RENDER_ITEMS_MAX).map(
      (t) => `  ${capLastRunField(roleDisplayName(capLastRunField(t.stage)))}: ${capLastRunField(t.model)} @${capLastRunField(t.host)} ${renderMs(t.ms) ?? 0}ms`,
    ),
    ...(totalTimings > LAST_RUN_RENDER_ITEMS_MAX
      ? [`  … [+${totalTimings - LAST_RUN_RENDER_ITEMS_MAX} more omitted in last-run render]`]
      : []),
    formatLaneLine(runIn!),
    formatIntentLine(runIn),
    formatPreferLine(runIn),
  ];
  return lines.join("\n");
}

/** One-line summary for bash gates */
export function formatResultLine(run: LastRun): string {
  const r = (snapshotLastRun(run) ?? {}) as LastRun;
  const ms = renderMs(r.ms);
  const hosts = hostsOf(r);
  const timings = timingsOf(r);
  const msPart = ms != null ? ` ms=${ms}` : "";
  const hostsPart = hosts.length ? ` hosts=${capLastRunList(safeGet(run, "hosts"), ",")}` : "";
  const intent = r.intent ? ` intent=${capLastRunField(r.intent)}` : "";
  const cwd = r.cwd ? ` cwd=${capLastRunField(r.cwd)}` : "";
  const tn = coreLen(safeGet(run, "timings")); const n = tn ? ` stages_n=${tn}` : "";
  const status = r.status ? capLastRunField(r.status, 128) : "unknown";
  return `RA RESULT status=${status} stages=${capLastRunList(safeGet(run, "stages"), "→")} models=${capLastRunList(safeGet(run, "models"), ",")} files=${capLastRunList(safeGet(run, "filesWritten"), ",") || "none"}${hostsPart}${msPart}${intent}${cwd}${n}`;
}

/** Compact post–full-dev snapshot for bash greps */
export function formatLaneLine(runIn: LastRun): string {
  const run = snapshotLastRun(runIn) as LastRun;
  const timings = timingsOf(run);
  const small = timings.find((t) => t.stage === "thoth");
  const big = timings.find((t) => t.stage === "ptah");
  const a = small ? `${capLastRunField(roleDisplayName(capLastRunField(small.stage)))}@${capLastRunField(small.host)}` : "small@?";
  const b = big ? `${capLastRunField(roleDisplayName(capLastRunField(big.stage)))}@${capLastRunField(big.host)}` : hostsOf(run).includes("cloud") ? `${roleDisplayName("ptah")}@cloud` : "big@?";
  return `RA lane ${a} → ${b}`;
}

/** Bash/TUI one-liner for last-run intent */
export function formatIntentLine(run: LastRun | null): string {
  const intent = safeGet(run, "intent");
  if (!intent) return "RA intent: no full-dev yet. Try ra demo or /quick.";
  return `RA intent ${capLastRunField(intent)}`;
}

/** Prefer line from actual last-run hosts (falls back to policy defaults) */
export function formatPreferLine(runIn: LastRun | null): string {
  const run = snapshotLastRun(runIn);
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

export function formatRaSummary(runIn: LastRun | null): string {
  const run = snapshotLastRun(runIn);
  if (!run) return `${BRAND.proseName} summary: no full-dev yet. Try ra demo or /quick.`;
  const timings = timingsOf(run);
  return [
    `${BRAND.proseName} summary`,
    formatLastRun(runIn),
    formatResultLine(runIn!),
    formatLaneLine(runIn!),
    timings.length ? `lane: ${formatTimings(safeGet(runIn, "timings") as StageTiming[])}` : null,
    formatPreferLine(runIn),
    elapsed(runIn),
    "again: ra again --quick --verify",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Print last artifact for bash/TUI `/show` */
export function formatShow(runIn: LastRun | null, which = 0): string {
  const run = snapshotLastRun(runIn);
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
    formatLaneLine(runIn!),
    formatIntentLine(runIn),
    formatPreferLine(runIn),
    elapsed(runIn),
  ]
    .filter(Boolean)
    .join("\n");
  return `${BRAND.proseName} show ${shownPath}\n──\n${preview}\n──\n${footer}`;
}

/** List last full-dev artifacts for bash/TUI `/files` */
export function formatRaFiles(runIn: LastRun | null): string {
  const run = snapshotLastRun(runIn);
  const files = renderArr(run?.filesWritten);
  const totalFiles = coreLen(safeGet(runIn, "filesWritten"));
  if (!files.length) {
    return `${BRAND.proseName} files: no files from last full-dev. Try ra demo or /quick.`;
  }
  return [
    `${BRAND.proseName} files`,
    ...files.slice(0, LAST_RUN_RENDER_ITEMS_MAX).map((f) => `  ${capLastRunField(f)}`),
    ...(totalFiles > LAST_RUN_RENDER_ITEMS_MAX
      ? [`  … [+${totalFiles - LAST_RUN_RENDER_ITEMS_MAX} more omitted in last-run render]`]
      : []),
    formatLaneLine(runIn!),
    formatIntentLine(runIn),
    formatPreferLine(runIn),
    elapsed(runIn),
  ]
    .filter(Boolean)
    .join("\n");
}
