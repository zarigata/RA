import { existsSync } from "node:fs";
import { loadEnv } from "../../anubis/src/env.ts";
import { OllamaClient, pickOllamaEndpoint } from "../../anubis/src/ollama.ts";
import { ANUBIS_HOME } from "./paths.ts";
import { EXIT, classifyError } from "./exit-codes.ts";
import { BRAND } from "./brand.ts";
import {
  classifyEndpointFailure,
  scrubEndpointText,
  ENDPOINT_FAILURE_CLASSES,
  type EndpointFailure,
  type EndpointFailureClass,
} from "../../anubis/src/endpoint-errors.ts";
import type { ProviderHealthRow } from "./provider-health.ts";
import type { UserThemesResult } from "../../anubis/src/ui.ts";
import { mutedAdaptation } from "./tui/theme.ts";
import { safeGet, safeErrText } from "../../anubis/src/truncate.ts";

/**
 * Doctor exit code = worst check severity (P4.5 contract): a config
 * failure (3) outranks a provider/auth failure (4), which outranks a
 * plain runtime failure (1) — fix in that order.
 */
/* W1-m core bounds (2026-12-23; PROVISIONAL deny/default): doctor
 * delegate cores read check/row/result fields directly, so null
 * entries, non-string ids and throwing getters crashed raw
 * (proven live). Rows normalize once via safeGet (unreadable =
 * absent), scans cap at 4096, normal checks byte-identical. */
const DOCTOR_CORE_SCAN_MAX = 4096;
function coreArr(v: unknown, cap = DOCTOR_CORE_SCAN_MAX): unknown[] {
  try { return Array.isArray(v) ? v.slice(0, cap) : []; } catch { return []; }
}
function coreLen(v: unknown): number {
  try { return Array.isArray(v) ? v.length : 0; } catch { return 0; }
}
function coreStr(v: unknown, fallback = ""): string {
  if (typeof v === "string") return v;
  if (v == null) return fallback;
  try { return String(v); } catch { return fallback; }
}
type CoreCheck = { id: string; category: unknown; name: unknown; status: unknown; detail: unknown; fix: unknown; endpointClass: unknown };
function normChecks(checks: unknown, cap = DOCTOR_CORE_SCAN_MAX): CoreCheck[] {
  return coreArr(checks, cap).map((c) => ({
    id: coreStr(safeGet(c, "id")), category: safeGet(c, "category"),
    name: safeGet(c, "name"), status: safeGet(c, "status"),
    detail: safeGet(c, "detail"), fix: safeGet(c, "fix"),
    endpointClass: safeGet(c, "endpointClass"),
  }));
}

export function doctorExitCode(checks: DoctorCheck[]): number {
  const failed = normChecks(checks).filter((c) => c.status === "fail");
  if (!failed.length) return EXIT.OK;
  if (failed.some((c) => c.id.startsWith("config."))) return EXIT.CONFIG;
  if (failed.some((c) => /^(network|models|auth)\./.test(c.id))) return EXIT.PROVIDER;
  return EXIT.RUNTIME;
}

/** Doctor check categories (P5.4). Stable strings — automation may filter on them. */
export const DOCTOR_CATEGORIES = ["runtime", "config", "providers", "harness", "packs", "hooks"] as const;
export type DoctorCategory = (typeof DOCTOR_CATEGORIES)[number];

export interface DoctorCheck {
  /** Stable check id (safe for automation/support tickets; never renumber). */
  id: string;
  /** P5.4 grouping for --summary/--category; derived from the id prefix. */
  category: DoctorCategory;
  name: string;
  status: "pass" | "fail" | "info";
  detail?: string;
  fix?: string;
  /**
   * P10.6(c): endpoint failure class (anubis/src/endpoint-errors.ts)
   * when this check is about a provider endpoint failure — live
   * (network./models. fails) or last recorded probe health.
   * Machine-readable in --json; never a raw provider string.
   */
  endpointClass?: EndpointFailureClass;
}

/** Known endpoint class from an untrusted value, else undefined. */
export function knownEndpointClass(value: unknown): EndpointFailureClass | undefined {
  return typeof value === "string" && (ENDPOINT_FAILURE_CLASSES as readonly string[]).includes(value)
    ? (value as EndpointFailureClass)
    : undefined;
}

/**
 * Classify a live doctor endpoint failure (P10.6c). A typed
 * ProviderError/ProbeError endpointClass wins; otherwise classify
 * from status/name/code/message. Detail is scrubbed by the
 * classifier — raw error text never reaches doctor output.
 */
export function classifyDoctorEndpointError(e: unknown): EndpointFailure {
  const known = knownEndpointClass(safeGet(e, "endpointClass")) ?? knownEndpointClass(safeGet(e, "kind"));
  if (known) return { class: known, ...classInfoFor(known) };
  const status = safeGet(e, "status"), code = safeGet(e, "code"), causeCode = safeGet(safeGet(e, "cause"), "code");
  const name = e instanceof Error ? safeGet(e, "name") : undefined;
  const msg = e instanceof Error ? safeGet(e, "message") : undefined;
  return classifyEndpointFailure({
    status: typeof status === "number" && Number.isFinite(status) ? status : undefined,
    errorName: typeof name === "string" ? name : undefined,
    errorCode: typeof code === "string" ? code : typeof causeCode === "string" ? causeCode : undefined,
    message: typeof msg === "string" ? msg : e == null ? "" : typeof e === "string" ? e : safeErrText(e),
  });
}

function statusForClass(cls: EndpointFailureClass): number | undefined {
  return { "auth-401": 401, "forbidden-403": 403, "not-found-404": 404, "rate-limited-429": 429, "server-5xx": 503 }[cls as string];
}

/** Static message/action for a known class, via the classifier itself. */
function classInfoFor(cls: EndpointFailureClass): Pick<EndpointFailure, "message" | "action" | "retryable"> {
  // Re-derive through classifyEndpointFailure inputs that land on the
  // class, so doctor can never drift from the endpoint-errors table.
  const byStatus = statusForClass(cls);
  const probe: Parameters<typeof classifyEndpointFailure>[0] =
    cls === "not-configured" ? { configured: false }
    : cls === "dns" ? { errorCode: "ENOTFOUND" }
    : cls === "tls" ? { errorCode: "CERT_HAS_EXPIRED" }
    : cls === "unreachable" ? { errorCode: "ECONNREFUSED" }
    : cls === "timeout" ? { errorName: "TimeoutError" }
    : cls === "malformed-json" ? { phase: "parse" }
    : cls === "malformed-sse" ? { message: "malformed sse" }
    : cls === "mid-stream-disconnect" ? { phase: "stream", errorCode: "ECONNRESET" }
    : cls === "context-overflow" ? { message: "context length exceeded" }
    : cls === "quota-exhausted" ? { status: 402 }
    : cls === "cancelled" ? { cancelled: true }
    : byStatus ? { status: byStatus }
    : {};
  const f = classifyEndpointFailure(probe);
  return { message: f.message, action: f.action, retryable: f.retryable };
}

const HEALTH_ROW_CAP = 20;

function healthLabel(row: { provider: unknown; model: unknown }): string {
  const clean = (v: unknown) => scrubEndpointText(typeof v === "string" ? v : "", 80);
  const provider = clean(row.provider) || "(unnamed provider)";
  const model = clean(row.model);
  return model ? `${provider}/${model}` : provider;
}

function healthSlug(row: { provider: unknown; model: unknown }, seen: Map<string, number>): string {
  const base = healthLabel(row).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "provider";
  const n = (seen.get(base) ?? 0) + 1;
  seen.set(base, n);
  return n === 1 ? base : `${base}-${n}`;
}

function ageLabel(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 0) return "age unknown";
  if (ageMs < 60_000) return "under a minute ago";
  if (ageMs < 3600_000) return `${Math.round(ageMs / 60_000)}m ago`;
  if (ageMs < 48 * 3600_000) return `${(ageMs / 3600_000).toFixed(1)}h ago`;
  return `${Math.round(ageMs / 86_400_000)}d ago`;
}

/**
 * Recorded provider health as doctor checks (P10.6c). Recorded
 * health is evidence about the past, never live state: status is
 * always "info" (it cannot fail doctor or change the exit code),
 * age + STALE are named, a future timestamp is flagged unverified,
 * unknown/missing errorKind maps to the "unknown" class (the raw
 * stored string is never echoed — it could be anything), and
 * provider/model/detail pass the endpoint scrubber. Absent health
 * is a named absence, not a fake OK.
 */
export function providerHealthDoctorChecks(rowsIn: ProviderHealthRow[], now: number = Date.now()): DoctorCheck[] {
  const rows = coreArr(rowsIn).map((r) => ({
    provider: safeGet(r, "provider"), model: safeGet(r, "model"), at: safeGet(r, "at"),
    ageMs: safeGet(r, "ageMs"), stale: safeGet(r, "stale"), source: safeGet(r, "source"),
    detail: safeGet(r, "detail"), ok: safeGet(r, "ok"), errorKind: safeGet(r, "errorKind"),
  }));
  const totalRows = coreLen(rowsIn);
  if (!rows.length) {
    return [{
      id: "network.provider-health",
      category: "providers",
      name: "provider health (recorded)",
      status: "info",
      detail: "no probe records yet — run `ra provider probe <name>` to record endpoint health",
    }];
  }
  const seen = new Map<string, number>();
  const checks: DoctorCheck[] = rows.slice(0, HEALTH_ROW_CAP).map((row) => {
    const label = healthLabel(row);
    const at = Date.parse(typeof row.at === "string" ? row.at : "");
    const future = Number.isFinite(at) && at > now + 60_000;
    const when = future ? "timestamp in the future — treat as unverified" : `${ageLabel(typeof row.ageMs === "number" ? row.ageMs : NaN)}${row.stale ? " · STALE (older than 24h, not current)" : ""}`;
    const source = row.source === "probe" || row.source === "bench" || row.source === "manual" ? row.source : "unknown source";
    const detailText = typeof row.detail === "string" ? scrubEndpointText(row.detail) : "";
    if (row.ok === true) {
      return {
        id: `network.provider-health.${healthSlug(row, seen)}`,
        category: "providers" as const,
        name: `provider health (recorded): ${label}`,
        status: "info" as const,
        detail: `last recorded probe OK · ${when} · via ${source}${detailText ? ` — ${detailText}` : ""}`,
      };
    }
    const cls = knownEndpointClass(row.errorKind) ?? "unknown";
    const info = classInfoFor(cls);
    return {
      id: `network.provider-health.${healthSlug(row, seen)}`,
      category: "providers" as const,
      name: `provider health (recorded): ${label}`,
      status: "info" as const,
      endpointClass: cls,
      detail: `last recorded probe DOWN [${cls}] ${info.message} Action: ${info.action} · ${when} · via ${source}${detailText ? ` Detail: ${detailText}` : ""}`,
    };
  });
  if (totalRows > HEALTH_ROW_CAP) {
    checks.push({
      id: "network.provider-health.truncated",
      category: "providers",
      name: "provider health (recorded)",
      status: "info",
      detail: `${totalRows - HEALTH_ROW_CAP} more recorded provider/model rows not shown (cap ${HEALTH_ROW_CAP})`,
    });
  }
  return checks;
}

const USER_THEME_PROBLEM_CAP = 8;

/**
 * User theme files as a doctor check (W1-m residual). Refused theme
 * files were API-only (`loadUserThemes().problems`) — a user whose
 * theme silently never appears had no surface naming why. Doctor is
 * that surface: none = info (optional feature, named absence),
 * loaded-only = pass with names, any refused = config-class fail
 * (same law as packs/hooks: fix the file, then re-run; builtins are
 * never shadowed and stay usable meanwhile). Filenames and reasons
 * pass the endpoint scrubber — a theme file can be named, or carry
 * an extra field named, like a credential, and doctor --json is
 * paste-safe by contract. Detail is capped; the count never lies.
 */
export function userThemeDoctorChecks(result: UserThemesResult): DoctorCheck[] {
  const themesRaw = safeGet(result, "themes"), problemsRaw = safeGet(result, "problems");
  const themes = coreArr(themesRaw);
  const problems = coreArr(problemsRaw);
  const totalThemes = coreLen(themesRaw), totalProblems = coreLen(problemsRaw);
  const allNames = themes.map((t) => scrubEndpointText(coreStr(safeGet(t, "name")), 40)).filter(Boolean);
  // W1-m: 5,000 loaded themes joined whole into the check name (33,915 chars).
  const names = allNames.slice(0, USER_THEME_PROBLEM_CAP);
  const omittedNames = Math.max(allNames.length, totalThemes) - names.length;
  const namesText = names.join(", ") + (omittedNames > 0 ? `, +${omittedNames} more not shown (cap ${USER_THEME_PROBLEM_CAP})` : "");
  // W1-m residual: muted below the 4.5:1 floor is adapted (recolored)
  // at TUI paint time by readablePalette — name it here instead of a
  // plain pass, so authored-vs-painted muted is never a mystery.
  // Status unchanged: adaptation is the designed behaviour, and
  // refusing would be stricter for user themes than builtins.
  const adapted = themes.flatMap((t) => {
    let a: ReturnType<typeof mutedAdaptation> = null;
    try { a = mutedAdaptation(t as never); } catch { a = null; }
    return a?.adapted && Number.isFinite(a.ratio) ? [`${scrubEndpointText(coreStr(safeGet(t, "name")), 40) || "(unnamed theme)"} ${a.ratio.toFixed(2)}:1`] : [];
  });
  const adaptedNote = adapted.length
    ? `muted adapted for readability in the TUI (authored muted/background below 4.5:1): ${adapted.slice(0, USER_THEME_PROBLEM_CAP).join(", ")}${adapted.length > USER_THEME_PROBLEM_CAP ? `; +${adapted.length - USER_THEME_PROBLEM_CAP} more adapted theme(s) not shown (cap ${USER_THEME_PROBLEM_CAP})` : ""}`
    : "";
  if (!problems.length) {
    if (!themes.length) {
      return [{
        id: "config.user-themes",
        category: "config",
        name: "user themes",
        status: "info",
        detail: "none in ~/.ra/themes/*.json (optional colours-only JSON; see docs/THEMES.md)",
      }];
    }
    return [{
      id: "config.user-themes",
      category: "config",
      name: `user themes (${totalThemes} loaded: ${namesText})`,
      status: "pass",
      detail: adaptedNote ? `all ~/.ra/themes/*.json files accepted; ${adaptedNote}` : "all ~/.ra/themes/*.json files accepted",
    }];
  }
  const shown = problems.slice(0, USER_THEME_PROBLEM_CAP).map((p) =>
    `${scrubEndpointText(coreStr(safeGet(p, "file"), "(unnamed file)"), 80) || "(unnamed file)"}: ${scrubEndpointText(coreStr(safeGet(p, "reason"), "refused"), 160) || "refused"}`,
  );
  const more = totalProblems - shown.length;
  return [{
    id: "config.user-themes",
    category: "config",
    name: `user themes (${totalThemes} loaded, ${totalProblems} refused)`,
    status: "fail",
    detail: `${shown.join("; ")}${more > 0 ? `; +${more} more refused file(s) not shown (cap ${USER_THEME_PROBLEM_CAP})` : ""}${adaptedNote ? `; ${adaptedNote}` : ""}`,
    fix: "fix or remove the refused file(s) in ~/.ra/themes — refused themes are skipped, builtin themes are unaffected (schema: docs/THEMES.md)",
  }];
}

/** Category for a check id — one mapping so ids and categories never drift. */
export function categoryForCheck(idIn: string): DoctorCategory {
  const id = typeof idIn === "string" ? idIn : "";
  if (id.startsWith("config.")) return "config";
  if (/^(network|models|auth|context)\./.test(id)) return "providers";
  if (id.startsWith("harness.")) return "harness";
  if (id.startsWith("packs.")) return "packs";
  if (id.startsWith("hooks.")) return "hooks";
  return "runtime"; // runtime.*, install.*, state.*
}

export interface DoctorSummary {
  pass: number;
  fail: number;
  info: number;
  byCategory: Record<DoctorCategory, { pass: number; fail: number; info: number }>;
  /** Failing checks, worst first (config > provider > runtime, then id). */
  failures: DoctorCheck[];
}

export function summarizeDoctor(checks: DoctorCheck[]): DoctorSummary {
  const byCategory = Object.fromEntries(
    DOCTOR_CATEGORIES.map((c) => [c, { pass: 0, fail: 0, info: 0 }]),
  ) as DoctorSummary["byCategory"];
  const list = normChecks(checks, Number.POSITIVE_INFINITY);
  for (const c of list) {
    // W1-m: hostile category/status threw; unknown values never counted.
    if (typeof c.category === "string" && (DOCTOR_CATEGORIES as readonly string[]).includes(c.category) && (c.status === "pass" || c.status === "fail" || c.status === "info")) byCategory[c.category as DoctorCategory][c.status]++;
  }
  const rank = (c: CoreCheck) => (c.id.startsWith("config.") ? 0 : /^(network|models|auth)\./.test(c.id) ? 1 : 2);
  const allFailures = list
    .filter((c) => c.status === "fail")
    .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  return {
    pass: list.filter((c) => c.status === "pass").length,
    fail: allFailures.length,
    info: list.filter((c) => c.status === "info").length,
    byCategory,
    // W1-m: failures list capped (count above stays exact).
    failures: allFailures.slice(0, DOCTOR_RENDER_LIST_MAX) as unknown as DoctorCheck[],
  };
}

export interface DoctorReport {
  ok: boolean;
  version: string;
  exitCode: number;
  checks: DoctorCheck[];
  /** Human-readable lines (the classic text report). */
  lines: string[];
}

export interface DoctorOptions {
  summary?: boolean;
  category?: DoctorCategory;
}

function printReport(report: DoctorReport, json: boolean, fix?: Record<string, unknown>, opts: DoctorOptions = {}): void {
  // --category filters the DISPLAYED checks only; the exit code always
  // reflects the full report (P4.5 contract unchanged).
  const checks = opts.category ? report.checks.filter((c) => c.category === opts.category) : report.checks;
  if (json) {
    // Checks carry names/status/fixes only — never key material — so this
    // JSON is safe to paste into an issue (P4.5).
    console.log(JSON.stringify({
      ok: report.ok,
      version: report.version,
      exitCode: report.exitCode,
      ...(opts.category ? { category: opts.category } : {}),
      summary: summarizeDoctor(checks),
      checks,
      ...(fix ? { fix } : {}),
    }, null, 2));
  } else if (opts.summary || opts.category) {
    console.log(formatDoctorSummary(report, checks, opts.category));
  } else {
    console.log(report.lines.join("\n"));
  }
}

/* W1-m render bounds: hostile objects echoed ids/prose/lists whole,
 * rows uncapped, all threw on null (docs/assets/w1m-ops-render-bounds.txt).
 * Identifier 512 / prose 2,048 / rows 50 per section (failures + category duplicate) / list 100 mirror prior
 * W1-m slices; truncation/omission named, normal output byte-identical,
 * already-marked text un-re-truncated, hostile shapes render. */
export const DOCTOR_RENDER_ID_MAX_CHARS = 512;
export const DOCTOR_RENDER_PROSE_MAX_CHARS = 2_048;
export const DOCTOR_RENDER_ROWS_MAX = 50;
export const DOCTOR_RENDER_LIST_MAX = 100;
const DOCTOR_RENDER_TRUNCATED_RE = /… \[[^\]]* truncated in render: \d+ chars exceeds the \d+-char cap\]$/;
function boundDoctorRender(text: unknown, label: string, cap: number): string {
  const s = typeof text === "string" ? text : coreStr(text);
  if (s.length <= cap || DOCTOR_RENDER_TRUNCATED_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${label} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function doctorRenderArr(v: unknown): any[] { return Array.isArray(v) ? v : []; }

/** --summary text: counts by severity, failures worst-first, grouped by category. */
export function formatDoctorSummary(report: DoctorReport, checks: DoctorCheck[], category?: DoctorCategory): string {
  const r = { version: safeGet(report, "version"), exitCode: safeGet(report, "exitCode") };
  const id = (t: unknown, l: string) => boundDoctorRender(t, l, DOCTOR_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundDoctorRender(t, l, DOCTOR_RENDER_PROSE_MAX_CHARS);
  const safe: DoctorCheck[] = normChecks(checks).map((c) => ({
    id: c.id,
    category: (DOCTOR_CATEGORIES as readonly string[]).includes(c.category as string) ? c.category : "runtime",
    name: c.name, status: ["pass", "fail", "info"].includes(c.status as string) ? c.status : "info",
    detail: c.detail, fix: c.fix, endpointClass: c.endpointClass,
  })) as unknown as DoctorCheck[];
  const s = summarizeDoctor(safe);
  const cat = category ? id(category, "category") : "";
  const lines: string[] = [`${BRAND.proseName} doctor v${id(r.version, "version")} — summary${category ? ` (category: ${cat})` : ""}`];
  lines.push(`pass ${s.pass} · fail ${s.fail} · info ${s.info} · exit ${id(r.exitCode, "exit code")}`);
  if (s.failures.length) {
    lines.push("", "Failures (worst first):");
    for (const f of s.failures.slice(0, DOCTOR_RENDER_ROWS_MAX)) lines.push(`  ✗ [${f.category}] ${id(f.id, "check id")} — ${id(f.name, "check name")}${f.endpointClass ? ` [${id(f.endpointClass, "endpoint class")}]` : ""}${f.fix ? `\n    → ${prose(f.fix, "fix")}` : ""}`);
    if (s.failures.length > DOCTOR_RENDER_ROWS_MAX) lines.push(`  ${s.failures.length - DOCTOR_RENDER_ROWS_MAX} more failure(s) omitted in render (${DOCTOR_RENDER_ROWS_MAX}-row cap)`);
  }
  lines.push("", "By category:");
  let shownRows = 0, omittedRows = 0;
  for (const c of DOCTOR_CATEGORIES) {
    const counts = s.byCategory[c];
    if (category && c !== category) continue;
    lines.push(`  ${c}: pass ${counts.pass} · fail ${counts.fail} · info ${counts.info}`);
    for (const chk of safe.filter((x) => x.category === c)) {
      if (shownRows >= DOCTOR_RENDER_ROWS_MAX) { omittedRows++; continue; }
      shownRows++;
      const mark = chk.status === "pass" ? "✓" : chk.status === "fail" ? "✗" : "○";
      lines.push(`    ${mark} ${id(chk.id, "check id")} — ${id(chk.name, "check name")}${chk.endpointClass ? ` [${id(chk.endpointClass, "endpoint class")}]` : ""}${chk.detail ? ` (${prose(chk.detail, "detail")})` : ""}`);
    }
  }
  if (omittedRows) lines.push(`  ${omittedRows} more check(s) omitted in render (${DOCTOR_RENDER_ROWS_MAX}-row cap)`);
  return lines.join("\n");
}

export async function runDoctor(fix = false, json = false, opts: DoctorOptions = {}): Promise<number> {
  const before = await doctorReport();
  if (!fix || before.ok) {
    printReport(before, json, undefined, opts);
    return before.exitCode;
  }
  if (!json) printReport(before, false, undefined, opts);
  // --fix: repair a stale model config, then re-run once and print before/after.
  const ascii = process.env.RA_ASCII === "1" || process.env.RA_ASCII === "true" || process.env.TERM === "dumb";
  const mark = (ok: boolean) => (ascii ? (ok ? "+" : "x") : ok ? "✓" : "✗");
  const say = (line: string) => { if (!json) console.log(line); };
  say(`\n${BRAND.proseName} doctor --fix — probing local servers…`);
  try {
    const { scanLocalTargets, pickDefaults, saveSetupChoice } = await import("../../anubis/src/setup.ts");
    const { found } = await scanLocalTargets(process.env as Record<string, string>);
    if (found.length === 0) {
      say(`${mark(false)} no local model server found — fix would set nothing. Start Ollama / LM Studio, then re-run.`);
      if (json) printReport(before, true, { attempted: true, action: "none", reason: "no local model server found" }, opts);
      return EXIT.PROVIDER;
    }
    const { loadRaConfig } = await import("../../anubis/src/config.ts");
    let cfg: import("../../anubis/src/config.ts").RaConfig | null = null;
    try { cfg = loadRaConfig(ANUBIS_HOME); } catch { cfg = null; }
    // Never silently change a config that already has a working lane.
    const pick = pickDefaults(found, {
      small_model: cfg?.small_model,
      model: cfg?.model,
      currentSmallOk: await beforeOk("small", cfg),
      currentBigOk: await beforeOk("big", cfg),
    });
    if (cfg?.small_model && pick.small === cfg.small_model) {
      say(`${mark(true)} lane already working (${boundDoctorRender(cfg.small_model, "small model", DOCTOR_RENDER_ID_MAX_CHARS)}) — nothing to fix`);
      if (json) printReport(before, true, { attempted: true, action: "none", reason: "lane already working" }, opts);
      return before.exitCode;
    }
    const { configPath } = saveSetupChoice({ root: ANUBIS_HOME, found, small: pick.small, big: pick.big });
    say(`${mark(true)} wrote ${boundDoctorRender(pick.small ?? "(none)", "small model", DOCTOR_RENDER_ID_MAX_CHARS)} → ${boundDoctorRender(configPath, "config path", DOCTOR_RENDER_PROSE_MAX_CHARS)}`);
    const after = await doctorReport();
    say(`\n${BRAND.proseName} doctor (after fix) — exit ${after.exitCode}`);
    if (json) printReport(after, true, { attempted: true, action: "wrote-config", configPath }, opts);
    else printReport(after, false, undefined, opts);
    return after.exitCode;
  } catch (e) {
    console.error(`${BRAND.proseName} doctor --fix failed: ${boundDoctorRender(String(e), "error", DOCTOR_RENDER_PROSE_MAX_CHARS)}`);
    if (json) printReport(before, true, { attempted: true, action: "failed", reason: String(e) }, opts);
    return classifyError(e);
  }
}

/** Was the given lane already working before --fix ran? One cheap ping. */
async function beforeOk(which: "small" | "big", cfg: { small_model?: string; model?: string } | null): Promise<boolean> {
  const lane = which === "small" ? cfg?.small_model : cfg?.model;
  if (!lane) return false;
  const { pingUrl } = await import("../../anubis/src/ping.ts");
  const { providerUrlForLane } = await import("./setup.ts");
  return (await pingUrl(which, providerUrlForLane(process.env as Record<string, string>, lane), 3000)).ok;
}

/**
 * Structured doctor report (P4.5). Checks carry names/status/fixes only —
 * never key material or env values — so `--json` output is safe to paste
 * into an issue. The text report is rendered from the same data.
 */
export async function doctorReport(): Promise<DoctorReport> {
  const { RA_VERSION } = await import("../../anubis/src/version.ts");
  const checks: DoctorCheck[] = [];
  const lines: string[] = [`${BRAND.proseName} doctor v${RA_VERSION}`];
  let ok = true;
  const { statusPrefix } = await import("./tui/chrome.ts");
  const ascii = process.env.RA_ASCII === "1" || process.env.RA_ASCII === "true" || process.env.TERM === "dumb";
  const marks = { pass: statusPrefix("ok", ascii).glyph, fail: statusPrefix("error", ascii).glyph, idle: statusPrefix("info", ascii).glyph };
  /** ASCII mode: keep the whole doctor output plain-ASCII (§4.3 mapping). */
  const say = (line: string) => lines.push(
    ascii
      ? line.replace(/✓/g, marks.pass).replace(/✗/g, marks.fail).replace(/○/g, marks.idle).replace(/→/g, "->").replace(/⚠/g, "!").replace(/·/g, "-").replace(/≤/g, "<=").replace(/—/g, "--")
      : line,
  );
  const check = (id: string, name: string, pass: boolean, fix: string, endpointClass?: EndpointFailureClass) => {
    checks.push({ id, category: categoryForCheck(id), name, status: pass ? "pass" : "fail", ...(pass ? {} : { fix }), ...(!pass && endpointClass ? { endpointClass } : {}) });
    say(`${pass ? marks.pass : marks.fail} ${name}`);
    if (!pass) {
      say(`  → ${fix}`);
      ok = false;
    }
  };
  const info = (id: string, name: string, detail?: string) => {
    checks.push({ id, category: categoryForCheck(id), name, status: "info", ...(detail ? { detail } : {}) });
  };

  check("runtime.bun", "bun installed", !!Bun.version, `re-run the ${BRAND.proseName} one-liner installer (pinned, checksum-verified bun bootstrap), or install Bun from https://bun.sh/docs/installation`);
  check("install.ra-home", `${BRAND.proseName} home`, existsSync(ANUBIS_HOME), "re-run ./install");
  check("config.ra-json", "ra.json", existsSync(`${ANUBIS_HOME}/ra.json`), "missing config");

  loadEnv(ANUBIS_HOME);
  let config: import("../../anubis/src/config.ts").RaConfig | null = null;
  try { config = (await import("../../anubis/src/config.ts")).loadRaConfig(ANUBIS_HOME); } catch { config = null; }

  // Config validity (P4.5): schema errors are named by `ra config
  // validate`; doctor surfaces the first one as the fix line.
  try {
    const { inspectConfig } = await import("./config-cli.ts");
    const insp = inspectConfig({ root: ANUBIS_HOME, cwd: process.cwd() });
    const errors = insp.issues.filter((i) => i.severity === "error");
    const warnings = insp.issues.filter((i) => i.severity === "warning");
    check(
      "config.valid",
      "config valid",
      errors.length === 0,
      errors.length ? `${errors[0]!.file} ${errors[0]!.message} — run \`ra config validate\`` : "",
    );
    if (warnings.length) info("config.warnings", "config warnings", warnings.map((w) => w.message).join("; "));
  } catch {
    check("config.valid", "config valid", false, "run `ra config validate`");
  }
  // User themes (W1-m residual): refused ~/.ra/themes/*.json files
  // are named here instead of silently never appearing in the picker.
  try {
    const { loadUserThemes } = await import("../../anubis/src/ui.ts");
    for (const c of userThemeDoctorChecks(loadUserThemes())) {
      checks.push(c);
      const mark = c.status === "pass" ? marks.pass : c.status === "fail" ? marks.fail : marks.idle;
      say(`${mark} ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
      if (c.status === "fail") {
        if (c.fix) say(`  → ${c.fix}`);
        ok = false;
      }
    }
  } catch {
    const c: DoctorCheck = {
      id: "config.user-themes",
      category: "config",
      name: "user themes",
      status: "info",
      detail: "user themes could not be read — treating as none (builtin themes unaffected)",
    };
    checks.push(c);
    say(`${marks.idle} ${c.name} — ${c.detail}`);
  }

  const { profileNotableRegex } = await import("../../anubis/src/ping.ts");
  const notable = profileNotableRegex(config ?? undefined);

  try {
    const { pingAll, formatPings } = await import("../../anubis/src/ping.ts");
    const pings = await pingAll(process.env as Record<string, string>, config ?? undefined);
    say(formatPings(pings, config?.small_model));
    const lan = pings.find((p) => p.name !== "local" && p.name !== "cloud");
    const local = pings.find((p) => p.name === "local");
    // Small is reachable if EITHER the LAN box or localhost is up (fallback chain).
    const smallOk = !!(lan?.ok || local?.ok);
    // P10.6(c): name the failure class + plain action, scrubbed.
    const failedPing = [lan, local].find((p) => p && !p.ok);
    const pingFailure = !smallOk && failedPing
      ? classifyEndpointFailure({
          status: /^HTTP (\d{3})$/.exec(failedPing.error ?? "") ? Number(/^HTTP (\d{3})$/.exec(failedPing.error ?? "")![1]) : undefined,
          message: failedPing.error ?? "",
        })
      : undefined;
    check(
      "network.ollama-small",
      "Ollama small reachable",
      smallOk,
      pingFailure
        ? `[${pingFailure.class}] ${pingFailure.message} Action: start ollama on your LAN server (OLLAMA_LAN_URL) or localhost. ${pingFailure.action}`
        : "start ollama on your LAN server (OLLAMA_LAN_URL) or localhost",
      pingFailure?.class,
    );
  } catch (e) {
    const f = classifyDoctorEndpointError(e);
    check("network.ollama-ping", "Ollama ping", false, `[${f.class}] ${f.message} Action: ${f.action}`, f.class);
  }

  try {
    const small = await pickOllamaEndpoint(process.env as Record<string, string>);
    const { hostTag } = await import("../../anubis/src/tui.ts");
    const host = hostTag(small.baseURL, small.kind);
    const hasSmall = small.availableModels.some((m) => notable.test(m));
    check(
      "models.small",
      `Small Ollama (@${host}, ${small.availableModels.length} models${hasSmall ? ", profile model present" : ""})`,
      small.availableModels.length > 0,
      "start ollama on your LAN server (see OLLAMA_LAN_URL in anubis/.env) or localhost",
    );
    if (config?.small_model && hasSmall && !small.availableModels.includes(config.small_model.split("/").pop()!)) {
      say(`  ⚠ configured small model "${config.small_model}" not seen on @${host} — pull it or point small_model at a listed model`);
    }
    // Context registry (ra.78): show each model's USABLE window (probed max
    // clamped by the num_ctx server cap), not the nominal marketing number.
    try {
      const { contextPolicy, formatContext, modelMaxContextLive, usableContext, assessLocalContextFloor } = await import("../../anubis/src/context-limits.ts");
      const policy = contextPolicy(config ?? {});
      say(`○ adaptive context ${policy.adaptive ? "ON" : "OFF"} · low/critical ${Math.round(policy.lowWatermark * 100)}%/${Math.round(policy.criticalWatermark * 100)}% · continuations ≤${policy.resumeLimit}`);
      info("context.policy", "adaptive context", `${policy.adaptive ? "ON" : "OFF"} low/critical ${Math.round(policy.lowWatermark * 100)}%/${Math.round(policy.criticalWatermark * 100)}% continuations ≤${policy.resumeLimit}`);
      for (const m of small.availableModels.slice(0, 5)) {
        const max = await modelMaxContextLive(small, m, config ?? {});
        say(`    ${m} — ${formatContext(usableContext(max, m, small.kind, policy), max)}`);
        // Local context floor: served window vs the 64K floor, named
        // per model at discovery time (before any profile binds).
        const served = await small.showServedContext(m);
        const floor = assessLocalContextFloor({
          model: m, servedTokens: served.servedTokens, archTokens: served.archTokens,
          raCanRaise: !small.openaiCompat && policy.adaptive,
          ...(served.detail ? { detail: served.detail } : {}),
        });
        say(`      served ${served.servedTokens ?? "unknown"} (${served.source}) · local floor ${floor.verdict}${floor.verdict === "bind" ? "" : ` — ${floor.reason}`}`);
        info(`context.floor.${m}`, `local context floor ${m}`, `${floor.verdict} served=${served.servedTokens ?? "unknown"} source=${served.source} required=${floor.requiredTokens}`);
        // Local degraded-load warning (ROADMAP 796): a discovered
        // model whose profile requires a runtime feature stock
        // servers silently drop (LoopRes class) is named here at
        // discovery, before any bench number under-rates it.
        const { resolveHarness } = await import("./harness/matrix.ts");
        const { assessRuntimeFeatures, verifiedRuntimeFeatures } = await import("./harness/runtime-features.ts");
        const runtimeFeatures = assessRuntimeFeatures({
          profile: resolveHarness(m),
          model: m,
          lane: "local",
          verifiedFeatures: verifiedRuntimeFeatures(),
        });
        for (const warning of runtimeFeatures.warnings) {
          say(`      ⚠ ${warning.reason}`);
          info(`runtime.feature.${m}`, `local degraded-load ${m}`, warning.reason);
        }
      }
    } catch { /* registry display is best-effort */ }
  } catch (e) {
    const f = classifyDoctorEndpointError(e);
    check("models.small", "Small Ollama LAN / localhost", false, `[${f.class}] ${f.message} Action: set OLLAMA_LAN_URL in anubis/.env (e.g. http://your-lan-server:11434). ${f.action}`, f.class);
  }

  // Optional localhost fallback probe (only if LAN is different)
  const localUrl = process.env.OLLAMA_LOCAL_URL ?? "http://localhost:11434";
  const lanUrl = process.env.OLLAMA_LAN_URL ?? "http://localhost:11434";
  if (localUrl.replace(/\/$/, "") !== lanUrl.replace(/\/$/, "")) {
    try {
      const local = OllamaClient.fromLocal(localUrl);
      if (await local.probe(1500)) {
        const notableLocal = local.availableModels.filter((m) => notable.test(m));
        say(`○ localhost fallback OK (${notableLocal.length ? notableLocal.join(", ") : local.availableModels.length + " models"})`);
      } else {
        say("○ localhost fallback not running (optional)");
      }
    } catch {
      say("○ localhost fallback not running (optional)");
    }
  }

  if (process.env.OLLAMA_API_KEY) {
    try {
      const cloud = OllamaClient.fromEnv(process.env as Record<string, string>);
      const models = await cloud.listModels();
      check("models.cloud-big", `Ollama Cloud BIG (${models.length} models)`, models.length > 0, "check OLLAMA_API_KEY");
    } catch (e) {
      // P10.6(c): was raw String(e) — now class + plain action, scrubbed.
      const f = classifyDoctorEndpointError(e);
      check("models.cloud-big", "Ollama Cloud BIG", false, `[${f.class}] ${f.message} Action: ${f.action}${f.detail ? ` Detail: ${f.detail}` : ""}`, f.class);
    }
  } else {
    say("○ OLLAMA_API_KEY not set (needed for BIG / cloud models)");
    info("auth.ollama-api-key", "OLLAMA_API_KEY", "not set (needed for BIG / cloud models)");
  }

  if (!process.env.ZAI_API_KEY) {
    say("○ ZAI_API_KEY not set (optional)");
    info("auth.zai-api-key", "ZAI_API_KEY", "not set (optional)");
  }

  // P10.6(c): recorded endpoint health (last probe per provider/model).
  // Info only — recorded ≠ live, so it never fails doctor; class +
  // plain action + age/STALE named, detail scrubbed.
  try {
    const { latestProviderHealth } = await import("./provider-health.ts");
    for (const c of providerHealthDoctorChecks(latestProviderHealth())) {
      checks.push(c);
      say(`○ ${c.name}${c.endpointClass ? ` [${c.endpointClass}]` : ""}${c.detail ? ` — ${c.detail}` : ""}`);
    }
  } catch {
    const c: DoctorCheck = {
      id: "network.provider-health",
      category: "providers",
      name: "provider health (recorded)",
      status: "info",
      detail: "recorded health could not be read — treating as unrecorded (run `ra provider probe <name>`)",
    };
    checks.push(c);
    say(`○ ${c.name} — ${c.detail}`);
  }

  try {
    const { loadLastRun, formatLaneLine, formatIntentLine } = await import("../../anubis/src/last-run.ts");
    const last = loadLastRun();
    if (last?.timings?.length) {
      say(formatLaneLine(last));
      say(formatIntentLine(last));
      say("again: ra again --quick --verify");
      info("state.last-lane", "last run lane", formatLaneLine(last));
    } else {
      say(`○ no ${BRAND.proseName} lane yet (run ra demo or /quick)`);
      info("state.last-lane", "last run lane", "none yet");
    }
  } catch {
    /* ignore */
  }

  // Harness (P5.4): the matrix loads, the offline smoke gate passes, and
  // every configured model resolves to a profile (exact/alias/inferred).
  try {
    const { HARNESS_PROFILES } = await import("./harness/matrix.ts");
    const { runHarnessSmoke } = await import("./harness/smoke.ts");
    const smoke = runHarnessSmoke();
    check(
      "harness.smoke",
      `harness smoke (${smoke.totals.passed}/${smoke.totals.checks} checks, ${HARNESS_PROFILES.length} profiles)`,
      smoke.ok,
      "run `ra harness smoke` for the failing profiles",
    );
    const { resolveRunHarness } = await import("./harness/wiring.ts");
    const models = [config?.model, config?.small_model].filter((m): m is string => !!m);
    // P10.1: show the generic-default decision, not just the winner.
    const resolved = models.map((m) => {
      const r = resolveRunHarness(m);
      return `${m} → ${r.profile.id} (${r.source}; candidate ${r.selection.candidateId} fp ${r.selection.fingerprint}${r.selection.experimental ? "; EXPERIMENTAL" : ""})`;
    });
    info("harness.resolve", "configured models resolve", resolved.length ? resolved.join("; ") : "no models configured");
  } catch (e) {
    check("harness.smoke", "harness smoke", false, `harness matrix failed to load: ${String(e instanceof Error ? e.message : e).slice(0, 160)}`);
  }

  // Packs (P5.4): every pack in packs/ validates; a broken pack is a
  // config-class failure (fix the file, then re-run).
  try {
    const { loadPacks } = await import("./packs/pack.ts");
    const loaded = loadPacks();
    const total = loaded.packs.length + loaded.failures.length;
    if (!total) {
      info("packs.valid", "project packs", "no packs found");
    } else {
      check(
        "packs.valid",
        `project packs (${loaded.packs.length}/${total} valid)`,
        loaded.failures.length === 0,
        loaded.failures.length ? `${loaded.failures[0]!.file}: ${loaded.failures[0]!.errors[0]} — run \`ra pack validate\`` : "",
      );
    }
  } catch (e) {
    check("packs.valid", "project packs", false, `pack load failed: ${String(e instanceof Error ? e.message : e).slice(0, 160)}`);
  }

  // Hooks (P5.4): ra.json hook definitions validate (same validator as
  // `ra hooks validate` and the runtime, so doctor cannot disagree).
  try {
    const { validateHooksConfig } = await import("./hooks/config.ts");
    const { hooks, errors } = validateHooksConfig(config?.hooks);
    check(
      "hooks.valid",
      `lifecycle hooks (${hooks.length} configured)`,
      errors.length === 0,
      errors.length ? `${errors[0]} — run \`ra hooks validate\`` : "",
    );
  } catch (e) {
    check("hooks.valid", "lifecycle hooks", false, `hook validation failed: ${String(e instanceof Error ? e.message : e).slice(0, 160)}`);
  }

  return { ok, version: RA_VERSION, exitCode: doctorExitCode(checks), checks, lines };
}
