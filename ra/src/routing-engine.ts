// routing-engine.ts — evidence-based level+model selection (P7 M1).
//
// Extends router-lanes (never replaces it): routeWork remains the lane-
// pacing inner step; this engine adds what lanes cannot see — task
// complexity signals, context fit, failure history, mode/privacy,
// provider health, and measured registry evidence (pass@1, tool-call
// reliability, cost class). Selection is deterministic arithmetic over
// recorded evidence, never model self-reported confidence. Every
// decision emits a journal record: inputs, candidates with scores and
// rejection reasons, chosen level+model, why.
//
// Level discipline (directive §3): L0 Scarab for deterministic tasks;
// L1 Anubis only for small-model duties; L2 Horus is the engineering
// default; L3 Thoth when complexity/failures warrant; L4 RA is never
// the default worker — it requires frontier signals (architecture,
// security, persistent failure).

import type { RaConfig } from "../../anubis/src/config.ts";
import { currentBudgetLedger, INTELLIGENCE_MODES } from "../../anubis/src/provider-gateway.ts";
import { providerKindOf } from "../../anubis/src/provider-error.ts";
import type { CapabilityRegistry } from "./capability-registry.ts";
import {
  endpointClassForModel,
  LEVEL_INDEX,
  LEVELS,
  levelForModel,
  resolveIntelligence,
  type Level,
  type ResolvedIntelligence,
} from "./intelligence-config.ts";
import { classForRole, type WorkClass } from "./lanes.ts";
import { routeWork, type RouteDecision } from "./router-lanes.ts";
import { boundJournalCandidates, newJournalId, type JournalCandidate, type RoutingJournal, type RoutingJournalRecord } from "./routing-journal.ts";
import { classifyDeterministic } from "./scarab.ts";
import type { LaneLedger } from "./usage-lanes.ts";

export interface ComplexityResult {
  /** 0..1 — higher = harder task. */
  score: number;
  signals: Record<string, string | number | boolean>;
  frontierSignals: string[];
}

const ARCHITECTURE_RE = /\b(architect|design|redesign|migrat|refactor (the|across)|system[- ]wide|protocol|security (review|audit)|threat model|race condition|deadlock|concurren)/i;
const SECURITY_RE = /\b(security|vulnerab|exploit|injection|auth bypass|privilege|sandbox escape|secret leak)/i;
const MULTI_FILE_RE = /\b(across|multiple files|several files|whole (repo|codebase|project)|everywhere|all (the )?(files|modules|services))\b/i;
const DEBUG_RE = /\b(debug|root cause|intermittent|flaky|heisenbug|regression|bisect|why does|fails? (only|when)|crash)/i;

/** Deterministic complexity signals from the task text + run state. */
export function classifyComplexity(task: string, opts: { failures?: number; contextTokens?: number } = {}): ComplexityResult {
  // W1-m delegate bound: non-string task / hostile opts threw or
  // recorded NaN/1e308 signals as fact; normalize, normal identical.
  task = typeof task === "string" ? task : "";
  opts = opts ?? {};
  // W1-m: regex scan is bounded (file-mention pattern backtracks
  // quadratically on huge word runs); taskChars stays honest.
  const scan = task.slice(0, 8192);
  const signals: Record<string, string | number | boolean> = {};
  const frontierSignals: string[] = [];
  let score = 0.3;
  signals.taskChars = task.length;
  if (task.length > 1200) { score += 0.1; signals.longTask = true; }
  if (ARCHITECTURE_RE.test(scan)) { score += 0.25; signals.architecture = true; frontierSignals.push("architecture"); }
  if (SECURITY_RE.test(scan)) { score += 0.2; signals.security = true; frontierSignals.push("security"); }
  if (MULTI_FILE_RE.test(scan)) { score += 0.15; signals.multiFile = true; }
  if (DEBUG_RE.test(scan)) { score += 0.15; signals.hardDebug = true; }
  const fileMentions = (scan.match(/[\w./-]+\.(ts|js|py|rs|cpp|c|go|gd|json|md)\b/g) ?? []).length;
  signals.fileMentions = fileMentions;
  if (fileMentions >= 3) score += 0.1;
  const failures = typeof opts.failures === "number" && Number.isFinite(opts.failures) && opts.failures > 0 ? opts.failures : 0;
  signals.failureHistory = failures;
  if (failures >= 1) score += 0.1 * Math.min(failures, 3);
  if (failures >= 3) frontierSignals.push("persistent-failure");
  if (typeof opts.contextTokens === "number" && Number.isFinite(opts.contextTokens) && opts.contextTokens >= 0) {
    signals.contextTokens = opts.contextTokens;
    if (opts.contextTokens > 100_000) score += 0.1;
  }
  return { score: Math.min(1, Math.max(0, score)), signals, frontierSignals };
}


// ---- W1-m core bounds (PROVISIONAL): hostile/null shapes at the
// routing boundary must never throw raw TypeError/RangeError and
// must never authorize cloud. Designed deny/default: absent or
// malformed resolved/config = local-first defaults (cloud not
// authorized); an unrecognized mode is local-first with cloud
// authorization stripped (a bogus mode string previously fell
// through every policy check and let external candidates pass);
// unreadable lane pacing denies by name rather than routing
// unpaced; unreadable registry evidence is unmeasured, never
// fabricated. Normal (resolveIntelligence-produced) input is
// byte-identical: normalization only rewrites malformed fields.
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const finNonNeg = (v: unknown, cap: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(v, cap) : undefined;
const clamp01 = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null;

function normalizeResolved(resolved: unknown, config: RaConfig): ResolvedIntelligence {
  if (!isObj(resolved)) {
    try { return resolveIntelligence(config); }
    catch { return resolveIntelligence({} as RaConfig); }
  }
  const modeOk = (INTELLIGENCE_MODES as readonly string[]).includes(resolved.mode as string);
  const tiersIn = isObj(resolved.tiers) ? resolved.tiers : {};
  const tiers = {} as ResolvedIntelligence["tiers"];
  for (const level of LEVELS) {
    const slot = isObj(tiersIn[level]) ? (tiersIn[level] as Record<string, unknown>) : {};
    tiers[level] = {
      ...(typeof slot.model === "string" && slot.model ? { model: slot.model } : {}),
      source: typeof slot.source === "string" ? slot.source : "unset",
      ...(typeof slot.allowCloud === "boolean" ? { allowCloud: slot.allowCloud } : {}),
      ...(slot.endpointClass === "local" || slot.endpointClass === "external"
        ? { endpointClass: slot.endpointClass } : {}),
    };
  }
  const budgets: Record<string, number> = {};
  if (isObj(resolved.budgets)) {
    for (const [k, v] of Object.entries(resolved.budgets)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) budgets[k] = v;
    }
  }
  return {
    ...(resolved as ResolvedIntelligence),
    mode: modeOk ? (resolved.mode as ResolvedIntelligence["mode"]) : "local-first",
    tiers,
    cloudAuthorized: modeOk && resolved.cloudAuthorized === true,
    budgets,
    minPassAt1: clamp01(resolved.minPassAt1) ?? 0,
  };
}

/** Registry read that cannot throw; hostile record fields sanitize
 *  to unmeasured (null) instead of NaN/string scores rendered as fact. */
function safeRegistryGet(registry: unknown, model: string) {
  try {
    const get = (registry as { get?: unknown } | null)?.get;
    if (typeof get !== "function") return null;
    const rec = (get as (m: string) => unknown).call(registry, model);
    if (!isObj(rec)) return null;
    const tc = isObj(rec.toolCall) ? rec.toolCall : null;
    return {
      ...rec,
      bestPassAt1: clamp01(rec.bestPassAt1),
      toolCall: tc ? { ...tc, reliability: clamp01(tc.reliability) } : null,
      contextTokens: finNonNeg(rec.contextTokens, Number.MAX_SAFE_INTEGER) ?? null,
      health: typeof rec.health === "string" ? rec.health : "unknown",
      costClass: typeof rec.costClass === "string" ? rec.costClass : "unknown",
    } as ReturnType<CapabilityRegistry["get"]>;
  } catch { return null; }
}

function appendJournal(journal: unknown, record: RoutingJournalRecord): RoutingJournalRecord {
  try {
    const append = (journal as { append?: unknown } | null)?.append;
    if (typeof append === "function") {
      const out = (append as (r: RoutingJournalRecord) => unknown).call(journal, record);
      if (isObj(out)) return out as RoutingJournalRecord;
    }
  } catch { /* journal sink unreadable: in-memory record still returned */ }
  return record;
}

/** Roles served by L1 Anubis duties rather than engineering levels. */
const ANUBIS_DUTY_ROLES = new Set(["classify", "compress", "summarize", "route", "triage", "scout-summary"]);

export interface RouteIntelligenceInput {
  task: string;
  role?: string;
  /** Caller candidates in role-fit order (Legion matrix order). */
  candidates?: string[];
  resolved: ResolvedIntelligence;
  config: RaConfig;
  registry: CapabilityRegistry;
  ledger: LaneLedger;
  failures?: number;
  contextTokens?: number;
  privacy?: "standard" | "sensitive";
  estTokens?: number;
  workClass?: WorkClass;
  /** Allow an L0 Scarab decision (CLI/lead planning; agent runs pass false). */
  allowScarab?: boolean;
  now?: number;
  journal?: RoutingJournal;
}

export interface IntelligenceDecision {
  action: "route" | "queue" | "deny";
  level: Level;
  model: string | null;
  reason: string;
  journal: RoutingJournalRecord;
  laneDecision?: RouteDecision;
  waitUntil?: string;
}

function targetLevel(input: RouteIntelligenceInput, complexity: ComplexityResult): { level: Level; why: string } {
  const role = (input.role ?? "").toLowerCase();
  if (ANUBIS_DUTY_ROLES.has(role)) return { level: "anubis", why: `role '${role}' is an L1 duty (classify/compress/route-assist)` };
  // Leverage-class roles (planner/architect/synthesis; pipeline thoth)
  // are L4 work by director policy: architecture + final synthesis are
  // exactly what the frontier level exists for.
  if (classForRole(role) === "leverage" || role === "thoth") {
    return { level: "ra", why: `leverage-class role '${role}' (architecture/planning/synthesis)` };
  }
  if (complexity.frontierSignals.length > 0) {
    return { level: "ra", why: `frontier signals: ${complexity.frontierSignals.join(", ")}` };
  }
  if (complexity.score >= 0.6 || (input.failures ?? 0) >= 2) {
    return { level: "thoth", why: `complexity ${complexity.score.toFixed(2)}${(input.failures ?? 0) >= 2 ? ` with ${input.failures} prior failures` : ""}` };
  }
  return { level: "horus", why: `standard engineering task (complexity ${complexity.score.toFixed(2)})` };
}

/** Mode/budget admissibility for one candidate (mirrors the gateway, no network). */
export function candidatePolicyRejection(
  model: string,
  resolved: ResolvedIntelligence,
  config: RaConfig,
  opts: { level?: Level; privacy?: "standard" | "sensitive" } = {},
): string | null {
  // W1-m: null/hostile shapes get the local-first deny/default.
  model = typeof model === "string" ? model : "";
  config = isObj(config) ? config : ({} as RaConfig);
  resolved = normalizeResolved(resolved, config);
  opts = isObj(opts) ? opts : {};
  const level = (LEVELS as readonly string[]).includes(opts.level as string)
    ? opts.level! : levelForModel(model, resolved);
  const endpoint = endpointClassForModel(model, config);
  if (typeof opts.privacy === "string" && opts.privacy.toLowerCase() === "sensitive" && endpoint === "external") {
    return "privacy: sensitive task never routes external";
  }
  if (endpoint === "external") {
    if (resolved.mode === "offline") return "mode offline: external endpoints denied";
    if (resolved.mode === "local-first" && !resolved.cloudAuthorized) return "mode local-first: cloud not authorized";
    if (level === "thoth" && resolved.tiers.thoth.allowCloud === false) return "strong slot: allow_cloud=false";
    const ledger = currentBudgetLedger();
    if (ledger) {
      try {
        // Realistic nominal estimate (a minimal real call), not 0/0: a
        // cap that cannot fit one call must reject at routing time, so
        // the run degrades to local instead of dying at the gateway.
        ledger.assertWithinBudget(resolved.budgets, 0, 1536);
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    }
  } else if (resolved.mode === "cloud-only") {
    return "mode cloud-only: local endpoints denied";
  }
  return null;
}

function policyRejection(model: string, level: Level, input: RouteIntelligenceInput): string | null {
  return candidatePolicyRejection(model, input.resolved, input.config, { level, privacy: input.privacy });
}

/** L1 duty record (classify/compress/route-assist) — small-model work, journalled. */
export function recordDuty(
  input: { taskSummary: string; duty: string; model: string; reason: string },
  journal: RoutingJournal,
): RoutingJournalRecord {
  const inp = isObj(input) ? input : ({} as typeof input);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return appendJournal(journal, {
    id: newJournalId(),
    at: new Date().toISOString(),
    kind: "duty",
    taskSummary: str(inp.taskSummary).slice(0, 200),
    level: "anubis",
    model: str(inp.model) || null,
    duty: str(inp.duty),
    reason: str(inp.reason),
  });
}

/** Evidence score for one candidate; null = unmeasured (tier order decides). */
function evidenceScore(model: string, input: RouteIntelligenceInput): { score: number | null; notes: string[] } {
  const rec = safeRegistryGet(input.registry, model);
  if (!rec) return { score: null, notes: ["unmeasured (no registry record)"] };
  const notes: string[] = [];
  const pass = rec.bestPassAt1;
  const rel = rec.toolCall?.reliability ?? null;
  if (pass == null && rel == null) return { score: null, notes: ["registry record without measured scores"] };
  let score = 0;
  if (pass != null) { score += pass * 0.7; notes.push(`pass@1 ${pass.toFixed(3)}`); }
  if (rel != null) { score += rel * 0.2; notes.push(`tool-call reliability ${rel.toFixed(3)}`); }
  if (rec.health === "ok") { score += 0.05; notes.push("health ok"); }
  if (rec.costClass === "local") { score += 0.05; notes.push("local (own hardware)"); }
  else if (rec.costClass === "free") { score += 0.02; notes.push("free lane"); }
  return { score, notes };
}

/**
 * Route one task: level from signals, candidates from tier slots +
 * caller list, policy filter, evidence scoring, lane pacing via
 * routeWork, journal record. Pure given (input, registry, ledger, now).
 */
export function routeIntelligence(input: RouteIntelligenceInput): IntelligenceDecision {
  // W1-m boundary normalization (see helpers above).
  const raw = isObj(input) ? input : ({} as RouteIntelligenceInput);
  const config = isObj(raw.config) ? raw.config : ({} as RaConfig);
  input = {
    ...raw,
    task: typeof raw.task === "string" ? raw.task.slice(0, 100_000) : "",
    role: typeof raw.role === "string" ? raw.role : undefined,
    candidates: Array.isArray(raw.candidates)
      ? raw.candidates.filter((c): c is string => typeof c === "string" && !!c && c.length <= 512).slice(0, 256)
      : undefined,
    resolved: normalizeResolved(raw.resolved, config),
    config,
    failures: finNonNeg(raw.failures, 1000),
    contextTokens: finNonNeg(raw.contextTokens, 100_000_000),
    estTokens: finNonNeg(raw.estTokens, 100_000_000),
    privacy: typeof raw.privacy === "string" && raw.privacy.toLowerCase() === "sensitive"
      ? "sensitive" : raw.privacy === "standard" ? "standard" : undefined,
    workClass: raw.workClass === "leverage" || raw.workClass === "volume" ? raw.workClass : undefined,
    now: typeof raw.now === "number" && Number.isFinite(raw.now) && raw.now >= 0 && raw.now <= 8.64e15
      ? raw.now : undefined,
  };
  const now = input.now ?? Date.now();
  const complexity = classifyComplexity(input.task, { failures: input.failures, contextTokens: input.contextTokens });
  const scarab = classifyDeterministic(input.task);

  const finish = (decision: Omit<IntelligenceDecision, "journal">, candidates: JournalCandidate[], inputs: RoutingJournalRecord["inputs"]): IntelligenceDecision => {
    const record: RoutingJournalRecord = {
      id: newJournalId(now),
      at: new Date(now).toISOString(),
      kind: decision.level === "scarab" ? "scarab" : "route",
      taskSummary: input.task.slice(0, 200),
      level: decision.level,
      model: decision.model,
      ...(decision.level === "scarab" ? { tools: scarab.tools, tokenFree: true } : {}),
      ...(inputs ? { inputs } : {}),
      candidates: boundJournalCandidates(candidates, decision.model, decision.level),
      ...(decision.model ? { chosen: decision.model } : {}),
      reason: decision.reason,
    };
    return { ...decision, journal: appendJournal(input.journal, record) };
  };

  const inputs: RoutingJournalRecord["inputs"] = {
    complexity: complexity.score,
    complexitySignals: { ...complexity.signals, scarabSignals: scarab.signals.join(",") || "none" },
    ...(input.contextTokens != null ? { contextTokens: input.contextTokens } : {}),
    failureHistory: input.failures ?? 0,
    mode: input.resolved.mode,
    ...(input.privacy ? { privacy: input.privacy } : {}),
  };

  // L0: deterministic tasks never reach an LLM.
  if (input.allowScarab !== false && scarab.deterministic) {
    return finish(
      { action: "route", level: "scarab", model: null, reason: `L0 tools only: deterministic task (signals: ${scarab.signals.join(", ")}) — tools answer exactly, zero tokens` },
      [],
      inputs,
    );
  }

  const target = targetLevel(input, complexity);

  // Candidate pool: tier slots + caller candidates, deduped. Level
  // discipline: engineering tasks never route below horus; ra requires
  // the target to be ra (frontier) — L4 is never the default worker.
  const pool: Array<{ model: string; level: Level }> = [];
  const seen = new Set<string>();
  const addCandidate = (model: string | undefined) => {
    if (!model || seen.has(model)) return;
    seen.add(model);
    pool.push({ model, level: levelForModel(model, input.resolved) });
  };
  for (const c of input.candidates ?? []) addCandidate(c);
  for (const level of ["anubis", "horus", "thoth", "ra"] as Level[]) addCandidate(input.resolved.tiers[level].model);

  const journalCandidates: JournalCandidate[] = [];
  const survivors: Array<{ model: string; level: Level; score: number | null; order: number }> = [];
  pool.forEach(({ model, level }, order) => {
    const jc: JournalCandidate = { model, level, score: null };
    journalCandidates.push(jc);
    if (target.level === "anubis" && level !== "anubis") {
      jc.rejected = "L1 duty: only the anubis slot serves classify/compress/route-assist";
      return;
    }
    if (target.level !== "anubis" && level === "anubis") {
      jc.rejected = "below engineering floor (anubis serves duties, not implementation)";
      return;
    }
    if (level === "ra" && target.level !== "ra") {
      jc.rejected = "L4 RA is never the default worker (no frontier signals)";
      return;
    }
    const policy = policyRejection(model, level, input);
    if (policy) {
      jc.rejected = policy;
      return;
    }
    const rec = safeRegistryGet(input.registry, model);
    if (rec?.health === "down") {
      jc.rejected = "provider health: down (last bench evidence all provider-error)";
      return;
    }
    if (input.contextTokens != null && rec?.contextTokens != null && input.contextTokens > rec.contextTokens) {
      jc.rejected = `context fit: task needs ~${input.contextTokens.toLocaleString()} tokens, model window ${rec.contextTokens.toLocaleString()}`;
      return;
    }
    const { score } = evidenceScore(model, input);
    jc.score = score;
    if (score != null && score < input.resolved.minPassAt1 * 0.7 && input.resolved.minPassAt1 > 0) {
      jc.rejected = `below configured evidence floor (min_pass_at1 ${input.resolved.minPassAt1})`;
      return;
    }
    survivors.push({ model, level, score, order });
  });

  if (!survivors.length) {
    return finish(
      { action: "deny", level: target.level, model: null, reason: `no admissible candidate at ${target.level} (${target.why}); every candidate was rejected — see journal` },
      journalCandidates,
      inputs,
    );
  }

  // Order: target-level candidates first; within a level, evidence score
  // (performance mode: score dominates level distance; local-first/
  // hybrid: nearer level wins unless evidence clearly favours higher).
  const performance = input.resolved.mode === "performance";
  const levelDistance = (l: Level) => Math.abs(LEVEL_INDEX[l] - LEVEL_INDEX[target.level]);
  const localFirst = (m: string) => (endpointClassForModel(m, input.config) === "local" ? 0 : 1);
  survivors.sort((a, b) => {
    if (performance) {
      const byScore = (b.score ?? -1) - (a.score ?? -1);
      if (byScore !== 0) return byScore;
      return levelDistance(a.level) - levelDistance(b.level) || a.order - b.order;
    }
    const byLevel = levelDistance(a.level) - levelDistance(b.level);
    if (byLevel !== 0) return byLevel;
    const byScore = (b.score ?? -1) - (a.score ?? -1);
    if (byScore !== 0) return byScore;
    // LOCAL FIRST tie-break: equal level + equal evidence → own hardware.
    const byLocality = localFirst(a.model) - localFirst(b.model);
    if (byLocality !== 0) return byLocality;
    return a.order - b.order;
  });

  // Lane pacing (router-lanes) has the final word on window state.
  const workClass = input.workClass ?? classForRole(input.role ?? "");
  let laneDecision: RouteDecision;
  try {
    laneDecision = routeWork({
      workClass,
      candidates: survivors.map((s) => s.model),
      ledger: input.ledger,
      ...(input.estTokens != null ? { estTokens: input.estTokens } : {}),
      now,
    });
  } catch {
    // W1-m deny/default: unreadable pacing state never routes unpaced.
    return finish(
      { action: "deny", level: target.level, model: null, reason: "lane pacing unavailable: ledger state unreadable — denying rather than routing unpaced" },
      journalCandidates,
      inputs,
    );
  }

  if (laneDecision.action === "queue") {
    return finish(
      { action: "queue", level: target.level, model: null, reason: laneDecision.reason, laneDecision, waitUntil: laneDecision.waitUntil },
      journalCandidates,
      inputs,
    );
  }
  if (laneDecision.action === "deny") {
    return finish(
      { action: "deny", level: target.level, model: null, reason: laneDecision.reason, laneDecision },
      journalCandidates,
      inputs,
    );
  }

  const chosen = survivors.find((s) => s.model === laneDecision.model) ?? survivors[0]!;
  for (const jc of journalCandidates) {
    if (jc.model !== chosen.model && !jc.rejected) {
      jc.rejected = jc.level !== chosen.level
        ? `level ${jc.level} ranked below chosen ${chosen.level} for this task`
        : "lower evidence/order than chosen candidate";
    }
  }
  const chosenRec = safeRegistryGet(input.registry, chosen.model);
  const evidenceNote = chosenRec
    ? `registry: pass@1 ${chosenRec.bestPassAt1 == null ? "unmeasured" : chosenRec.bestPassAt1.toFixed(3)}, cost ${chosenRec.costClass}, health ${chosenRec.health}`
    : "registry: unmeasured (tier order)";
  return finish(
    {
      action: "route",
      level: chosen.level,
      model: chosen.model,
      reason: `${target.why}; chose ${chosen.model} at ${chosen.level} (${evidenceNote}; ${laneDecision.reason})`,
      laneDecision,
    },
    journalCandidates,
    inputs,
  );
}

/**
 * L1 error-classify duty record (directive §17 F): a provider failure is
 * classified by typed kind, the approved alternative is named, and the
 * run state (messages/handoff) is preserved by the agent loop across
 * the fallback — this record is the evidence trail.
 */
export function recordProviderFailure(
  input: { taskSummary: string; model: string; error: unknown; alternative?: string; statePreserved: boolean },
  journal: RoutingJournal,
): RoutingJournalRecord {
  const inp = isObj(input) ? input : ({} as typeof input);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  let kind = "unknown";
  try { kind = providerKindOf(inp.error) ?? "unknown"; } catch { /* hostile error shape */ }
  const model = str(inp.model);
  const alternative = str(inp.alternative) || undefined;
  return appendJournal(journal, {
    id: newJournalId(),
    at: new Date().toISOString(),
    kind: "provider-failure",
    taskSummary: str(inp.taskSummary).slice(0, 200),
    level: "anubis",
    model: model || null,
    duty: "error-classify",
    errorKind: kind,
    ...(alternative ? { alternative } : {}),
    reason: `provider failure on ${model} classified '${kind}' (L1 error-classify)${alternative ? `; approved alternative ${alternative} selected` : "; no approved alternative"}; run state ${inp.statePreserved ? "preserved across fallback" : "NOT preserved"}`,
  });
}
