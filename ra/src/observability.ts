// observability.ts — intelligence observability snapshot (P7 M5, §15).
//
// One real-data snapshot behind the Board Intelligence section and
// `ra intelligence observe`: active level+model, local vs cloud,
// current objective, retries, escalation reasons (journal kinds
// escalation*), budget burn (usage lanes + intelligence budgets),
// memories retrieved (memory-hit journal), tribunal verdicts, model
// success rates (capability registry), provider health (probe
// records with staleness), hardware, and "why this model" (the
// routing journal's latest decision, formatted). No simulated
// metrics: every field traces to a journal record, registry record,
// ledger, or OS fact; absent data renders as absent.

import type { RaConfig } from "../../anubis/src/config.ts";
import type { CapabilityRegistry } from "./capability-registry.ts";
import type { ExperienceStore } from "./experience-store.ts";
import { detectHardware, formatHardware, type HardwareInfo } from "./hardware.ts";
import { endpointClassForModel, LEVELS, LEVEL_INDEX, resolveIntelligence, type ResolvedIntelligence } from "./intelligence-config.ts";
import { formatProviderHealth, latestProviderHealth, providerHealthPath, type ProviderHealthRow } from "./provider-health.ts";
import { formatJournalRecord, type RoutingJournal, type RoutingJournalRecord } from "./routing-journal.ts";
import { levelDisplayName } from "../../anubis/src/ui.ts";
import { BRAND } from "./brand.ts";

export interface LaneBurn {
  lane: string;
  usedTokens: number;
  capTokens: number | null;
  fraction: number;
  requests: number;
}

export interface IntelligenceSnapshot {
  generatedAt: string;
  mode: string;
  modeSource: string;
  cloudAuthorized: boolean;
  configured: boolean;
  tiers: Array<{ level: string; index: number; model: string | null; source: string; endpointClass: "local" | "external" | "none"; allowCloud?: boolean }>;
  /** Latest routing decision: the active level/model/objective. */
  active: { level: string; model: string | null; localOrCloud: string; objective: string; at: string } | null;
  /** "Why this model" — formatted latest route record. */
  whyThisModel: string | null;
  retries: { completionRejections: number; escalations: number; escalationsDenied: number; escalationsResolved: number };
  escalations: Array<{ at: string; trigger: string; from: string; to: string | null; reason: string; resolved?: boolean; deniedBy?: string }>;
  budgets: { caps: Record<string, number>; state: unknown; lanes: LaneBurn[] };
  memories: { retrieved: number; recent: Array<{ at: string; experienceId: string; score: number; applied: boolean; strategy?: string }> };
  tribunal: {
    independentReview: boolean;
    modelReview: string;
    passes: number;
    fails: number;
    waivers: number;
    recent: Array<{ at: string; verdict: string; builderModel: string; roles: string }>;
  };
  experience: { records: number; verifiedSolutions: number; failurePatterns: number } | null;
  successRates: Array<{ model: string; bestPassAt1: number | null; health: string; costClass: string; toolReliability: number | null }>;
  providerHealth: ProviderHealthRow[];
  hardware: HardwareInfo;
  journalRecords: number;
}

export interface SnapshotInput {
  config: RaConfig;
  resolved: ResolvedIntelligence;
  journal: RoutingJournal;
  registry: CapabilityRegistry;
  budgetState?: unknown;
  lanes?: LaneBurn[];
  experienceStore?: ExperienceStore | null;
  healthPath?: string;
  hardware?: HardwareInfo;
  now?: number;
}

export function buildIntelligenceSnapshot(input: SnapshotInput): IntelligenceSnapshot {
  // W1-m delegate bound: null input/journal/resolved/registry threw
  // raw TypeErrors; absent data renders absent, normal identical.
  input = input ?? ({} as SnapshotInput);
  if (!input.resolved?.tiers || !input.resolved?.verification || !input.resolved?.budgets) input = { ...input, resolved: resolveIntelligence(input.config ?? ({} as RaConfig)) };
  const read = typeof input.journal?.read === "function" ? input.journal.read({}) : [];
  const records = (Array.isArray(read) ? read : []).filter((r) => r && typeof r === "object");
  const routes = records.filter((r) => r.kind === "route");
  const latestRoute = routes.at(-1) ?? null;
  const escalationRecords = records.filter((r) => r.kind === "escalation" || r.kind === "escalation-denied");
  const outcomes = new Map<string, RoutingJournalRecord>();
  for (const r of records) {
    if (r.kind === "escalation-outcome" && r.escalation?.escalationId) outcomes.set(r.escalation.escalationId, r);
  }
  const memoryHits = records.filter((r) => r.kind === "memory-hit");
  const tribunalRecords = records.filter((r) => r.kind === "tribunal");
  const store = input.experienceStore ?? null;
  const expRecords = store ? store.list() : null;
  return {
    generatedAt: new Date(typeof input.now === "number" && Number.isFinite(input.now) ? input.now : Date.now()).toISOString(),
    mode: input.resolved.mode,
    modeSource: input.resolved.modeSource,
    cloudAuthorized: input.resolved.cloudAuthorized,
    configured: input.resolved.configured,
    tiers: LEVELS.map((level) => {
      const slot = input.resolved.tiers[level] ?? { source: "unset" };
      return {
        level,
        index: LEVEL_INDEX[level],
        model: slot.model ?? null,
        source: slot.source,
        endpointClass: slot.model ? endpointClassForModel(slot.model, input.config) : "none",
        ...(slot.allowCloud != null ? { allowCloud: slot.allowCloud } : {}),
      };
    }),
    active: latestRoute
      ? {
          level: latestRoute.level,
          model: latestRoute.model,
          localOrCloud: latestRoute.model ? endpointClassForModel(latestRoute.model, input.config) : "none (deterministic)",
          objective: latestRoute.taskSummary,
          at: latestRoute.at,
        }
      : null,
    whyThisModel: latestRoute ? formatJournalRecord(latestRoute) : null,
    retries: {
      completionRejections: records.filter((r) => r.kind === "completion-rejected").length,
      escalations: records.filter((r) => r.kind === "escalation").length,
      escalationsDenied: records.filter((r) => r.kind === "escalation-denied").length,
      escalationsResolved: records.filter((r) => r.kind === "escalation-outcome" && r.escalation?.resolved).length,
    },
    escalations: escalationRecords.slice(-5).map((r) => ({
      at: r.at,
      trigger: r.escalation?.trigger ?? r.kind,
      from: r.escalation?.previousModel ?? r.model ?? "?",
      to: r.escalation?.selectedModel ?? null,
      reason: r.reason,
      ...(outcomes.get(r.id)?.escalation?.resolved != null
        ? { resolved: outcomes.get(r.id)!.escalation!.resolved }
        : {}),
      ...(r.escalation?.deniedBy ? { deniedBy: r.escalation.deniedBy } : {}),
    })),
    budgets: {
      caps: { ...(input.resolved.budgets as Record<string, number>) },
      state: input.budgetState ?? null,
      lanes: Array.isArray(input.lanes) ? input.lanes : [],
    },
    memories: {
      retrieved: memoryHits.length,
      recent: memoryHits.slice(-5).map((r) => ({
        at: r.at,
        experienceId: r.memory?.experienceId ?? "?",
        score: r.memory?.score ?? 0,
        applied: r.memory?.applied ?? false,
        ...(r.memory?.strategySummary ? { strategy: r.memory.strategySummary } : {}),
      })),
    },
    tribunal: {
      independentReview: input.resolved.verification.independentReview,
      modelReview: input.resolved.verification.modelReview,
      passes: tribunalRecords.filter((r) => r.tribunal?.verdict === "pass").length,
      fails: tribunalRecords.filter((r) => r.tribunal?.verdict === "fail").length,
      waivers: records.filter((r) => r.kind === "tribunal-waiver").length,
      recent: tribunalRecords.slice(-5).map((r) => ({
        at: r.at,
        verdict: r.tribunal?.verdict ?? "?",
        builderModel: r.tribunal?.builderModel ?? "?",
        roles: (r.tribunal?.roles ?? []).map((x) => `${x.role}=${x.status}`).join(" · "),
      })),
    },
    experience: expRecords
      ? {
          records: expRecords.length,
          verifiedSolutions: expRecords.filter((r) => r.memoryClass === "verified-solution").length,
          failurePatterns: expRecords.filter((r) => r.memoryClass === "failure-pattern").length,
        }
      : null,
    successRates: (typeof input.registry?.all === "function" && Array.isArray(input.registry.all()) ? input.registry.all() : [])
      .filter((r: any) => r && typeof r === "object")
      .filter((r) => r.bestPassAt1 != null)
      .sort((a, b) => (b.bestPassAt1 ?? 0) - (a.bestPassAt1 ?? 0))
      .slice(0, 8)
      .map((r) => ({
        model: r.model,
        bestPassAt1: r.bestPassAt1,
        health: r.health,
        costClass: r.costClass,
        toolReliability: r.toolCall?.reliability ?? null,
      })),
    providerHealth: latestProviderHealth(input.healthPath ?? providerHealthPath(), { now: input.now }),
    hardware: input.hardware ?? detectHardware(),
    journalRecords: records.length,
  };
}

/* W1-m render bounds (2026-12-22): fields echoed whole, section
 * rows uncapped, threw on null — 10K-char fields x 10K rows rendered
 * 2,102,589,501 chars. Identifier 512 / prose 2,048 / rows 100 per
 * section PROVISIONAL mirror prior W1-m slices; truncation/omission
 * named, normal output byte-identical, already-marked text
 * un-re-truncated, hostile shapes render. Provider-health/hardware
 * sub-renders were already bounded. */
export const INTELLIGENCE_RENDER_ID_MAX_CHARS = 512;
export const INTELLIGENCE_RENDER_PROSE_MAX_CHARS = 2_048;
export const INTELLIGENCE_RENDER_ROWS_MAX = 100;
const INTELLIGENCE_RENDER_MARKED_RE = /… \[[^\]]* truncated(?: in render)?: \d+ chars exceeds the \d+-char (?:render )?cap\]$/;
function boundIntelligenceRender(text: unknown, label: string, cap: number): string {
  const str = typeof text === "string" ? text : text == null ? "" : String(text);
  if (str.length <= cap || (str.length <= cap + 128 && INTELLIGENCE_RENDER_MARKED_RE.test(str))) return str;
  return `${str.slice(0, cap)}… [${label} truncated in render: ${str.length} chars exceeds the ${cap}-char cap]`;
}
const intelligenceNum = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : boundIntelligenceRender(v, "number", INTELLIGENCE_RENDER_ID_MAX_CHARS);
const intelligenceFixed = (v: unknown, digits: number): string =>
  typeof v === "number" && Number.isFinite(v) ? v.toFixed(digits) : boundIntelligenceRender(v, "number", INTELLIGENCE_RENDER_ID_MAX_CHARS);
const intelligenceLocale = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? v.toLocaleString() : boundIntelligenceRender(v, "number", INTELLIGENCE_RENDER_ID_MAX_CHARS);
const intelligenceArr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** Text rendering for `ra intelligence observe`. */
export function formatIntelligenceSnapshot(s: IntelligenceSnapshot): string {
  const snap: any = s ?? {};
  const id = (t: unknown, l: string) => boundIntelligenceRender(t, l, INTELLIGENCE_RENDER_ID_MAX_CHARS);
  const prose = (t: unknown, l: string) => boundIntelligenceRender(t, l, INTELLIGENCE_RENDER_PROSE_MAX_CHARS);
  const level = (t: unknown) => levelDisplayName(id(t, "level"));
  const lines: string[] = [];
  const omit = (rows: any[], label: string) => {
    if (rows.length > INTELLIGENCE_RENDER_ROWS_MAX)
      lines.push(`  ${rows.length - INTELLIGENCE_RENDER_ROWS_MAX} more ${label} omitted in render (${INTELLIGENCE_RENDER_ROWS_MAX}-row cap)`);
  };
  lines.push(`${BRAND.proseName} intelligence — mode ${id(snap.mode, "mode")} (${id(snap.modeSource, "mode source")}) · cloud authorized: ${snap.cloudAuthorized ? "yes" : "no"} · journal records: ${intelligenceNum(snap.journalRecords)}`);
  lines.push("");
  lines.push("ladder:");
  const tiers = intelligenceArr(snap.tiers);
  for (const t of tiers.slice(0, INTELLIGENCE_RENDER_ROWS_MAX)) {
    lines.push(`  L${intelligenceNum(t?.index)} ${level(t?.level).padEnd(11)} ${t?.model == null ? "(deterministic — no model)" : id(t.model, "model")} [${id(t?.endpointClass, "endpoint class")}] (${id(t?.source, "source")})${t?.allowCloud != null ? ` allow_cloud=${id(t.allowCloud, "allow_cloud")}` : ""}`);
  }
  omit(tiers, "tier(s)");
  lines.push("");
  if (snap.active) {
    const a = snap.active;
    lines.push(`active: L${LEVEL_INDEX[id(a.level, "level") as keyof typeof LEVEL_INDEX] ?? "?"} ${level(a.level)} · ${a.model == null ? "—" : id(a.model, "model")} (${id(a.localOrCloud, "local/cloud")}) · objective: ${prose(a.objective, "objective")} · at ${id(a.at, "time")}`);
  } else {
    lines.push("active: no routing decision recorded yet");
  }
  if (snap.whyThisModel) {
    lines.push("");
    lines.push("why this model (latest routing decision):");
    lines.push(prose(snap.whyThisModel, "why this model"));
  }
  lines.push("");
  const retries: any = snap.retries ?? {};
  lines.push(`retries: ${intelligenceNum(retries.completionRejections)} completion rejection(s) · escalations ${intelligenceNum(retries.escalations)} (${intelligenceNum(retries.escalationsResolved)} resolved, ${intelligenceNum(retries.escalationsDenied)} denied)`);
  const escalations = intelligenceArr(snap.escalations);
  for (const e of escalations.slice(0, INTELLIGENCE_RENDER_ROWS_MAX)) {
    lines.push(`  escalation ${id(e?.at, "time")}: ${id(e?.trigger, "trigger")} ${level(e?.from)}${e?.to ? ` → ${level(e.to)}` : ""}${e?.resolved != null ? ` resolved=${id(e.resolved, "resolved")}` : ""}${e?.deniedBy ? ` denied: ${id(e.deniedBy, "denied by")}` : ""} — ${prose(e?.reason, "reason")}`);
  }
  omit(escalations, "escalation(s)");
  lines.push("");
  const budgets: any = snap.budgets ?? {};
  const caps = budgets.caps && typeof budgets.caps === "object" ? Object.entries(budgets.caps) : [];
  lines.push(`budget burn: caps ${caps.length ? caps.slice(0, INTELLIGENCE_RENDER_ROWS_MAX).map(([k, v]) => `${id(k, "cap name")}=${intelligenceNum(v)}`).join(" · ") : "none configured"}${caps.length > INTELLIGENCE_RENDER_ROWS_MAX ? ` · ${caps.length - INTELLIGENCE_RENDER_ROWS_MAX} more cap(s) omitted in render (${INTELLIGENCE_RENDER_ROWS_MAX}-row cap)` : ""}`);
  const st = budgets.state as { task?: { usd: number; tokens: number; escalations: number }; daily?: { usd: number }; monthly?: { usd: number } } | null;
  if (st?.task) lines.push(`  spend: task $${intelligenceFixed(st.task.usd, 4)} (${intelligenceLocale(st.task.tokens)} tok, ${intelligenceNum(st.task.escalations)} escalations) · today $${intelligenceFixed(st.daily?.usd ?? 0, 4)} · month $${intelligenceFixed(st.monthly?.usd ?? 0, 4)}`);
  const lanes = intelligenceArr(budgets.lanes);
  for (const l of lanes.slice(0, INTELLIGENCE_RENDER_ROWS_MAX)) {
    lines.push(`  lane ${id(l?.lane, "lane")}: ${typeof l?.fraction === "number" && Number.isFinite(l.fraction) ? Math.round(l.fraction * 100) : intelligenceNum(l?.fraction)}% (${intelligenceLocale(l?.usedTokens)}/${l?.capTokens == null ? "uncapped" : intelligenceLocale(l.capTokens)} tok, ${intelligenceNum(l?.requests)} req)`);
  }
  omit(lanes, "lane(s)");
  lines.push("");
  const memories: any = snap.memories ?? {};
  const experience: any = snap.experience;
  lines.push(`memories retrieved: ${intelligenceNum(memories.retrieved)}${experience ? ` · experience store: ${intelligenceNum(experience.records)} record(s) (${intelligenceNum(experience.verifiedSolutions)} verified solutions, ${intelligenceNum(experience.failurePatterns)} failure patterns)` : ""}`);
  const recentMemories = intelligenceArr(memories.recent);
  for (const m of recentMemories.slice(0, INTELLIGENCE_RENDER_ROWS_MAX)) {
    lines.push(`  memory ${id(m?.at, "time")}: ${id(m?.experienceId, "experience id")} score=${intelligenceFixed(m?.score, 2)} applied=${id(m?.applied, "applied")}${m?.strategy ? ` — ${prose(m.strategy, "strategy")}` : ""}`);
  }
  omit(recentMemories, "memory row(s)");
  lines.push("");
  const tribunal: any = snap.tribunal ?? {};
  lines.push(`tribunal: independent review ${tribunal.independentReview ? "ON" : "off"} · model review ${id(tribunal.modelReview, "model review")} · verdicts ${intelligenceNum(tribunal.passes)} pass / ${intelligenceNum(tribunal.fails)} fail · test-weakening waivers ${intelligenceNum(tribunal.waivers)}`);
  const recentTribunal = intelligenceArr(tribunal.recent);
  for (const t of recentTribunal.slice(0, INTELLIGENCE_RENDER_ROWS_MAX)) {
    lines.push(`  tribunal ${id(t?.at, "time")}: ${id(typeof t?.verdict === "string" ? t.verdict.toUpperCase() : t?.verdict, "verdict")} (builder ${id(t?.builderModel, "builder model")}) ${id(t?.roles, "roles")}`);
  }
  omit(recentTribunal, "tribunal row(s)");
  lines.push("");
  lines.push("model success rates (capability registry, measured):");
  const successRates = intelligenceArr(snap.successRates);
  if (!successRates.length) lines.push("  no measured models in registry yet");
  for (const r of successRates.slice(0, INTELLIGENCE_RENDER_ROWS_MAX)) {
    lines.push(`  ${id(r?.model, "model")}: pass@1 ${r?.bestPassAt1 == null ? "undefined" : intelligenceFixed(r.bestPassAt1, 3)} · health ${id(r?.health, "health")} · ${id(r?.costClass, "cost class")} · tool reliability ${r?.toolReliability == null ? "unrecorded" : intelligenceFixed(r.toolReliability, 3)}`);
  }
  omit(successRates, "success-rate row(s)");
  lines.push("");
  lines.push(formatProviderHealth(intelligenceArr(snap.providerHealth).filter((r) => r && typeof r === "object")));
  lines.push("");
  lines.push(formatHardware(snap.hardware));
  return lines.join("\n");
}
