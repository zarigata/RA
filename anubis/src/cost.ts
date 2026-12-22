// src/cost.ts — cost-tracker estimation + ~/.ra/usage.json persistence
// Prices in USD per million tokens. Local/LAN = free.

import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { readJsonFileBounded } from "../../ra/src/server/bounded-json.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { BRAND } from "../../ra/src/brand.ts";
import { capRenderField, renderArr, renderNum, renderOmitted, RENDER_ITEMS_MAX } from "./truncate.ts";

export interface ModelPrice {
  in: number;
  out: number;
}

const PRICE_TABLE: Record<string, ModelPrice> = {
  "anthropic/claude-sonnet-4-5": { in: 3, out: 15 },
  "anthropic/claude-opus-4-5": { in: 15, out: 75 },
  "anthropic/claude-haiku-4-5": { in: 1, out: 5 },
  // Native AnthropicClient result ids (claude/<model>)
  "claude/claude-sonnet-4-5": { in: 3, out: 15 },
  "claude/claude-opus-4-5": { in: 15, out: 75 },
  "claude/claude-haiku-4-5": { in: 1, out: 5 },
  "google/gemini-2.5-pro": { in: 1.25, out: 10 },
  "google/gemini-2.5-flash": { in: 0.075, out: 0.3 },
  "openai/gpt-5": { in: 1.25, out: 10 },
  "openai/o3-mini": { in: 1.1, out: 4.4 },
  "zai/glm-4.6": { in: 0.6, out: 2.2 },
  // Ollama Cloud — rough; subscription often applies
  "ollama-cloud/glm-5.2": { in: 0, out: 0 },
};

/**
 * Price-table freshness (P6.4): every derived cost figure must say how
 * old the prices behind it are. AS_OF is PROVISIONAL — no verification
 * date was recorded with the table, so this is the last date repo
 * evidence shows a price entry being added/changed (git blame:
 * claude/* aliases 2026-11-10, core entries 2026-11-07), NOT a claim
 * the prices were re-checked against providers then. Refresh cadence:
 * re-verify entries against provider pricing and bump AS_OF in the
 * same commit; past the threshold every surface labels costs stale.
 */
export const PRICE_TABLE_AS_OF = "2026-11-10";
/** PROVISIONAL staleness threshold: older than this many days = stale. */
export const PRICE_TABLE_STALE_AFTER_DAYS = 30;

export type PriceTableState = "fresh" | "stale" | "future" | "unknown";

export interface PriceTableFreshness {
  /** ISO date the table is dated, or null when missing/invalid. */
  asOf: string | null;
  /** Whole days from asOf to now (negative when asOf is future). */
  ageDays: number | null;
  staleAfterDays: number;
  state: PriceTableState;
  /** True unless proven fresh — unknown/future never read as fresh. */
  stale: boolean;
  /** Advanced label: exact date + state + age/threshold. */
  label: string;
  /** Compact label for the Band stat sub-line (no truncation). */
  shortLabel: string;
  /** Starter plain-words label: no ISO date, no operator vocabulary. */
  plainLabel: string;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Strict YYYY-MM-DD → UTC ms, or null (rejects 2026-02-30, junk, non-strings). */
function parseAsOf(asOf: unknown): number | null {
  if (typeof asOf !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(asOf.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return ms;
}

export function priceTableFreshness(
  now: number = Date.now(),
  asOf: unknown = PRICE_TABLE_AS_OF,
  staleAfterDays: number = PRICE_TABLE_STALE_AFTER_DAYS,
): PriceTableFreshness {
  const threshold = Number.isFinite(staleAfterDays) && staleAfterDays >= 0 ? Math.floor(staleAfterDays) : PRICE_TABLE_STALE_AFTER_DAYS;
  const asOfMs = parseAsOf(asOf);
  if (asOfMs === null || !Number.isFinite(now)) {
    return {
      asOf: null, ageDays: null, staleAfterDays: threshold, state: "unknown", stale: true,
      label: "price table date unknown · treat costs as stale",
      shortLabel: "price date unknown · stale",
      plainLabel: "We do not know how old the price list behind this cost is, so treat it as a rough guide.",
    };
  }
  const iso = new Date(asOfMs).toISOString().slice(0, 10);
  const plainDate = `${new Date(asOfMs).getUTCDate()} ${MONTHS[new Date(asOfMs).getUTCMonth()]} ${new Date(asOfMs).getUTCFullYear()}`;
  const ageDays = Math.floor((now - asOfMs) / 86_400_000);
  if (ageDays < 0) {
    return {
      asOf: iso, ageDays, staleAfterDays: threshold, state: "future", stale: true,
      label: `price table ${iso} · date is in the future — check it`,
      shortLabel: `prices ${iso} · future date`,
      plainLabel: `The price list behind this cost is dated ${plainDate}, which has not happened yet, so treat the cost as a rough guide.`,
    };
  }
  const stale = ageDays > threshold;
  return {
    asOf: iso, ageDays, staleAfterDays: threshold, state: stale ? "stale" : "fresh", stale,
    label: stale
      ? `price table ${iso} · stale (${ageDays}d old, >${threshold}d)`
      : `price table ${iso} · fresh (${ageDays}d old)`,
    shortLabel: `prices ${iso} · ${stale ? "stale" : "fresh"} ${ageDays}d`,
    plainLabel: stale
      ? `Worked out from a price list dated ${plainDate} — that is a while ago, so treat this cost as a rough guide.`
      : `Worked out from a price list dated ${plainDate}.`,
  };
}

const FREE_PREFIXES = ["ollama/", "ollama-lan/", "lmstudio/", "lmstudio-lan/", "llamacpp/", "llamacpp-lan/"];

export function isFree(model: string): boolean {
  // W1-m summary/timings/cost delegates (2026-12-22): hostile
  // model shapes (null/number from a mangled store or direct
  // caller) threw here and in every delegate below. Non-string
  // model = unpriced, never a throw; normal models identical.
  return typeof model === "string" && FREE_PREFIXES.some((p) => model.startsWith(p));
}

// ---- config-driven price overrides (per-provider pricing, D2) ----

/** User-facing pricing shape: USD per million tokens. */
export interface PricingEntry {
  input_per_m?: number;
  output_per_m?: number;
}

/** Registered price overrides (keyed `provider/model`); consulted before the static table. */
let priceOverrides: Record<string, ModelPrice> = {};

export function setPriceOverrides(map: Record<string, ModelPrice>): void {
  // Normalize at registration: a hostile map (null, string/NaN/
  // Infinity/negative prices) previously threw in priceFor or
  // produced NaN/Infinity costs (JSON null in cost --json).
  const out: Record<string, ModelPrice> = {};
  if (map && typeof map === "object" && !Array.isArray(map)) {
    for (const [key, v] of Object.entries(map)) {
      if (!key || !v || typeof v !== "object") continue;
      const i = (v as ModelPrice).in, o = (v as ModelPrice).out;
      if (typeof i === "number" && Number.isFinite(i) && i >= 0 &&
          typeof o === "number" && Number.isFinite(o) && o >= 0) out[key] = { in: i, out: o };
    }
  }
  priceOverrides = out;
}

/** Test hygiene: drop registered overrides. */
export function clearPriceOverrides(): void {
  priceOverrides = {};
}

/**
 * Build the override map from ra.json. Sources (later wins):
 *   1. `provider.<name>.options.pricing {input_per_m, output_per_m}` —
 *      default for every model under that provider;
 *   2. `provider.<name>.models.<id>.cost {input, output}` — per-model
 *      (schema identical to opencode.json providers);
 *   3. top-level `pricing: {"provider/model": {input_per_m, output_per_m}}`.
 * Pure; malformed entries are skipped, never thrown.
 */
export function priceOverridesFromConfig(config: {
  provider?: unknown;
  pricing?: Record<string, PricingEntry>;
}): Record<string, ModelPrice> {
  const out: Record<string, ModelPrice> = {};
  if (!config || typeof config !== "object" || Array.isArray(config)) return out;
  const add = (key: string, i: unknown, o: unknown) => {
    const inPerM = Number(i);
    const outPerM = Number(o);
    if (Number.isFinite(inPerM) && inPerM >= 0 && Number.isFinite(outPerM) && outPerM >= 0 && (inPerM > 0 || outPerM > 0)) {
      out[key] = { in: inPerM, out: outPerM };
    }
  };
  const providers = (config.provider && typeof config.provider === "object" && !Array.isArray(config.provider)
    ? config.provider : {}) as Record<string, {
    options?: { pricing?: PricingEntry };
    models?: Record<string, { cost?: { input?: number; output?: number } }>;
  }>;
  for (const [name, def] of Object.entries(providers)) {
    if (!def || typeof def !== "object") continue;
    const perProvider = def.options?.pricing;
    const models = def.models && typeof def.models === "object" && !Array.isArray(def.models) ? def.models : {};
    for (const [id, model] of Object.entries(models)) {
      if (perProvider) add(`${name}/${id}`, perProvider.input_per_m, perProvider.output_per_m);
      if (model?.cost) add(`${name}/${id}`, model.cost.input, model.cost.output);
    }
  }
  const pricing = config.pricing && typeof config.pricing === "object" && !Array.isArray(config.pricing) ? config.pricing : {};
  for (const [key, p] of Object.entries(pricing)) add(key, p?.input_per_m, p?.output_per_m);
  return out;
}

export function priceFor(model: string): ModelPrice {
  if (typeof model !== "string" || !model) return { in: 0, out: 0 };
  if (isFree(model)) return { in: 0, out: 0 };
  if (priceOverrides[model]) return priceOverrides[model]!;
  const table = PRICE_TABLE[model];
  if (table) return table;
  // ponytail: bare-suffix match so tagged usage rows (e.g. ollama-cloud/<id>,
  // recorded when a custom provider reports a bare model id) still find their
  // provider/<id> override; first key wins — two providers sharing a bare id collide.
  const bare = model.split("/").pop()!;
  for (const key of Object.keys(priceOverrides)) {
    if (key === bare || key.endsWith(`/${bare}`)) return priceOverrides[key]!;
  }
  return { in: 0, out: 0 };
}

export function estimateCost(model: string, inputTokens: number, outputTokens: number): number {
  const p = priceFor(model);
  // Hostile counters (string/NaN/Infinity/negative) read as 0 —
  // never NaN/Infinity cost (JSON null, $Infinity totals); absurd
  // price x tokens saturates finite (PROVISIONAL cap).
  const cost = (finiteNonNeg(inputTokens) / 1e6) * p.in + (finiteNonNeg(outputTokens) / 1e6) * p.out;
  return Number.isFinite(cost) ? Math.min(cost, Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
}

/**
 * True for cloud models priced at zero — usage is covered by the Ollama
 * subscription rather than billed per token. Displayed as "subscription"
 * instead of a misleading $0.000000.
 */
export function isSubscriptionCovered(model: string): boolean {
  if (typeof model !== "string" || !model.startsWith("ollama-cloud/")) return false;
  const p = priceFor(model);
  return p.in === 0 && p.out === 0;
}

/** Format a model's cost, annotating subscription-covered usage. */
export function formatCost(model: string, cost: number): string {
  if (isSubscriptionCovered(model)) return "subscription";
  return typeof cost === "number" && Number.isFinite(cost) ? `$${cost.toFixed(6)}` : "cost unknown";
}

export interface UsageEntry {
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Harness profile in force for this model's usage (P4.4, last writer wins). */
  profile?: string;
}

export interface CostReport {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  profile?: string;
}

export function buildReport(usage: Record<string, UsageEntry>): CostReport[] {
  // W1-m warm/status delegates (2026-12-22): hostile ledger shapes
  // (null usage/entry, string/NaN counters) threw or passed whole
  // into status/cost renders + --json. Normalize like loadUsageJson;
  // normal ledgers byte-identical.
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return [];
  return Object.entries(usage).map(([model, raw]) => {
    const u = (raw && typeof raw === "object" ? raw : {}) as Partial<UsageEntry>;
    const inputTokens = finiteNonNeg(u.inputTokens);
    const outputTokens = finiteNonNeg(u.outputTokens);
    return {
      model,
      inputTokens,
      outputTokens,
      cost: estimateCost(model, inputTokens, outputTokens),
      ...(typeof u.profile === "string" && u.profile ? { profile: u.profile } : {}),
    };
  });
}

export function formatReport(reports: CostReport[], now: number = Date.now()): string {
  const all = renderArr<CostReport>(reports);
  if (all.length === 0) return "No usage recorded.";
  const lines = all.slice(0, RENDER_ITEMS_MAX).map(
    (r) =>
      `${capRenderField(r.model)}: ${renderNum(r.inputTokens)} in / ${renderNum(r.outputTokens)} out — ${formatCost(r.model, r.cost)}`,
  );
  const omitted = renderOmitted(all.length, RENDER_ITEMS_MAX, "models");
  if (omitted) lines.push(omitted);
  const billable = all.filter((r) => !isSubscriptionCovered(r.model));
  // A non-finite row cost or an overflowing sum must read unknown,
  // never $Infinity or a silent 0 undercount (W1-m 2026-12-22).
  const totalKnown = billable.every((r) => typeof r.cost === "number" && Number.isFinite(r.cost));
  const total = billable.reduce((s, r) => s + renderNum(r.cost), 0);
  const subCount = all.length - billable.length;
  lines.push(`TOTAL: ${totalKnown && Number.isFinite(total) ? `$${total.toFixed(6)}` : "cost unknown"}${subCount ? ` (+${subCount} subscription-covered model${subCount > 1 ? "s" : ""})` : ""}`);
  lines.push(`Costs are ${priceTableFreshness(now).label}; your provider bill is the source of truth.`);
  return lines.join("\n");
}

export function usagePath(): string {
  // RA_USAGE_PATH override (same convention as RA_LATENCY_PATH /
  // RA_BUDGETS_PATH / RA_QUOTA_PATH): Bun's os.homedir() ignores
  // runtime HOME changes, so tests and sandboxed runs need an
  // explicit path to isolate the spend ledger.
  return process.env.RA_USAGE_PATH ?? join(homedir(), ".ra", "usage.json");
}

/**
 * Atomic write helper (F6, Wave 3c): tmp file + rename in the same directory,
 * the pattern saveRaConfig already uses for ra.json. rename(2) is atomic, so
 * a concurrent reader never observes a half-written file — it sees either the
 * old or the new JSON.
 */
export function writeJsonAtomic(path: string, data: unknown): void {
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  renameSync(tmp, path);
}

export function loadUsage(): Record<string, UsageEntry> {
  return loadUsageJson(usagePath());
}

/**
 * Tolerant JSON read (F6, Wave 3c): corrupt content (a torn or hand-mangled
 * file) is moved aside to `<path>.corrupt-<ms>` and accounting starts fresh —
 * cost reporting never crashes. A valid-but-non-object file also resets.
 * ponytail: concurrent processes still race read-modify-write (last writer
 * wins per row); the atomic write narrows the window to lost updates, it
 * cannot produce corrupt rows. Full fix = lock file or per-process merge.
 */
const finiteNonNeg = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(v, Number.MAX_SAFE_INTEGER) : 0;

/**
 * Hostile-input-proof one token count (ROADMAP 509 residual): NaN /
 * Infinity / negative / non-number read as 0, fractional ceils (never
 * under-count spend), absurd counts cap at MAX_SAFE_INTEGER. The old
 * bitwise coercion wrapped counts above 2^31 negative, so the max(0, …)
 * guard silently erased real spend from the ledgers.
 */
export function sanitiseTokenCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(Math.ceil(value), Number.MAX_SAFE_INTEGER);
}

/** Saturating token sum: totals stay exact integers, never wrap. */
export function addTokenCounts(a: number, b: number): number {
  return Math.min(sanitiseTokenCount(a) + sanitiseTokenCount(b), Number.MAX_SAFE_INTEGER);
}

/** Normalize one usage entry; wrong-typed counters become 0, never NaN/string-concat. */
function normalizeUsageEntry(model: string, raw: unknown): UsageEntry {
  const e = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    model,
    inputTokens: finiteNonNeg(e.inputTokens),
    outputTokens: finiteNonNeg(e.outputTokens),
    ...(typeof e.profile === "string" ? { profile: e.profile } : {}),
  };
}

/** W1-m residual (2026-12-21, PROVISIONAL): usage ledgers read whole
 *  unbounded. Oversize/non-regular takes the existing corrupt path
 *  (backed up by name, fresh start) — never OOM, never fifo-block. */
export const USAGE_LEDGER_MAX_BYTES = 16 * 1024 * 1024;

export function loadUsageJson(path: string): Record<string, UsageEntry> {
  const bounded = readJsonFileBounded(path, USAGE_LEDGER_MAX_BYTES);
  if (!bounded.ok) {
    if (bounded.reason === "missing") return {};
    return backupCorrupt(path, `${bounded.reason}${bounded.size !== undefined ? ` (${bounded.size} bytes, cap ${USAGE_LEDGER_MAX_BYTES})` : ""}`);
  }
  try {
    const parsed = bounded.value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return backupCorrupt(path, `top-level ${Array.isArray(parsed) ? "array" : typeof parsed}`);
    }
    const out: Record<string, UsageEntry> = {};
    for (const [model, entry] of Object.entries(parsed as Record<string, unknown>)) {
      out[model] = normalizeUsageEntry(model, entry);
    }
    return out;
  } catch (e) {
    return backupCorrupt(path, String(e instanceof Error ? e.message : e).slice(0, 120));
  }
}

function backupCorrupt(path: string, reason: string): Record<string, UsageEntry> {
  try {
    renameSync(path, `${path}.corrupt-${Date.now()}`);
  } catch { /* best-effort backup; a fresh file replaces it on next save */ }
  console.warn(`${BRAND.proseName} usage: ${path} was corrupt (${reason}) — backed up, starting fresh.`);
  return {};
}

const saveWarned = new Set<string>();

/**
 * Best-effort ledger save (W2): accounting must never crash a run.
 * A read-only ~/.ra degrades to in-memory accounting with one named
 * warning per path per process — never a crash-loop, never silent.
 */
function saveLedgerBestEffort(path: string, data: unknown, label: string): void {
  try {
    writeJsonAtomic(path, data);
  } catch (e) {
    if (!saveWarned.has(path)) {
      saveWarned.add(path);
      console.warn(`${BRAND.proseName} ${label}: cannot write ${path} (${e instanceof Error ? e.message : String(e)}) — accounting continues in-memory; fix permissions to persist.`);
    }
  }
}

export function saveUsage(usage: Record<string, UsageEntry>): void {
  saveLedgerBestEffort(usagePath(), usage, "usage");
}

export function clearUsage(): void {
  saveUsage({});
}

export interface SessionUsage {
  session: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cost: number;
}

/**
 * Break down per-session usage into a flat list. Reads the session-usage store
 * (populated when `recordChatUsage` is called with a session key).
 */
export function sessionUsage(data: Record<string, Record<string, UsageEntry>> = loadSessionUsage()): SessionUsage[] {
  const out: SessionUsage[] = [];
  if (!data || typeof data !== "object") return out;
  for (const [session, perModel] of Object.entries(data)) {
    if (!perModel || typeof perModel !== "object" || Array.isArray(perModel)) continue;
    for (const [model, raw] of Object.entries(perModel)) {
      const u = normalizeUsageEntry(model, raw);
      out.push({
        session,
        model,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        cost: estimateCost(model, u.inputTokens, u.outputTokens),
      });
    }
  }
  return out;
}

/** Format a per-session/per-model cost dashboard. */
export function formatSessionUsage(rows: SessionUsage[], now: number = Date.now()): string {
  const all = renderArr<SessionUsage>(rows);
  if (!all.length) return "No usage recorded.";
  const lines = all.slice(0, RENDER_ITEMS_MAX).map(
    (r) => `${capRenderField(r.session)} · ${capRenderField(r.model)}: ${renderNum(r.inputTokens)} in / ${renderNum(r.outputTokens)} out — ${typeof r.cost === "number" && Number.isFinite(r.cost) ? `$${r.cost.toFixed(6)}` : "cost unknown"}`,
  );
  const omitted = renderOmitted(all.length, RENDER_ITEMS_MAX, "rows");
  if (omitted) lines.push(omitted);
  const totalKnown = all.every((r) => typeof r.cost === "number" && Number.isFinite(r.cost));
  const total = all.reduce((s, r) => s + renderNum(r.cost), 0);
  lines.push(`TOTAL: ${totalKnown && Number.isFinite(total) ? `$${total.toFixed(6)}` : "cost unknown"}`);
  lines.push(`Costs are ${priceTableFreshness(now).label}; your provider bill is the source of truth.`);
  return lines.join("\n");
}

/** Tag bare model id with provider for free/paid classification */
export function tagModel(model: string, cloud: boolean): string {
  if (typeof model !== "string" || !model) return "";
  if (model.includes("/")) return model;
  return cloud ? `ollama-cloud/${model}` : `ollama-lan/${model}`;
}

export function addUsage(
  model: string,
  inputTokens: number,
  outputTokens: number,
  usage = loadUsage(),
  profile?: string,
): Record<string, UsageEntry> {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) usage = {};
  if (typeof model !== "string" || !model) return usage;
  const cur = normalizeUsageEntry(model, usage[model]);
  cur.inputTokens = addTokenCounts(cur.inputTokens, inputTokens);
  cur.outputTokens = addTokenCounts(cur.outputTokens, outputTokens);
  if (typeof profile === "string" && profile) cur.profile = profile;
  usage[model] = cur;
  saveUsage(usage);
  return usage;
}

/** ~4 chars/token heuristic when a provider omits usage (shared with the context ledger). */
export function estimateTokensFromChars(chars: number): number {
  return Math.ceil(chars / 4);
}

export function recordChatUsage(
  model: string,
  cloud: boolean,
  usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null,
  approxChars?: { in: number; out: number },
  session?: string,
  /** Harness profile id in force for this attempt (P4.4 cost/latency logging). */
  profileId?: string,
): void {
  const tagged = tagModel(model, cloud);
  if (!tagged) return;
  const u = usage && typeof usage === "object" ? usage : null;
  let inn = sanitiseTokenCount(u?.prompt_tokens);
  let out = sanitiseTokenCount(u?.completion_tokens);
  if (!inn && !out && approxChars && typeof approxChars === "object") {
    inn = sanitiseTokenCount(estimateTokensFromChars(finiteNonNeg(approxChars.in)));
    out = sanitiseTokenCount(estimateTokensFromChars(finiteNonNeg(approxChars.out)));
  }
  if (inn || out) addUsage(tagged, inn, out, loadUsage(), profileId);
  if (typeof session === "string" && session && (inn || out)) recordSessionUsage(session, tagged, inn, out);
}

const SESSION_USAGE_PATH = () => join(homedir(), ".ra", "session-usage.json");

export function loadSessionUsage(): Record<string, Record<string, UsageEntry>> {
  const p = SESSION_USAGE_PATH();
  const bounded = readJsonFileBounded(p, USAGE_LEDGER_MAX_BYTES);
  if (!bounded.ok) {
    if (bounded.reason !== "missing")
      console.warn(`${BRAND.proseName} usage: ${p} refused (${bounded.reason}${bounded.size !== undefined ? `, ${bounded.size} bytes, cap ${USAGE_LEDGER_MAX_BYTES}` : ""}) — session accounting starts fresh (file left in place).`);
    return {};
  }
  try {
    const parsed: unknown = bounded.value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.warn(`${BRAND.proseName} usage: ${p} has an unusable shape — session accounting starts fresh (file left in place).`);
      return {};
    }
    const out: Record<string, Record<string, UsageEntry>> = {};
    for (const [session, perModel] of Object.entries(parsed as Record<string, unknown>)) {
      if (!perModel || typeof perModel !== "object" || Array.isArray(perModel)) continue;
      const rows: Record<string, UsageEntry> = {};
      for (const [model, entry] of Object.entries(perModel as Record<string, unknown>)) {
        rows[model] = normalizeUsageEntry(model, entry);
      }
      out[session] = rows;
    }
    return out;
  } catch (e) {
    console.warn(`${BRAND.proseName} usage: ${p} was corrupt (${String(e instanceof Error ? e.message : e).slice(0, 80)}) — session accounting starts fresh (file left in place).`);
    return {};
  }
}

export function saveSessionUsage(data: Record<string, Record<string, UsageEntry>>): void {
  saveLedgerBestEffort(SESSION_USAGE_PATH(), data, "usage");
}

function recordSessionUsage(session: string, model: string, inputTokens: number, outputTokens: number): void {
  const data = loadSessionUsage();
  const perModel = data[session] ?? {};
  const cur = perModel[model] ?? { model, inputTokens: 0, outputTokens: 0 };
  cur.inputTokens = addTokenCounts(cur.inputTokens, inputTokens);
  cur.outputTokens = addTokenCounts(cur.outputTokens, outputTokens);
  perModel[model] = cur;
  data[session] = perModel;
  saveSessionUsage(data);
}
