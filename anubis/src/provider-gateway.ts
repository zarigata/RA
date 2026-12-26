// provider-gateway.ts — the ONE choke point every provider call passes (P7 M2).
//
// Director directive 2026-12-07 §11/§12: modes (OFFLINE / LOCAL-FIRST /
// HYBRID / PERFORMANCE / CLOUD-ONLY) and budgets are enforced at a single
// provider gateway that runner, Legion, MoA, workflows and bench live all
// pass through. The gate lives inside the provider client itself
// (OllamaClient / AnthropicClient call assertProviderCallAllowed before
// any fetch), so fallback chains, plugins and direct client use cannot
// bypass it: a denied call throws BEFORE a socket opens — zero external
// requests, not "request sent then regretted".
//
// Policy is installed from resolved config (ra/src/intelligence-config.ts)
// at every production entry point. No installed policy = legacy behaviour
// (unit tests that never install one keep working); every production path
// installs. Budgets: per-task / session / daily / monthly caps in USD and
// tokens, checked pre-call against an estimate and recorded post-call with
// measured usage. Exhaustion denies by name — the agent layer falls back
// to a policy-approved local candidate or checkpoints; overspend is never
// silent.

import { BRAND } from "../../ra/src/brand.ts";
import { renameSync } from "node:fs";
import { readJsonFileBounded } from "../../ra/src/server/bounded-json.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { estimateCost, writeJsonAtomic } from "./cost.ts";

export const BUDGET_LEDGER_MAX_BYTES = 1024 * 1024;

export type IntelligenceMode = "offline" | "local-first" | "hybrid" | "performance" | "cloud-only";

export const INTELLIGENCE_MODES: readonly IntelligenceMode[] = [
  "offline",
  "local-first",
  "hybrid",
  "performance",
  "cloud-only",
];

export type EndpointClass = "local" | "external";

/** Budget caps. Absent/0 = uncapped for that scope. */
export interface BudgetCaps {
  taskUsd?: number;
  sessionUsd?: number;
  dailyUsd?: number;
  monthlyUsd?: number;
  taskTokens?: number;
  sessionTokens?: number;
  dailyTokens?: number;
  monthlyTokens?: number;
  /** Max cloud escalations (external calls above the starting level) per task. */
  maxEscalationsPerTask?: number;
}

export interface ProviderPolicy {
  mode: IntelligenceMode;
  /** LOCAL-FIRST: cloud calls need this explicit authorization. */
  cloudAuthorized: boolean;
  budgets: BudgetCaps;
  /**
   * Per-model endpoint-class overrides (P7 live-lane fix, 2026-12-07).
   * A self-hosted model served behind a remote gateway (e.g. the
   * operator's own models behind feverdream) is URL-external but
   * operator-designated local-class. The override is explicit config
   * (`intelligence.tiers.<level>.endpoint_class`), never inferred:
   * absent an override the URL decides, so OFFLINE still denies every
   * truly-external endpoint. Keys are model ids; lookup tries the
   * exact id, then the served alias after the last "/". Surfaces must
   * label override-local as local-class-via-gateway, never true-local.
   */
  endpointClassOverrides?: Record<string, EndpointClass>;
  /** Human-readable provenance for `ra intelligence show`. */
  source: string;
}

/** Mode/policy denial. Exit 5 (budget/denial class, docs/EXIT_CODES.md). */
export class PolicyDeniedError extends Error {
  readonly code = "RA_POLICY_DENIED";
  readonly exitCode = 5;
  readonly mode: IntelligenceMode;
  readonly endpoint: EndpointClass;
  constructor(message: string, mode: IntelligenceMode, endpoint: EndpointClass) {
    super(message);
    this.name = "PolicyDeniedError";
    this.mode = mode;
    this.endpoint = endpoint;
  }
}

/** Budget exhaustion denial. Exit 5; carries the binding scope by name. */
export class BudgetExhaustedError extends Error {
  readonly code = "RA_BUDGET_EXHAUSTED";
  readonly exitCode = 5;
  readonly scope: "task" | "session" | "daily" | "monthly" | "escalation";
  constructor(message: string, scope: BudgetExhaustedError["scope"]) {
    super(message);
    this.name = "BudgetExhaustedError";
    this.scope = scope;
  }
}

export function isPolicyDenial(e: unknown): e is PolicyDeniedError | BudgetExhaustedError {
  return e instanceof PolicyDeniedError || e instanceof BudgetExhaustedError;
}

/**
 * Classify an endpoint by where the bytes go: loopback / RFC1918 LAN /
 * *.local hosts are local (they never leave the machine or LAN),
 * everything else — public hosts, gateways, hosted APIs — is external.
 * The URL host decides, never the client's kind label: a "local"-kind
 * client pointed at a public URL is external, and a cloud-protocol
 * client pointed at loopback (local proxy, test server) is local.
 */
export function classifyEndpoint(baseURL: string, _kind: "cloud" | "local"): EndpointClass {
  const host = baseURL.replace(/^\w+:\/\//, "").split(/[/:?#]/)[0] ?? "";
  const localHost =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.endsWith(".local") ||
    /^192\.168\./.test(host) ||
    /^10\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  return localHost ? "local" : "external";
}

/**
 * Resolve the endpoint class for one call: explicit per-model override
 * wins (exact id, then served alias), else the URL decides. Used by
 * the gate and by spend recording so both agree on what "external"
 * meant for the call.
 */
export function resolveEndpointClass(
  desc: { baseURL: string; kind: "cloud" | "local"; model: string },
  overrides?: Record<string, EndpointClass>,
): EndpointClass {
  if (overrides) {
    const exact = overrides[desc.model];
    if (exact) return exact;
    const slash = desc.model.lastIndexOf("/");
    if (slash >= 0) {
      const alias = overrides[desc.model.slice(slash + 1)];
      if (alias) return alias;
    }
  }
  return classifyEndpoint(desc.baseURL, desc.kind);
}

// ------------------------------------------------------------ budget ledger

interface ScopeSpend {
  usd: number;
  tokens: number;
  calls: number;
}

interface BudgetFile {
  version: 1;
  day: { date: string } & ScopeSpend;
  month: { month: string } & ScopeSpend;
}

const zeroSpend = (): ScopeSpend => ({ usd: 0, tokens: 0, calls: 0 });

export function budgetLedgerPath(): string {
  return process.env.RA_BUDGETS_PATH ?? join(homedir(), ".ra", "budgets.json");
}

export interface BudgetState {
  task: ScopeSpend & { id: string | null; escalations: number };
  session: ScopeSpend;
  daily: ScopeSpend & { date: string };
  monthly: ScopeSpend & { month: string };
  caps: BudgetCaps;
}

/**
 * Spend ledger: day/month persist to ~/.ra/budgets.json (atomic writes,
 * corrupt file backed up like the lane ledger); task/session scopes are
 * process state (a task is one runFullDevTask / agent run; a session is
 * one process). Pre-call checks use estimates; post-call records measured
 * usage — a call that lands over a cap because the estimate was low is
 * recorded honestly and the NEXT call denies.
 */
export class BudgetLedger {
  private file: BudgetFile;
  private taskSpend: ScopeSpend = zeroSpend();
  private taskId: string | null = null;
  private taskEscalations = 0;
  private sessionSpend: ScopeSpend = zeroSpend();
  private readonly nowFn: () => number;

  constructor(
    private readonly path: string = budgetLedgerPath(),
    now: () => number = () => Date.now(),
  ) {
    this.nowFn = now;
    this.file = this.load();
  }

  private dayKey(now: number): string {
    return new Date(now).toISOString().slice(0, 10);
  }

  private monthKey(now: number): string {
    return new Date(now).toISOString().slice(0, 7);
  }

  private load(): BudgetFile {
    const now = this.nowFn();
    const fresh: BudgetFile = {
      version: 1,
      day: { date: this.dayKey(now), ...zeroSpend() },
      month: { month: this.monthKey(now), ...zeroSpend() },
    };
    // W1-m residual (2026-12-21, PROVISIONAL cap): budget ledger was
    // read whole unbounded at gateway construction — fifo blocked
    // every provider call, huge file OOM'd. Oversize/non-regular
    // takes the existing corrupt path (backup + fresh + warn).
    const bounded = readJsonFileBounded(this.path, BUDGET_LEDGER_MAX_BYTES);
    if (!bounded.ok && bounded.reason === "missing") return fresh;
    try {
      if (!bounded.ok) throw new Error(`${bounded.reason}${bounded.size !== undefined ? ` (${bounded.size} bytes, cap ${BUDGET_LEDGER_MAX_BYTES})` : ""}`);
      const parsed = bounded.value as BudgetFile;
      if (!parsed || typeof parsed !== "object" || !parsed.day || !parsed.month) throw new Error("not a budget ledger");
      return parsed;
    } catch (e) {
      try { renameSync(this.path, `${this.path}.corrupt-${Date.now()}`); } catch { /* best effort */ }
      console.warn(`${BRAND.proseName} budgets: ${this.path} was corrupt (${String(e instanceof Error ? e.message : e).slice(0, 80)}) — backed up, starting fresh.`);
      return fresh;
    }
  }

  private saveWarned = false;

  private save(): void {
    // Save/load byte-cap symmetry (2026-12-26): load bounds
    // BUDGET_LEDGER_MAX_BYTES, save wrote pretty JSON unbounded —
    // a just-under-cap ledger expanded past it and the next load
    // backed it up as corrupt and reset spend to $0 (budget
    // bypass). Compact fallback, else refuse by name, prior file
    // untouched, accounting continues in-memory (lane pattern).
    try {
      writeJsonAtomic(this.path, this.file, BUDGET_LEDGER_MAX_BYTES);
    } catch (e) {
      if (!this.saveWarned) {
        this.saveWarned = true;
        console.warn(`${BRAND.proseName} budgets: cannot write ${this.path} (${e instanceof Error ? e.message : String(e)}) — accounting continues in-memory; trim/archive the ledger to persist.`);
      }
    }
  }

  /** Roll day/month windows to `now`; returns true when a window rolled. */
  private roll(now: number): boolean {
    let rolled = false;
    if (this.file.day.date !== this.dayKey(now)) {
      this.file.day = { date: this.dayKey(now), ...zeroSpend() };
      rolled = true;
    }
    if (this.file.month.month !== this.monthKey(now)) {
      this.file.month = { month: this.monthKey(now), ...zeroSpend() };
      rolled = true;
    }
    return rolled;
  }

  /** Start a fresh task scope (called by runner/agent entry points). */
  beginTask(id: string): void {
    this.taskId = id;
    this.taskSpend = zeroSpend();
    this.taskEscalations = 0;
  }

  /** Count one cloud escalation against the task cap. Returns the new count. */
  noteEscalation(): number {
    this.taskEscalations += 1;
    return this.taskEscalations;
  }

  state(caps: BudgetCaps, now = this.nowFn()): BudgetState {
    if (this.roll(now)) this.save();
    return {
      task: { ...this.taskSpend, id: this.taskId, escalations: this.taskEscalations },
      session: { ...this.sessionSpend },
      daily: { ...this.file.day },
      monthly: { ...this.file.month },
      caps,
    };
  }

  /**
   * Pre-call budget check for an external call. Throws BudgetExhaustedError
   * naming the binding scope when the estimate would breach a cap.
   * Local calls are never budget-denied (own hardware; lane pacing still
   * applies upstream).
   */
  assertWithinBudget(caps: BudgetCaps, estUsd: number, estTokens: number, now = this.nowFn()): void {
    if (this.roll(now)) this.save();
    const checks: Array<[BudgetExhaustedError["scope"], ScopeSpend, number | undefined, number | undefined]> = [
      ["task", this.taskSpend, caps.taskUsd, caps.taskTokens],
      ["session", this.sessionSpend, caps.sessionUsd, caps.sessionTokens],
      ["daily", this.file.day, caps.dailyUsd, caps.dailyTokens],
      ["monthly", this.file.month, caps.monthlyUsd, caps.monthlyTokens],
    ];
    for (const [scope, spend, usdCap, tokenCap] of checks) {
      if (usdCap != null && usdCap > 0 && spend.usd + estUsd > usdCap) {
        throw new BudgetExhaustedError(
          `budget exhausted (${scope}): $${spend.usd.toFixed(4)} spent + ~$${estUsd.toFixed(4)} estimated exceeds the $${usdCap.toFixed(2)} ${scope} cap — cloud call denied; local fallback or checkpoint`,
          scope,
        );
      }
      if (tokenCap != null && tokenCap > 0 && spend.tokens + estTokens > tokenCap) {
        throw new BudgetExhaustedError(
          `budget exhausted (${scope}): ${spend.tokens.toLocaleString()} tokens spent + ~${estTokens.toLocaleString()} estimated exceeds the ${tokenCap.toLocaleString()} ${scope} token cap — cloud call denied; local fallback or checkpoint`,
          scope,
        );
      }
    }
    if (caps.maxEscalationsPerTask != null && caps.maxEscalationsPerTask > 0 && this.taskEscalations >= caps.maxEscalationsPerTask) {
      throw new BudgetExhaustedError(
        `budget exhausted (escalation): ${this.taskEscalations} cloud escalations this task reaches the cap of ${caps.maxEscalationsPerTask} — cloud call denied; local fallback or checkpoint`,
        "escalation",
      );
    }
  }

  /** Record measured spend after a completed external call. */
  record(spend: { usd: number; tokens: number }, now = this.nowFn()): void {
    this.roll(now);
    for (const s of [this.taskSpend, this.sessionSpend, this.file.day, this.file.month]) {
      s.usd += Math.max(0, spend.usd);
      s.tokens += Math.max(0, Math.floor(spend.tokens));
      s.calls += 1;
    }
    this.save();
  }
}

// ------------------------------------------------------------ installed policy

let installed: { policy: ProviderPolicy; ledger: BudgetLedger } | null = null;

/** Install the process-wide provider policy (production entry points). */
export function installProviderPolicy(policy: ProviderPolicy, ledger: BudgetLedger = new BudgetLedger()): void {
  installed = { policy, ledger };
}

/** Remove the installed policy (test hygiene; production never calls this). */
export function clearProviderPolicy(): void {
  installed = null;
}

export function currentProviderPolicy(): ProviderPolicy | null {
  return installed?.policy ?? null;
}

export function currentBudgetLedger(): BudgetLedger | null {
  return installed?.ledger ?? null;
}

export interface ProviderCallDesc {
  baseURL: string;
  kind: "cloud" | "local";
  model: string;
  /** Estimated input tokens (chars/4 at the call site). */
  estTokensIn?: number;
  /** Estimated output tokens (maxTokens when known). */
  estTokensOut?: number;
  /** True when this call escalates above the task's starting level. */
  escalation?: boolean;
}

/**
 * THE gate. Called by every provider-client method before any fetch.
 * Throws PolicyDeniedError / BudgetExhaustedError; returns the endpoint
 * class when the call may proceed. No installed policy → allow (legacy).
 */
export function assertProviderCallAllowed(desc: ProviderCallDesc): EndpointClass {
  if (!installed) return classifyEndpoint(desc.baseURL, desc.kind);
  const { policy, ledger } = installed;
  const endpoint = resolveEndpointClass(desc, policy.endpointClassOverrides);
  const { mode } = policy;

  if (endpoint === "external") {
    if (mode === "offline") {
      throw new PolicyDeniedError(
        `offline mode: external provider call denied (${desc.model} via ${desc.baseURL}) — OFFLINE makes zero external requests; configure a local model or change intelligence.mode`,
        mode,
        endpoint,
      );
    }
    if (mode === "local-first" && !policy.cloudAuthorized) {
      throw new PolicyDeniedError(
        `local-first mode: cloud call denied (${desc.model} via ${desc.baseURL}) — cloud requires explicit authorization (set intelligence.cloud.authorized or select a cloud model as the configured primary)`,
        mode,
        endpoint,
      );
    }
    // hybrid / performance / cloud-only / authorized local-first:
    // budgets bind every external call, pre-call.
    const estIn = desc.estTokensIn ?? 0;
    const estOut = desc.estTokensOut ?? 1024;
    const estUsd = estimateCost(desc.model, estIn, estOut);
    ledger.assertWithinBudget(policy.budgets, estUsd, estIn + estOut);
    if (desc.escalation) ledger.noteEscalation();
  } else if (mode === "cloud-only") {
    throw new PolicyDeniedError(
      `cloud-only mode: local provider call denied (${desc.model} via ${desc.baseURL}) — CLOUD-ONLY is explicit config; change intelligence.mode to use local models`,
      mode,
      endpoint,
    );
  }
  return endpoint;
}

/**
 * Record a completed call's measured spend (external calls only; local
 * calls cost $0 and skip the ledger). Called beside recordLaneFromChat.
 */
export function recordProviderSpend(desc: { baseURL: string; kind: "cloud" | "local"; model: string; tokensIn: number; tokensOut: number }): void {
  if (!installed) return;
  if (resolveEndpointClass(desc, installed.policy.endpointClassOverrides) !== "external") return;
  installed.ledger.record({
    usd: estimateCost(desc.model, desc.tokensIn, desc.tokensOut),
    tokens: desc.tokensIn + desc.tokensOut,
  });
}

/**
 * Would this endpoint be allowed under the installed policy right now?
 * Non-throwing twin of the gate for candidate filtering (fallback chains
 * are filtered BEFORE any attempt, so a denied provider is never even
 * probed). Budget headroom uses a nominal estimate.
 */
export function endpointAllowed(baseURL: string, kind: "cloud" | "local", model: string): { allowed: boolean; reason?: string } {
  try {
    assertProviderCallAllowed({ baseURL, kind, model, estTokensIn: 1, estTokensOut: 1 });
    return { allowed: true };
  } catch (e) {
    return { allowed: false, reason: e instanceof Error ? e.message : String(e) };
  }
}
