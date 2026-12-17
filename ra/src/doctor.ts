import { existsSync } from "node:fs";
import { loadEnv } from "../../anubis/src/env.ts";
import { OllamaClient, pickOllamaEndpoint } from "../../anubis/src/ollama.ts";
import { ANUBIS_HOME } from "./paths.ts";
import { EXIT, classifyError } from "./exit-codes.ts";
import { BRAND } from "./brand.ts";

/**
 * Doctor exit code = worst check severity (P4.5 contract): a config
 * failure (3) outranks a provider/auth failure (4), which outranks a
 * plain runtime failure (1) — fix in that order.
 */
export function doctorExitCode(checks: DoctorCheck[]): number {
  const failed = checks.filter((c) => c.status === "fail");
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
}

/** Category for a check id — one mapping so ids and categories never drift. */
export function categoryForCheck(id: string): DoctorCategory {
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
  for (const c of checks) byCategory[c.category][c.status]++;
  const rank = (c: DoctorCheck) => (c.id.startsWith("config.") ? 0 : /^(network|models|auth)\./.test(c.id) ? 1 : 2);
  const failures = checks
    .filter((c) => c.status === "fail")
    .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  return {
    pass: checks.filter((c) => c.status === "pass").length,
    fail: failures.length,
    info: checks.filter((c) => c.status === "info").length,
    byCategory,
    failures,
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

/** --summary text: counts by severity, failures worst-first, grouped by category. */
export function formatDoctorSummary(report: DoctorReport, checks: DoctorCheck[], category?: DoctorCategory): string {
  const s = summarizeDoctor(checks);
  const lines: string[] = [`${BRAND.proseName} doctor v${report.version} — summary${category ? ` (category: ${category})` : ""}`];
  lines.push(`pass ${s.pass} · fail ${s.fail} · info ${s.info} · exit ${report.exitCode}`);
  if (s.failures.length) {
    lines.push("", "Failures (worst first):");
    for (const f of s.failures) lines.push(`  ✗ [${f.category}] ${f.id} — ${f.name}${f.fix ? `\n    → ${f.fix}` : ""}`);
  }
  lines.push("", "By category:");
  for (const cat of DOCTOR_CATEGORIES) {
    const c = s.byCategory[cat];
    if (category && cat !== category) continue;
    lines.push(`  ${cat}: pass ${c.pass} · fail ${c.fail} · info ${c.info}`);
    for (const chk of checks.filter((x) => x.category === cat)) {
      const mark = chk.status === "pass" ? "✓" : chk.status === "fail" ? "✗" : "○";
      lines.push(`    ${mark} ${chk.id} — ${chk.name}${chk.detail ? ` (${chk.detail})` : ""}`);
    }
  }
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
      say(`${mark(true)} lane already working (${cfg.small_model}) — nothing to fix`);
      if (json) printReport(before, true, { attempted: true, action: "none", reason: "lane already working" }, opts);
      return before.exitCode;
    }
    const { configPath } = saveSetupChoice({ root: ANUBIS_HOME, found, small: pick.small, big: pick.big });
    say(`${mark(true)} wrote ${pick.small ?? "(none)"} → ${configPath}`);
    const after = await doctorReport();
    say(`\n${BRAND.proseName} doctor (after fix) — exit ${after.exitCode}`);
    if (json) printReport(after, true, { attempted: true, action: "wrote-config", configPath }, opts);
    else printReport(after, false, undefined, opts);
    return after.exitCode;
  } catch (e) {
    console.error(`${BRAND.proseName} doctor --fix failed: ${String(e)}`);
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
  const check = (id: string, name: string, pass: boolean, fix: string) => {
    checks.push({ id, category: categoryForCheck(id), name, status: pass ? "pass" : "fail", ...(pass ? {} : { fix }) });
    say(`${pass ? marks.pass : marks.fail} ${name}`);
    if (!pass) {
      say(`  → ${fix}`);
      ok = false;
    }
  };
  const info = (id: string, name: string, detail?: string) => {
    checks.push({ id, category: categoryForCheck(id), name, status: "info", ...(detail ? { detail } : {}) });
  };

  check("runtime.bun", "bun installed", !!Bun.version, "curl -fsSL https://bun.sh/install | bash");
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
  const { profileNotableRegex } = await import("../../anubis/src/ping.ts");
  const notable = profileNotableRegex(config ?? undefined);

  try {
    const { pingAll, formatPings } = await import("../../anubis/src/ping.ts");
    const pings = await pingAll(process.env as Record<string, string>, config ?? undefined);
    say(formatPings(pings, config?.small_model));
    const lan = pings.find((p) => p.name !== "local" && p.name !== "cloud");
    const local = pings.find((p) => p.name === "local");
    // Small is reachable if EITHER the LAN box or localhost is up (fallback chain).
    check("network.ollama-small", "Ollama small reachable", !!(lan?.ok || local?.ok), "start ollama on your LAN server (OLLAMA_LAN_URL) or localhost");
  } catch {
    check("network.ollama-ping", "Ollama ping", false, "network / ollama down");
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
      const { contextPolicy, formatContext, modelMaxContextLive, usableContext } = await import("../../anubis/src/context-limits.ts");
      const policy = contextPolicy(config ?? {});
      say(`○ adaptive context ${policy.adaptive ? "ON" : "OFF"} · low/critical ${Math.round(policy.lowWatermark * 100)}%/${Math.round(policy.criticalWatermark * 100)}% · continuations ≤${policy.resumeLimit}`);
      info("context.policy", "adaptive context", `${policy.adaptive ? "ON" : "OFF"} low/critical ${Math.round(policy.lowWatermark * 100)}%/${Math.round(policy.criticalWatermark * 100)}% continuations ≤${policy.resumeLimit}`);
      for (const m of small.availableModels.slice(0, 5)) {
        const max = await modelMaxContextLive(small, m, config ?? {});
        say(`    ${m} — ${formatContext(usableContext(max, m, small.kind, policy), max)}`);
      }
    } catch { /* registry display is best-effort */ }
  } catch {
    check("models.small", "Small Ollama LAN / localhost", false, "set OLLAMA_LAN_URL in anubis/.env (e.g. http://your-lan-server:11434)");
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
      check("models.cloud-big", "Ollama Cloud BIG", false, String(e));
    }
  } else {
    say("○ OLLAMA_API_KEY not set (needed for BIG / cloud models)");
    info("auth.ollama-api-key", "OLLAMA_API_KEY", "not set (needed for BIG / cloud models)");
  }

  if (!process.env.ZAI_API_KEY) {
    say("○ ZAI_API_KEY not set (optional)");
    info("auth.zai-api-key", "ZAI_API_KEY", "not set (optional)");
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
