// src/setup.ts — CLI glue for `ra setup`: flags, subnet derivation, progress
// printing, exit codes. Model logic lives in anubis/src/setup.ts.

import { scanLocalTargets, scanLanTargets, deriveSubnet, pickDefaults, saveSetupChoice, setupResult, setupSummary, pingUrl, type SetupFound, type ScanFn, type SetupResult } from "../../anubis/src/setup.ts";
import { loadRaConfig } from "../../anubis/src/config.ts";
import { loadEnv } from "../../anubis/src/env.ts";
import { ANUBIS_HOME } from "./paths.ts";
import { EXIT } from "./exit-codes.ts";
import { BRAND } from "./brand.ts";
import { resolveHarness } from "./harness/matrix.ts";
import { assessRuntimeFeatures, verifiedRuntimeFeatures } from "./harness/runtime-features.ts";

/* W1-m render bounds (PROVISIONAL): scan host/name/label, subnet,
 * skipped reason, config path, lane + warning echoes rendered whole.
 * Identifier 512 / path+prose 2,048 mirror prior W1-m caps;
 * truncation named, normal output byte-identical, result/--json
 * data untouched. setupSummary bounded in anubis/src/setup.ts. */
export const SETUP_RENDER_ID_MAX_CHARS = 512;
export const SETUP_RENDER_PROSE_MAX_CHARS = 2_048;
export const SETUP_RENDER_ROWS_MAX = 100;
function boundSetupEcho(v: unknown, label: string, cap = SETUP_RENDER_ID_MAX_CHARS): string {
  const s = typeof v === "string" ? v : v == null ? "" : String(v);
  return s.length <= cap ? s : `${s.slice(0, cap)}… [${label} truncated in setup render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
const setupNum = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export interface SetupRuntimeFeatureWarning {
  lane: "small" | "big";
  /** Lane value as picked, e.g. "ollama-lan/sabi-noema-1.5". */
  model: string;
  feature: string;
  reason: string;
}

/**
 * Local degraded-load warnings for a setup pick (ROADMAP residual):
 * a picked local model whose profile requires a runtime feature
 * stock servers silently drop (LoopRes class) is named at pick
 * time — before the first run/bench under-rates it. Warn, never
 * refuse or re-pick (PROVISIONAL, same law as doctor/agent bind);
 * operator verification via RA_VERIFIED_RUNTIME_FEATURES silences
 * by feature. Same model on both lanes warns once.
 */
export function setupRuntimeFeatureWarnings(
  pick: { small?: string; big?: string },
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): SetupRuntimeFeatureWarning[] {
  const verified = verifiedRuntimeFeatures(env);
  const out: SetupRuntimeFeatureWarning[] = [];
  const seen = new Set<string>();
  for (const lane of ["small", "big"] as const) {
    const model = pick[lane];
    if (!model) continue;
    const bare = model.includes("/") ? model.slice(model.indexOf("/") + 1) : model;
    const assessment = assessRuntimeFeatures({
      profile: resolveHarness(bare),
      model: bare,
      lane: "local",
      verifiedFeatures: verified,
    });
    for (const warning of assessment.warnings) {
      const key = `${bare}\0${warning.feature}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ lane, model, feature: warning.feature, reason: warning.reason });
    }
  }
  return out;
}

export interface SetupFlags {
  rescan?: boolean;
  noLan?: boolean;
  lan?: boolean; // headless opt-in for the LAN scan (--lan, §5.3)
  json?: boolean;
  check?: boolean;
}

export interface SetupDeps {
  env?: Record<string, string | undefined>;
  root?: string;                 // config root (default ANUBIS_HOME)
  scanFn?: ScanFn;
  lanScan?: typeof import("../../anubis/src/lan.ts").scanSubnetBounded;
  log?: (line: string) => void;
  now?: () => number;
}

/** Run the (headless) setup flow. Returns the result object + exit code. */
export async function runSetup(flags: SetupFlags, deps: SetupDeps = {}): Promise<{ result: import("../../anubis/src/setup.ts").SetupResult; code: number }> {
  const env = deps.env ?? { ...loadEnv(ANUBIS_HOME) };
  const root = deps.root ?? ANUBIS_HOME;
  const log = deps.log ?? ((l: string) => console.log(l));
  const now = deps.now ?? Date.now;
  const ascii = env.RA_ASCII === "1" || env.RA_ASCII === "true" || env.TERM === "dumb";
  const mark = (ok: boolean) => (ascii ? (ok ? "+" : "x") : ok ? "✓" : "✗");

  // Existing config + working-lane check (rule 1 of §5.5).
  let cfg: import("../../anubis/src/config.ts").RaConfig | null = null;
  try { cfg = loadRaConfig(root); } catch { cfg = null; }
  const currentSmallOk = !!(cfg?.small_model && (await pingUrl("small", providerUrlForLane(env, cfg.small_model), 3000)).ok);
  const currentBigOk = !!(cfg?.model && (await pingUrl("big", providerUrlForLane(env, cfg.model), 1000)).ok);

  if (flags.check) {
    const { found } = await scanLocalTargets(env, deps.scanFn);
    const ok = found.length > 0 || currentSmallOk;
    if (!flags.json) {
      log(`${BRAND.proseName} setup check`);
      for (const f of found.slice(0, SETUP_RENDER_ROWS_MAX)) log(`${mark(true)} ${boundSetupEcho(f.host, "host")}:${setupNum(f.port)}  ${boundSetupEcho(f.name, "name")}  ${Array.isArray(f.models) ? f.models.length : 0} models  ${setupNum(f.ms)}ms`);
      if (found.length > SETUP_RENDER_ROWS_MAX) log(`… [+${found.length - SETUP_RENDER_ROWS_MAX} more hosts omitted in setup render]`);
      if (!found.length && currentSmallOk) log(`${mark(true)} configured small model reachable (${boundSetupEcho(cfg?.small_model, "small model")})`);
      if (!ok) log(`${mark(false)} no small model reachable — run ra setup`);
    }
    const result = setupResult({ ok, small: cfg?.small_model, big: cfg?.model, found, reason: ok ? undefined : "no small model reachable" });
    // No reachable provider is a provider failure (exit 4), not runtime.
    return { result, code: ok ? EXIT.OK : EXIT.PROVIDER };
  }

  if (flags.json) {
    // Headless JSON mode: localhost-only scan, no prompts, LAN only with --lan.
    const { found } = await scanLocalTargets(env, deps.scanFn);
    let all = found;
    let reason: string | undefined;
    if (flags.lan && !flags.noLan) {
      const lan = await scanLanTargets(deriveSubnet(), undefined, deps.scanFn);
      all = [...found, ...lan.found];
      reason = lan.skippedReason;
    }
    if (all.length === 0) {
      const result = setupResult({ ok: false, found: all, reason: reason ?? "no local server found — run interactive `ra setup` to configure cloud/manual" });
      log(JSON.stringify(result, null, 2));
      return { result, code: EXIT.PROVIDER };
    }
    const pick = pickDefaults(all, {
      small_model: flags.rescan ? undefined : cfg?.small_model,
      model: flags.rescan ? undefined : cfg?.model,
      currentSmallOk: flags.rescan ? false : currentSmallOk,
      currentBigOk: flags.rescan ? false : currentBigOk,
    });
    const { configPath } = saveSetupChoice({ root, found: all, small: pick.small, big: pick.big });
    const warnings = setupRuntimeFeatureWarnings(pick, env).map((w) => `${w.lane}: ${w.reason}`);
    const result = setupResult({ ok: true, configPath, small: pick.small, big: pick.big, found: all, warnings });
    log(JSON.stringify(result, null, 2));
    return { result, code: 0 };
  }

  // Interactive text flow (no TTY wizard — that lives in the TUI overlay).
  log(`${BRAND.proseName} setup — looking for model servers…`);
  const t0 = now();
  const { targets, found } = await scanLocalTargets(env, deps.scanFn);
  for (const t of targets.slice(0, SETUP_RENDER_ROWS_MAX)) {
    const hit = found.find((f) => f.host === t.host && f.port === t.port);
    log(hit
      ? `${mark(true)} ${boundSetupEcho(t.host, "host")}:${setupNum(t.port)}  ${boundSetupEcho(hit.name, "name")}  ${Array.isArray(hit.models) ? hit.models.length : 0} models  ${setupNum(hit.ms)}ms`
      : `${mark(false)} ${boundSetupEcho(t.host, "host")}:${setupNum(t.port)}  ${boundSetupEcho(t.label, "label")} — not running`);
  }
  if (targets.length > SETUP_RENDER_ROWS_MAX) log(`… [+${targets.length - SETUP_RENDER_ROWS_MAX} more targets omitted in setup render]`);
  let all = found;
  if (!flags.noLan) {
    const subnet = deriveSubnet();
    if (subnet) {
      log(`${ascii ? "*" : "◉"} Scanning ${boundSetupEcho(subnet, "subnet")} … (esc-safe; ~10s budget)`);
      const lan = await scanLanTargets(subnet, (line) => log(`  ${boundSetupEcho(line, "scan progress", SETUP_RENDER_PROSE_MAX_CHARS)}`), deps.scanFn);
      all = [...found, ...lan.found];
      if (lan.skippedReason) log(`  ${boundSetupEcho(lan.skippedReason, "skipped reason", SETUP_RENDER_PROSE_MAX_CHARS)}`);
    } else {
      log(`No local network interface found — LAN scan skipped.`);
    }
  }
  log(setupSummary(all, {}));
  if (all.length === 0) {
    log(`${mark(false)} No local server found — run interactive \`ra setup\` in a terminal for the cloud / manual URL path.`);
    const result = setupResult({ ok: false, found: [], reason: "no local server found" });
    return { result, code: EXIT.PROVIDER };
  }
  const pick = pickDefaults(all, {
    small_model: flags.rescan ? undefined : cfg?.small_model,
    model: flags.rescan ? undefined : cfg?.model,
    currentSmallOk: flags.rescan ? false : currentSmallOk,
    currentBigOk: flags.rescan ? false : currentBigOk,
  });
  const saved = saveSetupChoice({ root, found: all, small: pick.small, big: pick.big });
  log(`${mark(true)} saved → ${boundSetupEcho(saved.configPath, "config path", SETUP_RENDER_PROSE_MAX_CHARS)}  (${(now() - t0) / 1000 < 1 ? "<1" : ((now() - t0) / 1000).toFixed(1)}s)`);
  log(setupSummary(all, { small: pick.small, big: pick.big }));
  const warnings = setupRuntimeFeatureWarnings(pick, env).map((w) => `${w.lane}: ${w.reason}`);
  for (const warning of warnings) log(`${mark(false)} warning: ${boundSetupEcho(warning, "warning", SETUP_RENDER_PROSE_MAX_CHARS)}`);
  const result = setupResult({ ok: true, configPath: saved.configPath, small: pick.small, big: pick.big, found: all, warnings });
  return { result, code: 0 };
}

/** Base URL for a `provider/model` lane: configured provider baseURL, else the
 *  standard localhost / cloud endpoints. Used to ping existing lanes. */
export function providerUrlForLane(env: Record<string, string | undefined>, lane: string): string {
  const [provider] = lane.split("/");
  const known: Record<string, string> = {
    "ollama-lan": env.OLLAMA_LAN_URL ?? "http://localhost:11434",
    "ollama": env.OLLAMA_LOCAL_URL ?? "http://localhost:11434",
    "lmstudio": env.LM_STUDIO_URL ?? "http://localhost:1234",
    "llamacpp": env.LLAMACPP_URL ?? "http://localhost:8080",
    "ollama-cloud": env.OLLAMA_BASE_URL ?? "https://ollama.com",
  };
  return known[provider] ?? "http://localhost:11434";
}

export type { SetupFound };
