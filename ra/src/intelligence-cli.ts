// intelligence-cli.ts — `ra intelligence show|mode|route|registry|journal|observe|tribunal|providers|hardware` (P7).
//
// show     resolved mode, tier slots with provenance, cloud authorization,
//          budget caps + live spend state, registry summary.
// mode     show the active mode; `mode <name>` writes intelligence.mode
//          through the config-edit path (validated, secret-safe).
// route    dry-run the routing engine for a sample task and explain the
//          decision (inputs, candidates, chosen, rejected reasons).
// registry the measured capability records routing selects from.
// journal  recent routing decisions ("why this model").
// observe  M5 observability snapshot (§15): ladder, active model,
//          escalations, budget burn, memories, tribunal, success
//          rates, provider health, hardware — real data only.
// tribunal recent quality-tribunal verdicts (§9) from the journal.
// providers compatibility matrix + persisted provider health (§10).
// hardware detected hardware + labelled model-fit estimates (§10).
//
// All surfaces support --json. Exit codes: 0 ok · 2 usage · 3 config.

import { loadRaConfig, type RaConfig } from "../../anubis/src/config.ts";
import { currentBudgetLedger, installProviderPolicy, INTELLIGENCE_MODES } from "../../anubis/src/provider-gateway.ts";
import { sharedCapabilityRegistry } from "./agent.ts";
import { EXIT } from "./exit-codes.ts";
import { BRAND } from "./brand.ts";
import { sharedExperienceStore } from "./experience-store.ts";
import { detectHardware, estimateModelFit, formatFit, formatHardware } from "./hardware.ts";
import {
  LEVELS,
  LEVEL_INDEX,
  policyFromIntelligence,
  resolveIntelligence,
  type ResolvedIntelligence,
} from "./intelligence-config.ts";
import { buildIntelligenceSnapshot, formatIntelligenceSnapshot } from "./observability.ts";
import { ANUBIS_HOME } from "./paths.ts";
import { levelDisplayName } from "../../anubis/src/ui.ts";
import { formatCompatMatrix, PROVIDER_COMPAT } from "./provider-compat.ts";
import { formatProviderHealth, latestProviderHealth } from "./provider-health.ts";
import { routeIntelligence } from "./routing-engine.ts";
import { formatJournalRecord, sharedRoutingJournal } from "./routing-journal.ts";
import { sharedLaneLedger } from "./usage-lanes.ts";
import { boundCliJoin, boundCliText, CLI_PROSE_MAX } from "./cli-output.ts";

/* W1-m delegated render bounds (PROVISIONAL): intelligence result
 * text echoed config/store/argv fields whole with uncapped rows.
 * Identifier 512 / prose 2,048 / rows 100, truncation/omission
 * named, normal output byte-identical, --json data untouched. */
const id = (v: unknown, label: string) => boundCliText(v, label, "intelligence");
const prose = (v: unknown, label: string) => boundCliText(v, label, "intelligence", CLI_PROSE_MAX);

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
      LEVELS.map((l) => [l, { level: LEVEL_INDEX[l], model: resolved.tiers[l].model ?? null, source: resolved.tiers[l].source, ...(resolved.tiers[l].allowCloud != null ? { allowCloud: resolved.tiers[l].allowCloud } : {}), ...(resolved.tiers[l].endpointClass ? { endpointClass: resolved.tiers[l].endpointClass } : {}) }]),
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
  lines.push(`${BRAND.proseName} intelligence — mode: ${id(resolved.mode, "mode")} (${id(resolved.modeSource, "mode source")})`);
  lines.push(`cloud authorization: ${resolved.cloudAuthorized ? "yes" : "no"} (${id(resolved.cloudAuthorizedSource, "cloud authorization source")})`);
  lines.push(`routing: ${resolved.routingEnabled ? "evidence-ranked (intelligence block present)" : "journal-only (no intelligence block; role defaults stand)"}`);
  lines.push("");
  lines.push("levels:");
  for (const level of LEVELS) {
    const slot = resolved.tiers[level];
    lines.push(`  L${LEVEL_INDEX[level]} ${levelDisplayName(level).padEnd(11)} ${slot.model == null ? "(deterministic — no model)" : id(slot.model, "model")}  [${id(slot.source, "source")}]${slot.allowCloud != null ? ` allow_cloud=${slot.allowCloud}` : ""}${slot.endpointClass ? ` endpoint_class=${id(slot.endpointClass, "endpoint class")}${slot.endpointClass === "local" ? " (local-class-via-gateway when the URL is remote — not true-local)" : ""}` : ""}`);
  }
  lines.push("");
  const caps = resolved.budgets;
  const capText = Object.entries(caps).length
    ? boundCliJoin(Object.entries(caps).map(([k, v]) => `${id(k, "budget cap")}=${id(v, "budget cap value")}`), "intelligence", " · ", "budget caps", CLI_PROSE_MAX)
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
  lines.push(`verification (M3): ${resolved.verification.command ? `command: ${prose(resolved.verification.command, "verification command")}` : "no command configured (test evidence gates completion when present)"} · completion rejections tolerated ${s.maxCompletionRejections}`);
  lines.push(`tribunal (M5): independent review ${resolved.verification.independentReview ? "ON (builder never judges own work)" : "off"} · model review ${id(resolved.verification.modelReview, "model review")} · test-weakening ${resolved.verification.allowTestWeakening ? "WAIVED by config" : "blocked"} · visual ${resolved.verification.visualCommand ? `capture: ${prose(resolved.verification.visualCommand, "visual command")}` : "not applicable (no visual surface configured)"} · formal ${resolved.verification.formalCommands.length ? `${resolved.verification.formalCommands.length} declared check(s)` : "insufficient-evidence (none declared)"} (ra intelligence tribunal)`);
  lines.push(`observability (M5): ra intelligence observe (ladder · why-this-model · escalations · budget burn · memories · tribunal · provider health · hardware)`);
  const health = latestProviderHealth();
  lines.push(`provider health (M5): ${health.length ? boundCliJoin(health.map((h) => `${id(h.provider, "provider")}=${h.ok ? "OK" : "DOWN"}${h.stale ? " (stale)" : ""}`), "intelligence", " · ", "providers", CLI_PROSE_MAX) : "no probe records yet"} (ra intelligence providers)`);
  lines.push("modes: offline (zero external) · local-first (cloud needs authorization) · hybrid (auto within budget) · performance (quality-first) · cloud-only (explicit only)");
  return lines.join("\n");
}

/** `ra intelligence show|mode|route|registry|journal [--json] [--cwd DIR]` */
export function runIntelligenceCommand(args: string[], opts: { root?: string; cwd?: string } = {}): IntelligenceCliResult {
  const asJson = args.includes("--json");
  // Flag discipline (W2 sweep): flag-aware positional extraction —
  // a flag's value is never miscounted as a positional, unknown
  // flags and missing/garbage values are usage errors naming the fix.
  const usage = "ra intelligence show|mode [<mode>]|route \"<task>\"|registry|journal|observe|tribunal|providers|hardware [--params B] [--quant 4|8|16] [--context tokens] [--json]";
  const valueFlags = new Set(["--params", "--quant", "--context", "--cwd"]);
  const positional: string[] = [];
  const flagValues = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq >= 0 ? a.slice(0, eq) : a;
      if (name === "--json") {
        if (eq >= 0) return { code: EXIT.USAGE, text: `ra intelligence: --json takes no value. Usage: ${usage}` };
        continue;
      }
      if (valueFlags.has(name)) {
        const v = eq >= 0 ? a.slice(eq + 1) : args[i + 1];
        if (!v || v.startsWith("--")) return { code: EXIT.USAGE, text: `ra intelligence: ${name} needs a value. Usage: ${usage}` };
        flagValues.set(name, v);
        if (eq < 0) i++;
        continue;
      }
      return { code: EXIT.USAGE, text: `ra intelligence: unknown flag '${id(name, "flag")}'. Usage: ${usage}` };
    }
    positional.push(a);
  }
  const sub = positional[0] ?? "show";
  const hardwareFlags = ["--params", "--quant", "--context"].filter((f) => flagValues.has(f));
  if (hardwareFlags.length && sub !== "hardware") {
    return { code: EXIT.USAGE, text: `ra intelligence: ${hardwareFlags[0]} applies only to hardware (fix: ra intelligence hardware ${hardwareFlags[0]} <value>)` };
  }
  if (sub === "hardware") {
    const params = flagValues.get("--params");
    if (params !== undefined && !(Number.isFinite(Number(params)) && Number(params) > 0)) {
      return { code: EXIT.USAGE, text: `ra intelligence hardware: --params needs a positive number of billions (got '${id(params, "--params")}'; fix: --params 27)` };
    }
    const quant = flagValues.get("--quant");
    if (quant !== undefined && !["4", "8", "16"].includes(quant)) {
      return { code: EXIT.USAGE, text: `ra intelligence hardware: --quant must be 4, 8 or 16 (got '${id(quant, "--quant")}'; fix: --quant 4)` };
    }
    const context = flagValues.get("--context");
    if (context !== undefined && !(/^\d+$/.test(context) && Number(context) > 0)) {
      return { code: EXIT.USAGE, text: `ra intelligence hardware: --context needs a positive token count (got '${id(context, "--context")}'; fix: --context 8192)` };
    }
  }
  if (sub !== "route" && sub !== "mode" && positional.length > 1) {
    return { code: EXIT.USAGE, text: `ra intelligence: unexpected argument '${id(positional[1], "argument")}'. Usage: ${usage}` };
  }
  if (sub === "mode" && positional.length > 2) {
    return { code: EXIT.USAGE, text: `ra intelligence mode: unexpected argument '${id(positional[2], "argument")}'. Usage: ra intelligence mode [<mode>]` };
  }
  let config: RaConfig;
  try {
    config = loadRaConfig(opts.root ?? ANUBIS_HOME);
  } catch (e) {
    return { code: EXIT.CONFIG, text: `ra intelligence: ${prose(e instanceof Error ? e.message : String(e), "error")}` };
  }
  let resolved: ResolvedIntelligence;
  try {
    resolved = resolveIntelligence(config);
  } catch (e) {
    return { code: EXIT.CONFIG, text: `ra intelligence: ${prose(e instanceof Error ? e.message : String(e), "error")}` };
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
        text: `mode: ${id(resolved.mode, "mode")} (${id(resolved.modeSource, "mode source")})\ncloud authorized: ${resolved.cloudAuthorized} (${id(resolved.cloudAuthorizedSource, "cloud authorization source")})\nchange with: ra intelligence mode <${INTELLIGENCE_MODES.join("|")}>`,
        data,
      };
    }
    if (!(INTELLIGENCE_MODES as readonly string[]).includes(target)) {
      return { code: EXIT.USAGE, text: `ra intelligence mode: unknown mode '${id(target, "mode")}' (expected ${INTELLIGENCE_MODES.join(" | ")})` };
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
    const allRecs = registry.all();
    for (const rec of allRecs.slice(0, 100)) {
      const suites = boundCliJoin(Object.entries(rec.suites).map(([s, e]) => `${id(s, "suite")}:${(e.cleanPassAt1 ?? e.passAt1).toFixed(3)}`), "intelligence", " ", "suites", 512, 10) || "unmeasured";
      lines.push(`  ${id(rec.model, "model")} [${id(rec.costClass, "cost class")}] pass@1 ${suites} · tool-rel ${rec.toolCall?.reliability == null ? "unrecorded" : rec.toolCall.reliability.toFixed(3)} · ctx ${rec.contextTokens?.toLocaleString() ?? "?"} · health ${id(rec.health, "health")}`);
    }
    if (allRecs.length > 100) lines.push(`Showing 100 of ${allRecs.length} models (${allRecs.length - 100} more omitted in intelligence render: exceeds the 100-row cap).`);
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

  if (sub === "observe") {
    installProviderPolicy(policyFromIntelligence(resolved));
    const ledger = currentBudgetLedger();
    let lanes: Array<{ lane: string; usedTokens: number; capTokens: number | null; fraction: number; requests: number }> = [];
    try {
      const states = sharedLaneLedger(config).states(Date.now());
      lanes = [states.leverage, states.volume, states.local].map((s) => ({
        lane: s.lane,
        usedTokens: s.usedTokens,
        capTokens: s.tokenCap > 0 ? s.tokenCap : null,
        fraction: s.fraction,
        requests: s.requests,
      }));
    } catch { /* lanes unavailable: snapshot says so via empty list */ }
    const snapshot = buildIntelligenceSnapshot({
      config,
      resolved,
      journal: sharedRoutingJournal(),
      registry: sharedCapabilityRegistry(),
      budgetState: ledger?.state(resolved.budgets) ?? null,
      lanes,
      experienceStore: sharedExperienceStore(resolved.memory.tempTtlHours),
    });
    return { code: EXIT.OK, text: formatIntelligenceSnapshot(snapshot), data: snapshot };
  }

  if (sub === "tribunal") {
    const records = sharedRoutingJournal().read({ kind: "tribunal", limit: 10 });
    const waivers = sharedRoutingJournal().read({ kind: "tribunal-waiver" });
    const data = { records, waivers: waivers.length, independentReview: resolved.verification.independentReview, modelReview: resolved.verification.modelReview };
    const head = `quality tribunal (§9): independent review ${resolved.verification.independentReview ? "ON" : "off"} · model review ${id(resolved.verification.modelReview, "model review")} · test-weakening waivers ${waivers.length}`;
    return {
      code: EXIT.OK,
      text: records.length ? `${head}\n${records.map(formatJournalRecord).join("\n")}` : `${head}\nno tribunal verdicts recorded yet (verdicts land when an intelligence-configured run claims DONE)`,
      data,
    };
  }

  if (sub === "providers") {
    const health = latestProviderHealth();
    const data = { compat: PROVIDER_COMPAT, health };
    return { code: EXIT.OK, text: `${formatCompatMatrix()}\n\n${formatProviderHealth(health)}`, data };
  }

  if (sub === "hardware") {
    const hardware = detectHardware();
    const flag = (name: string): number | undefined => {
      const v = flagValues.get(name);
      if (v === undefined) return undefined;
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    };
    const fits: string[] = [];
    const fitData: unknown[] = [];
    const explicitParams = flag("--params");
    const targets: Array<{ label: string; paramsB: number }> = [];
    if (explicitParams) {
      targets.push({ label: `${explicitParams}B model`, paramsB: explicitParams });
    } else {
      for (const level of ["anubis", "horus", "thoth"] as const) {
        const model = resolved.tiers[level].model;
        if (!model) continue;
        const m = model.match(/(\d+(?:\.\d+)?)\s*b\b/i);
        if (m) targets.push({ label: `${levelDisplayName(level)} ${model}`, paramsB: Number(m[1]) });
        else fits.push(`${levelDisplayName(level)} ${id(model, "model")}: parameter count not parseable from model id — use --params <B> for a fit estimate`);
      }
    }
    for (const t of targets) {
      const fit = estimateModelFit({
        paramsB: t.paramsB,
        quantBits: flag("--quant") ?? 4,
        contextTokens: flag("--context") ?? 8192,
        hardware,
      });
      fits.push(formatFit(fit, t.label));
      fitData.push({ label: t.label, ...fit });
    }
    const data = { hardware, fits: fitData };
    return {
      code: EXIT.OK,
      text: `${formatHardware(hardware)}${fits.length ? `\n\nmodel fit (estimates; --params B --quant bits --context tokens to override):\n${fits.join("\n")}` : "\n\nno tier model with a parseable parameter count — use: ra intelligence hardware --params 27 --quant 4 --context 8192"}`,
      data,
    };
  }

  return { code: EXIT.USAGE, text: `ra intelligence: unknown subcommand '${id(sub, "subcommand")}'. Usage: ra intelligence show|mode|route|registry|journal|observe|tribunal|providers|hardware [--json]` };
}
