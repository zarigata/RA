// intelligence-cli.ts — `ra intelligence show|mode|route|registry|journal` (P7).
//
// show     resolved mode, tier slots with provenance, cloud authorization,
//          budget caps + live spend state, registry summary.
// mode     show the active mode; `mode <name>` writes intelligence.mode
//          through the config-edit path (validated, secret-safe).
// route    dry-run the routing engine for a sample task and explain the
//          decision (inputs, candidates, chosen, rejected reasons).
// registry the measured capability records routing selects from.
// journal  recent routing decisions ("why this model").
//
// All surfaces support --json. Exit codes: 0 ok · 2 usage · 3 config.

import { loadRaConfig, type RaConfig } from "../../anubis/src/config.ts";
import { currentBudgetLedger, installProviderPolicy, INTELLIGENCE_MODES } from "../../anubis/src/provider-gateway.ts";
import { sharedCapabilityRegistry } from "./agent.ts";
import { EXIT } from "./exit-codes.ts";
import {
  LEVELS,
  LEVEL_INDEX,
  policyFromIntelligence,
  resolveIntelligence,
  type ResolvedIntelligence,
} from "./intelligence-config.ts";
import { ANUBIS_HOME } from "./paths.ts";
import { routeIntelligence } from "./routing-engine.ts";
import { formatJournalRecord, sharedRoutingJournal } from "./routing-journal.ts";
import { sharedLaneLedger } from "./usage-lanes.ts";

export interface IntelligenceCliResult {
  code: number;
  text: string;
  data?: unknown;
}

function showData(config: RaConfig, resolved: ResolvedIntelligence): unknown {
  installProviderPolicy(policyFromIntelligence(resolved));
  const ledger = currentBudgetLedger();
  const budgets = ledger?.state(resolved.budgets);
  const registry = sharedCapabilityRegistry();
  return {
    mode: resolved.mode,
    modeSource: resolved.modeSource,
    cloudAuthorized: resolved.cloudAuthorized,
    cloudAuthorizedSource: resolved.cloudAuthorizedSource,
    routingEnabled: resolved.routingEnabled,
    tiers: Object.fromEntries(
      LEVELS.map((l) => [l, { level: LEVEL_INDEX[l], model: resolved.tiers[l].model ?? null, source: resolved.tiers[l].source, ...(resolved.tiers[l].allowCloud != null ? { allowCloud: resolved.tiers[l].allowCloud } : {}) }]),
    ),
    budgets: { caps: resolved.budgets, state: budgets ?? null },
    registry: { models: registry.size, measured: registry.all().filter((r) => r.bestPassAt1 != null).length },
    stall: resolved.stall,
    mentor: resolved.mentor,
    memory: resolved.memory,
    verification: resolved.verification,
    configured: resolved.configured,
  };
}

function showText(config: RaConfig, resolved: ResolvedIntelligence): string {
  const data = showData(config, resolved) as {
    budgets: { state: { task: { usd: number; tokens: number; escalations: number }; daily: { usd: number; tokens: number }; monthly: { usd: number; tokens: number } } | null };
    registry: { models: number; measured: number };
  };
  const lines: string[] = [];
  lines.push(`RA intelligence — mode: ${resolved.mode} (${resolved.modeSource})`);
  lines.push(`cloud authorization: ${resolved.cloudAuthorized ? "yes" : "no"} (${resolved.cloudAuthorizedSource})`);
  lines.push(`routing: ${resolved.routingEnabled ? "evidence-ranked (intelligence block present)" : "journal-only (no intelligence block; role defaults stand)"}`);
  lines.push("");
  lines.push("levels:");
  for (const level of LEVELS) {
    const slot = resolved.tiers[level];
    lines.push(`  L${LEVEL_INDEX[level]} ${level.padEnd(7)} ${slot.model ?? "(deterministic — no model)"}  [${slot.source}]${slot.allowCloud != null ? ` allow_cloud=${slot.allowCloud}` : ""}`);
  }
  lines.push("");
  const caps = resolved.budgets;
  const capText = Object.entries(caps).length
    ? Object.entries(caps).map(([k, v]) => `${k}=${v}`).join(" · ")
    : "none configured (lane windows still pace; set intelligence.budgets for hard caps)";
  lines.push(`budget caps: ${capText}`);
  const st = data.budgets.state;
  if (st) {
    lines.push(`spend: task $${st.task.usd.toFixed(4)} (${st.task.tokens.toLocaleString()} tok, ${st.task.escalations} escalations) · today $${st.daily.usd.toFixed(4)} · month $${st.monthly.usd.toFixed(4)}`);
  }
  lines.push(`capability registry: ${data.registry.models} models, ${data.registry.measured} with measured pass@1 (ra intelligence registry)`);
  const s = resolved.stall;
  lines.push(`escalation (M3): repeated-failure threshold ${s.maxRepeatedFailures} · no-progress ${s.maxNoProgressCycles} cycles · reasoning-loop ${s.maxReasoningWithoutEdits} steps · regression +${s.regressionGrowthThreshold} · cap ${s.maxEscalations}/task · cooldown ${s.escalationCooldownSteps} steps · mentor direct implementation ${resolved.mentor.directImplementation ? "ON (policy-gated)" : "off (local implements)"}`);
  lines.push(`experience (M4): memory ${resolved.memory.enabled ? "enabled" : "disabled"} · retrieval threshold ${resolved.memory.retrievalThreshold} · training export ${resolved.memory.trainingExportEnabled ? "enabled" : "disabled (default)"} · weight training never automatic (ra experience list)`);
  lines.push(`verification (M3): ${resolved.verification.command ? `command: ${resolved.verification.command}` : "no command configured (test evidence gates completion when present)"} · completion rejections tolerated ${s.maxCompletionRejections}`);
  lines.push("modes: offline (zero external) · local-first (cloud needs authorization) · hybrid (auto within budget) · performance (quality-first) · cloud-only (explicit only)");
  return lines.join("\n");
}

/** `ra intelligence show|mode|route|registry|journal [--json] [--cwd DIR]` */
export function runIntelligenceCommand(args: string[], opts: { root?: string; cwd?: string } = {}): IntelligenceCliResult {
  const asJson = args.includes("--json");
  const positional = args.filter((a) => !a.startsWith("--"));
  const sub = positional[0] ?? "show";
  let config: RaConfig;
  try {
    config = loadRaConfig(opts.root ?? ANUBIS_HOME);
  } catch (e) {
    return { code: EXIT.CONFIG, text: `ra intelligence: ${e instanceof Error ? e.message : String(e)}` };
  }
  let resolved: ResolvedIntelligence;
  try {
    resolved = resolveIntelligence(config);
  } catch (e) {
    return { code: EXIT.CONFIG, text: `ra intelligence: ${e instanceof Error ? e.message : String(e)}` };
  }

  if (sub === "show") {
    const data = showData(config, resolved);
    return { code: EXIT.OK, text: showText(config, resolved), data };
  }

  if (sub === "mode") {
    const target = positional[1];
    if (!target) {
      const data = { mode: resolved.mode, modeSource: resolved.modeSource, cloudAuthorized: resolved.cloudAuthorized, cloudAuthorizedSource: resolved.cloudAuthorizedSource };
      return {
        code: EXIT.OK,
        text: `mode: ${resolved.mode} (${resolved.modeSource})\ncloud authorized: ${resolved.cloudAuthorized} (${resolved.cloudAuthorizedSource})\nchange with: ra intelligence mode <${INTELLIGENCE_MODES.join("|")}>`,
        data,
      };
    }
    if (!(INTELLIGENCE_MODES as readonly string[]).includes(target)) {
      return { code: EXIT.USAGE, text: `ra intelligence mode: unknown mode '${target}' (expected ${INTELLIGENCE_MODES.join(" | ")})` };
    }
    return {
      code: EXIT.OK,
      text: `set it with: ra config edit intelligence.mode ${target}\n(then verify: ra config validate && ra intelligence show)`,
      data: { mode: resolved.mode, requested: target, apply: `ra config edit intelligence.mode ${target}` },
    };
  }

  if (sub === "route") {
    const task = positional.slice(1).join(" ").trim();
    if (!task) return { code: EXIT.USAGE, text: 'ra intelligence route: missing task. Usage: ra intelligence route "<task>" [--json]' };
    installProviderPolicy(policyFromIntelligence(resolved));
    const decision = routeIntelligence({
      task,
      resolved,
      config,
      registry: sharedCapabilityRegistry(),
      ledger: sharedLaneLedger(config),
      allowScarab: true,
    });
    const data = {
      action: decision.action,
      level: decision.level,
      model: decision.model,
      reason: decision.reason,
      ...(decision.waitUntil ? { waitUntil: decision.waitUntil } : {}),
      journal: decision.journal,
    };
    return { code: EXIT.OK, text: formatJournalRecord(decision.journal), data };
  }

  if (sub === "registry") {
    const registry = sharedCapabilityRegistry();
    const data = registry.toJSON();
    const lines = [`capability registry — ${registry.size} models (measured evidence only; sources per record)`];
    for (const rec of registry.all()) {
      const suites = Object.entries(rec.suites).map(([s, e]) => `${s}:${(e.cleanPassAt1 ?? e.passAt1).toFixed(3)}`).join(" ") || "unmeasured";
      lines.push(`  ${rec.model} [${rec.costClass}] pass@1 ${suites} · tool-rel ${rec.toolCall?.reliability == null ? "unrecorded" : rec.toolCall.reliability.toFixed(3)} · ctx ${rec.contextTokens?.toLocaleString() ?? "?"} · health ${rec.health}`);
    }
    return { code: EXIT.OK, text: lines.join("\n"), data };
  }

  if (sub === "journal") {
    const records = sharedRoutingJournal().read({ limit: 10 });
    const data = { records };
    return {
      code: EXIT.OK,
      text: records.length ? records.map(formatJournalRecord).join("\n") : "routing journal is empty (no decisions recorded yet)",
      data,
    };
  }

  return { code: EXIT.USAGE, text: `ra intelligence: unknown subcommand '${sub}'. Usage: ra intelligence show|mode|route|registry|journal [--json]` };
}
