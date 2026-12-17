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
import { endpointClassForModel, LEVELS, LEVEL_INDEX, type ResolvedIntelligence } from "./intelligence-config.ts";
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
  const records = input.journal.read({});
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
    generatedAt: new Date(input.now ?? Date.now()).toISOString(),
    mode: input.resolved.mode,
    modeSource: input.resolved.modeSource,
    cloudAuthorized: input.resolved.cloudAuthorized,
    configured: input.resolved.configured,
    tiers: LEVELS.map((level) => {
      const slot = input.resolved.tiers[level];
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
      lanes: input.lanes ?? [],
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
    successRates: input.registry
      .all()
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

/** Text rendering for `ra intelligence observe`. */
export function formatIntelligenceSnapshot(s: IntelligenceSnapshot): string {
  const lines: string[] = [];
  lines.push(`${BRAND.proseName} intelligence — mode ${s.mode} (${s.modeSource}) · cloud authorized: ${s.cloudAuthorized ? "yes" : "no"} · journal records: ${s.journalRecords}`);
  lines.push("");
  lines.push("ladder:");
  for (const t of s.tiers) {
    lines.push(`  L${t.index} ${levelDisplayName(t.level).padEnd(11)} ${t.model ?? "(deterministic — no model)"} [${t.endpointClass}] (${t.source})${t.allowCloud != null ? ` allow_cloud=${t.allowCloud}` : ""}`);
  }
  lines.push("");
  if (s.active) {
    lines.push(`active: L${LEVEL_INDEX[s.active.level as keyof typeof LEVEL_INDEX] ?? "?"} ${levelDisplayName(s.active.level)} · ${s.active.model ?? "—"} (${s.active.localOrCloud}) · objective: ${s.active.objective} · at ${s.active.at}`);
  } else {
    lines.push("active: no routing decision recorded yet");
  }
  if (s.whyThisModel) {
    lines.push("");
    lines.push("why this model (latest routing decision):");
    lines.push(s.whyThisModel);
  }
  lines.push("");
  lines.push(`retries: ${s.retries.completionRejections} completion rejection(s) · escalations ${s.retries.escalations} (${s.retries.escalationsResolved} resolved, ${s.retries.escalationsDenied} denied)`);
  for (const e of s.escalations) {
    lines.push(`  escalation ${e.at}: ${e.trigger} ${levelDisplayName(e.from)}${e.to ? ` → ${levelDisplayName(e.to)}` : ""}${e.resolved != null ? ` resolved=${e.resolved}` : ""}${e.deniedBy ? ` denied: ${e.deniedBy}` : ""} — ${e.reason}`);
  }
  lines.push("");
  const caps = Object.entries(s.budgets.caps);
  lines.push(`budget burn: caps ${caps.length ? caps.map(([k, v]) => `${k}=${v}`).join(" · ") : "none configured"}`);
  const st = s.budgets.state as { task?: { usd: number; tokens: number; escalations: number }; daily?: { usd: number }; monthly?: { usd: number } } | null;
  if (st?.task) lines.push(`  spend: task $${st.task.usd.toFixed(4)} (${st.task.tokens.toLocaleString()} tok, ${st.task.escalations} escalations) · today $${(st.daily?.usd ?? 0).toFixed(4)} · month $${(st.monthly?.usd ?? 0).toFixed(4)}`);
  for (const l of s.budgets.lanes) {
    lines.push(`  lane ${l.lane}: ${Math.round(l.fraction * 100)}% (${l.usedTokens.toLocaleString()}/${l.capTokens?.toLocaleString() ?? "uncapped"} tok, ${l.requests} req)`);
  }
  lines.push("");
  lines.push(`memories retrieved: ${s.memories.retrieved}${s.experience ? ` · experience store: ${s.experience.records} record(s) (${s.experience.verifiedSolutions} verified solutions, ${s.experience.failurePatterns} failure patterns)` : ""}`);
  for (const m of s.memories.recent) {
    lines.push(`  memory ${m.at}: ${m.experienceId} score=${m.score.toFixed(2)} applied=${m.applied}${m.strategy ? ` — ${m.strategy}` : ""}`);
  }
  lines.push("");
  lines.push(`tribunal: independent review ${s.tribunal.independentReview ? "ON" : "off"} · model review ${s.tribunal.modelReview} · verdicts ${s.tribunal.passes} pass / ${s.tribunal.fails} fail · test-weakening waivers ${s.tribunal.waivers}`);
  for (const t of s.tribunal.recent) {
    lines.push(`  tribunal ${t.at}: ${t.verdict.toUpperCase()} (builder ${t.builderModel}) ${t.roles}`);
  }
  lines.push("");
  lines.push("model success rates (capability registry, measured):");
  if (!s.successRates.length) lines.push("  no measured models in registry yet");
  for (const r of s.successRates) {
    lines.push(`  ${r.model}: pass@1 ${r.bestPassAt1?.toFixed(3)} · health ${r.health} · ${r.costClass} · tool reliability ${r.toolReliability == null ? "unrecorded" : r.toolReliability.toFixed(3)}`);
  }
  lines.push("");
  lines.push(formatProviderHealth(s.providerHealth));
  lines.push("");
  lines.push(formatHardware(s.hardware));
  return lines.join("\n");
}
