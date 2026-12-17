// src/config.ts — load ra.json with anubis.json fallback + profile merge

import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import type { RouterConfig } from "./router.ts";
import type { ContextPolicyConfig } from "./context-limits.ts";
import { BRAND } from "../../ra/src/brand.ts";

export const RA_HOME = process.env.RA_HOME ?? process.env.ANUBIS_HOME ?? process.cwd();
export const RA_GLOBAL = join(homedir(), ".ra");

export interface RaConfig extends RouterConfig {
  profile?: string;
  profiles?: Record<string, Partial<RaConfig> & { tier_models?: Record<string, string> }>;
  small_model?: string;
  provider?: Record<string, unknown>;
  plugin?: string[];
  moa?: { roles: string[]; parallel: boolean; concurrency?: number; layers?: number; models?: string[]; budget_usd?: number };
  /** Named mixture-of-agents presets (`/team <name>`, `ra moa --team <name>`). */
  teams?: Record<string, {
    description?: string;
    /** Layer-1 proposer fan-out models; defaults to small+BIG lanes. */
    models?: string[];
    /** Layer-1 proposer agent role per fan-out (default: general). */
    role?: string;
    /** Layer-2 critic roles that see every layer-1 output. */
    critics?: string[];
    /** Layer count: 1 = proposals only, 2 = proposals + critics (default). */
    layers?: number;
    budget_usd?: number;
  }>;
  /** Hybrid routing between local and cloud lanes (ra.76): local-first default. */
  routing?: { mode?: "local-first" | "quality-first" | "balanced" | "economy"; escalate_threshold?: number };
  /** Provider Mosaic (ra.77): benchmark-driven capability routing across every configured provider. */
  capability_router?: {
    enabled?: boolean;
    /** Score bonus for local models — the "local assistant, cloud specialist" dial (default 2). */
    local_bonus?: number;
    /** Failover chain length after the primary (default 3). */
    max_candidates?: number;
    /** Routing-pool allowlist. Missing or ["*"] → every configured model (full auto); explicit ids/prefixes constrain. Lanes are always in. */
    models?: string[];
  };
  /** Session cost ceiling in USD; on breach RA downshifts cloud work to the local lane. */
  budget?: { session_usd?: number };
  /**
   * Harness iteration loop (P5.2): `gate_tolerance` is the pass@1 drop
   * (0..1) `ra harness gate` allows before failing. Default 0 — any
   * drop refuses. The CLI --tolerance flag overrides this.
   */
  harness?: { gate_tolerance?: number };
  /**
   * Feverdream lane windows (P5.1-prep): per-lane usage caps the
   * usage-aware router paces by. Caps of 0 = uncapped. Defaults are
   * provisional until gateway rate-limit headers confirm them
   * (docs/PROVIDERS.md); `confirmed: true` marks operator-vouched caps.
   */
  lanes?: Partial<Record<"leverage" | "volume" | "local", {
    window_ms?: number;
    token_cap?: number;
    request_cap?: number;
    degrade_at?: number;
    queue_reset_threshold_ms?: number;
    confirmed?: boolean;
  }>>;
  agent_limits?: { max_calls?: number; max_agents?: number; max_depth?: number; timeout_ms?: number };
  sandbox?: { mode?: "workspace-write" | "read-only" | "off"; network?: "deny" | "allow"; allow_unsandboxed?: boolean };
  pipeline?: { stages: string[] };
  permission?: {
    tool?: Record<string, "allow" | "ask" | "deny">;
    skill?: Record<string, "allow" | "ask" | "deny">;
    /** P8 W1-B1: default permission mode (ask prompts interactively; auto approves; read-only denies writes; plan gates on a plan). */
    mode?: "ask" | "auto" | "read-only" | "plan";
    /** P8 W1-B1: persisted "always" bash prefix rules (e.g. "git status"). */
    bashPrefixes?: string[];
  };
  /** P8 W1-B3: pre-apply edit review — "review" shows each edit as a diff for accept/reject; "auto" applies immediately. */
  edit_review?: "review" | "auto";
  /** P8 W1-B5: user reasoning-effort override (low/standard/high); standard = profile+role default. */
  effort?: "low" | "standard" | "high";
  /** P8 W1-m3: diff rendering style in review/TUI. */
  diff_style?: "stacked" | "side-by-side";
  /** P8 W1-m4: TUI statusline template ({cwd} {branch} {model} {effort} {cost} {mode}). */
  statusline?: string;
  /** P8 W1-M6: workspace trust — when true, project hooks/MCP load only for trusted workspaces. */
  trust?: { require?: boolean };
  mcp?: Record<string, { command: string; args?: string[]; env?: Record<string, string> } | { url: string; headers?: Record<string, string> }>;
  /** Air-gapped mode: 100% local operation, no cloud providers, no external fetches. */
  airgap?: boolean;
  /**
   * Explicit model fallback chains, tried in order when the primary model
   * fails on a provider error. Candidates must be the same host kind as the
   * primary (a cloud model never silently falls back to a local model).
   * Auth failures and user cancellations never trigger a fallback.
   */
  fallbacks?: { default?: string[]; models?: Record<string, string[]> };
  /** UI theme/palette name (maps to a ColorPalette in ui.ts). */
  theme?: string;
  /** Keybind overrides: maps key combo (e.g. "ctrl+p") to a command or action. */
  keybinds?: Record<string, string>;
  /**
   * Adaptive context policy (ra.78): RA assumes local models are
   * context-starved — shorter runs, checkpoint handoffs, auto-resume.
   */
  context?: ContextPolicyConfig;
  /**
   * Lifecycle hooks (P4.8): deterministic gates around agent actions.
   * Raw here; validated by ra/src/hooks/config.ts (named errors, exit 3)
   * at `ra config validate` / `ra hooks validate` / runtime build.
   */
  hooks?: unknown;
  /**
   * Adaptive hybrid intelligence (P7): mode, tier slots (scarab/anubis/
   * horus/thoth/ra), routing, cloud authorization, budgets, memory and
   * verification seams. Raw here; resolved + validated by
   * ra/src/intelligence-config.ts (named errors, exit 3) at
   * `ra config validate` and runtime install. No secret fields by
   * design — tiers reference models, models reference provider blocks
   * with {env:VAR} credentials.
   */
  intelligence?: unknown;
}

export function ensureRaDirs(): void {
  // Degrade by name (W2): a read-only HOME must not crash-loop every
  // command at startup — warn once per dir and let write paths fail
  // by name when they actually need the directory.
  for (const d of [RA_GLOBAL, join(RA_GLOBAL, "sessions"), join(RA_GLOBAL, "benchmarks")]) {
    if (existsSync(d)) continue;
    try {
      mkdirSync(d, { recursive: true });
    } catch (e) {
      console.warn(`RA: cannot create ${d} (${e instanceof Error ? e.message : String(e)}) — continuing; commands needing it will fail by name. Fix: make ${RA_GLOBAL} writable.`);
    }
  }
}

/**
 * Config-class failure (P4.5 exit-code contract: exit 3). The message
 * always names the file, the key when one is at fault, and the expected
 * shape — a config error the user cannot act on is a bug.
 */
export class ConfigError extends Error {
  readonly code = "RA_CONFIG_ERROR";
  readonly exitCode = 3;
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface ConfigCandidate {
  path: string;
  /** Why this path is considered, in search order. */
  kind: "env RA_CONFIG" | "ra.json" | "anubis.json (legacy)";
  exists: boolean;
  /** True for the file loadRaConfig would read. */
  selected: boolean;
}

/**
 * The config search order, shared by loadRaConfig and `ra config path`
 * so the inspector can never drift from the loader: $RA_CONFIG wins,
 * then <root>/ra.json, then the legacy <root>/anubis.json (only when
 * ra.json is absent and RA_CONFIG is unset).
 */
export function configCandidates(
  root = RA_HOME,
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): ConfigCandidate[] {
  const raPath = join(root, "ra.json");
  const legacyPath = join(root, "anubis.json");
  if (env.RA_CONFIG) {
    return [{ path: env.RA_CONFIG, kind: "env RA_CONFIG", exists: existsSync(env.RA_CONFIG), selected: true }];
  }
  const raExists = existsSync(raPath);
  return [
    { path: raPath, kind: "ra.json", exists: raExists, selected: raExists },
    { path: legacyPath, kind: "anubis.json (legacy)", exists: existsSync(legacyPath), selected: !raExists },
  ];
}

/** The file loadRaConfig reads for this root/env (may not exist). */
export function resolveConfigPath(
  root = RA_HOME,
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): string {
  return configCandidates(root, env).find((c) => c.selected)!.path;
}

export function loadRaConfig(root = RA_HOME): RaConfig {
  const path = resolveConfigPath(root);
  if (!existsSync(path)) {
    const searched = configCandidates(root).map((c) => c.path).join(", ");
    throw new ConfigError(
      `${BRAND.proseName} configuration not found: ${path} (searched: ${searched}; expected a JSON object — run \`ra setup\` or create ra.json; inspect with \`ra config path\`)`,
    );
  }
  let rawText: string;
  try {
    rawText = readFileSync(path, "utf-8");
  } catch (e) {
    throw new ConfigError(
      `${BRAND.proseName} configuration unreadable: ${path}: ${e instanceof Error ? e.message : String(e)} (fix: check the file exists and is readable; inspect with \`ra config path\`)`,
    );
  }
  let parsed: unknown;
  try {
    // Tolerate a UTF-8 BOM (Windows editors write one; JSON.parse
    // rejects it) — a BOM'd config is valid intent, not corruption.
    parsed = JSON.parse(rawText.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new ConfigError(
      `${BRAND.proseName} configuration invalid: ${path}: ${e instanceof Error ? e.message : String(e)} (expected valid JSON; run \`ra config validate\` for named errors)`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(
      `${BRAND.proseName} configuration invalid: ${path}: top-level value must be a JSON object (expected { "model": "...", "small_model": "...", ... })`,
    );
  }
  const cfg = parsed as RaConfig;

  if (cfg.profile && cfg.profiles?.[cfg.profile]) {
    const p = cfg.profiles[cfg.profile];
    if (p.agent) cfg.agent = { ...cfg.agent, ...p.agent };
    if (p.tier_models) (cfg as RaConfig & { tier_models?: Record<string, string> }).tier_models = p.tier_models;
  }
  return applyEnvOverrides(cfg);
}

/**
 * Save ra.json atomically (tmp + rename), resolving the destination exactly
 * like loadRaConfig. Throws — and writes nothing — if any provider options
 * carry a non-`{env:VAR}`-template apiKey: plaintext keys never hit disk here.
 */
export function saveRaConfig(cfg: RaConfig, root = RA_HOME): string {
  const raPath = process.env.RA_CONFIG ?? join(root, "ra.json");
  const legacyPath = join(root, "anubis.json");
  // Same rule as loadRaConfig, but a fresh machine (neither file exists)
  // starts on the modern ra.json path — legacy only when it is the real file.
  const path = (process.env.RA_CONFIG || existsSync(raPath) || !existsSync(legacyPath)) ? raPath : legacyPath;

  const providers = cfg.provider as Record<string, { options?: { apiKey?: string } }> | undefined;
  for (const [name, def] of Object.entries(providers ?? {})) {
    const key = def?.options?.apiKey;
    if (key && !/^\{env:[A-Z0-9_]+\}$/.test(key)) {
      throw new ConfigError(`refusing to save: provider "${name}" has a plaintext apiKey — use a {env:VAR} template`);
    }
  }

  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf-8");
  renameSync(tmp, path);
  return path;
}

/**
 * One path-segment slug for a project cwd — safe on every OS. Windows paths
 * carry a drive colon (`C:\…`) that is illegal inside a nested path segment;
 * separators and Windows-reserved characters become `_`, everything else
 * (including unicode project names) is kept.
 */
export function slugifyCwd(cwd: string): string {
  return cwd.replace(/[\\/]/g, "_").replace(/[:?*"<>|]/g, "_").replace(/^_+|_+$/g, "") || "default";
}

export function sessionPath(projectCwd: string): string {
  const slug = slugifyCwd(projectCwd);
  return join(RA_GLOBAL, "sessions", `${slug}.json`);
}

/** Optional per-project overrides from cwd/.ra/project.json (written by `ra init`) */
export function loadProjectOverride(cwd: string): Partial<RaConfig> | null {
  const path = join(cwd, ".ra", "project.json");
  if (!existsSync(path)) return null;
  try {
    const j = JSON.parse(readFileSync(path, "utf-8")) as {
      small?: string;
      big?: string;
      name?: string;
    };
    const out: Partial<RaConfig> = {};
    if (j.big) out.model = j.big;
    if (j.small) out.small_model = j.small;
    return out;
  } catch {
    return null;
  }
}

export function applyProjectOverride(cfg: RaConfig, cwd: string): RaConfig {
  const o = loadProjectOverride(cwd);
  if (!o) return cfg;
  // P8 W1-M6 workspace trust: an untrusted project's hooks/mcp/plugin
  // keys never merge (they would execute/connect on load). Trust is
  // recorded by `ra trust` in ~/.ra/trust.json; RA_TRUST_WORKSPACE=1
  // is the explicit CI opt-in; RA_HOME itself is always trusted.
  const raw = o as unknown as Record<string, unknown>;
  const executable = ["hooks", "mcp", "plugin"].filter((k) => k in raw);
  if (executable.length && !isTrustedWorkspace(cwd)) {
    const gated = { ...raw };
    for (const k of executable) delete gated[k];
    console.warn(`${BRAND.proseName} trust: workspace ${cwd} is not trusted — project ${executable.join("/")} config ignored. Next: review the project config, then run \`ra trust\` in it to enable.`);
    return { ...cfg, ...(gated as Partial<RaConfig>) };
  }
  return { ...cfg, ...o };
}

/** Workspace-trust check (P8 W1-M6); mirrors ra/src/trust.ts. */
export function isTrustedWorkspace(cwd: string, env: Record<string, string | undefined> = process.env): boolean {
  if (env.RA_TRUST_WORKSPACE === "1") return true;
  const norm = cwd.replace(/\/+$/, "");
  if (norm === RA_HOME.replace(/\/+$/, "")) return true;
  try {
    const parsed = JSON.parse(readFileSync(join(RA_GLOBAL, "trust.json"), "utf-8")) as { trusted?: unknown };
    const list = Array.isArray(parsed.trusted) ? parsed.trusted : [];
    return list.some((t) => typeof t === "string" && t.replace(/\/+$/, "") === norm);
  } catch {
    return false;
  }
}

/**
 * Env-var overrides for model config. Precedence (highest first):
 *   RA_MODEL / ANUBIS_MODEL        → cfg.model (BIG)
 *   RA_SMALL_MODEL / ANUBIS_SMALL_MODEL → cfg.small_model (small)
 * `RA_*` wins over `ANUBIS_*` when both are set.
 */
export function applyEnvOverrides(
  cfg: RaConfig,
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): RaConfig {
  const big = env.RA_MODEL ?? env.ANUBIS_MODEL;
  const small = env.RA_SMALL_MODEL ?? env.ANUBIS_SMALL_MODEL;
  const fbBig = (env.RA_FALLBACK ?? env.ANUBIS_FALLBACK)?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  const fbSmall = (env.RA_SMALL_FALLBACK ?? env.ANUBIS_SMALL_FALLBACK)?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  if (!big && !small && fbBig.length === 0 && fbSmall.length === 0) return cfg;
  const out: RaConfig = { ...cfg };
  if (big) out.model = big;
  if (small) out.small_model = small;
  if (fbBig.length > 0 || fbSmall.length > 0) {
    const models = { ...out.fallbacks?.models };
    if (big && fbBig.length > 0) models[big] = fbBig;
    if (small && fbSmall.length > 0) models[small] = fbSmall;
    out.fallbacks = { ...out.fallbacks, models };
  }
  out.agent = Object.fromEntries(Object.entries(cfg.agent ?? {}).map(([role, agent]) => {
    const model = role === "ptah" || role === "general" ? big : small;
    return [role, model ? { ...agent, model } : agent];
  }));
  const tiers = (cfg as RaConfig & { tier_models?: Record<string, string> }).tier_models;
  if (tiers) (out as RaConfig & { tier_models?: Record<string, string> }).tier_models = {
    ...tiers,
    ...(big ? { code: big, heavy: big } : {}),
    ...(small ? { meta: small, light: small } : {}),
  };
  return out;
}
