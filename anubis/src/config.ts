// src/config.ts — load ra.json with anubis.json fallback + profile merge

import { existsSync, mkdirSync, statSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import type { RouterConfig } from "./router.ts";
import type { ContextPolicyConfig } from "./context-limits.ts";
import { BRAND } from "../../ra/src/brand.ts";
import { readJsonFileBounded, readTextFileBounded } from "../../ra/src/server/bounded-json.ts";

/** W1-m residual (2026-12-20): config files were read whole unbounded
 * on every startup (huge file OOM, fifo block). Stat-first caps,
 * PROVISIONAL; oversize/non-file refused or fail-closed by surface,
 * never parsed truncated. */
export const CONFIG_FILE_MAX_BYTES = 16 * 10216 * 1024;
export const PROJECT_OVERRIDE_MAX_BYTES = 1024 * 1024;
export const TRUST_FILE_MAX_BYTES = 1024 * 1024;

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
  /**
   * P10.5 slice 3 display opt-ins (hieroglyphs/god-names, startup
   * splash). Plain/no-splash is the default; explicit env
   * (RA_EGYPTIAN/RA_SPLASH) wins over these, RA_NO_SPLASH force-off
   * wins over everything. Strict booleans only — anything else is
   * ignored (fail plain). See loadUiOptIns + ui.ts gates.
   */
  ui?: { egyptian?: boolean; splash?: boolean };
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
  kind:
    | "env RA_CONFIG"
    | "ra.json"
    | "anubis.json (legacy)"
    | "home ~/.ra/ra.json"
    | "home ~/.ra/anubis.json (legacy)"
    | "xdg ra/ra.json"
    | "cwd ra.json"
    | "cwd anubis.json (legacy)";
  /** Which discovery tier produced this candidate. */
  source: "env" | "root" | "home" | "xdg" | "cwd";
  exists: boolean;
  /** True for the file loadRaConfig would read (or setup would write). */
  selected: boolean;
}

export interface ConfigDiscoveryOptions {
  /** Working directory for the cwd tier (default process.cwd()). */
  cwd?: string;
  /** Home directory for the ~/.ra tier (default os.homedir()). */
  home?: string;
  env?: Record<string, string | undefined>;
}

/**
 * The config search order, shared by loadRaConfig and `ra config path`
 * so the inspector can never drift from the loader (P12.5 slice 22):
 * $RA_CONFIG wins outright; then the install root (<root>/ra.json,
 * legacy <root>/anubis.json — unchanged precedence for source/repo
 * installs); then the user's home config (~/.ra/ra.json, legacy
 * ~/.ra/anubis.json); then $XDG_CONFIG_HOME/ra/ra.json when set; then
 * the working directory (cwd/ra.json, legacy cwd/anubis.json).
 *
 * The home/xdg/cwd tiers exist for the compiled single binary
 * (`bun build --compile`): its import.meta-relative root points inside
 * the embedded filesystem, so root config legitimately does not exist
 * there — before this, an installed binary found NO config except via
 * $RA_CONFIG, ignoring ~/.ra and cwd entirely. Duplicate paths (cwd ==
 * root, root == ~/.ra, …) collapse to their first tier. When nothing
 * exists, `selected` marks where `ra setup` would write: <root>/ra.json
 * when the root directory is real, else ~/.ra/ra.json.
 */
export function configCandidates(
  root = RA_HOME,
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
  opts: ConfigDiscoveryOptions = {},
): ConfigCandidate[] {
  if (env.RA_CONFIG) {
    return [{ path: env.RA_CONFIG, kind: "env RA_CONFIG", source: "env", exists: existsSync(env.RA_CONFIG), selected: true }];
  }
  const cwd = opts.cwd ?? process.cwd();
  const home = opts.home ?? homedir();
  const tiers: Array<{ path: string; kind: ConfigCandidate["kind"]; source: ConfigCandidate["source"] }> = [
    { path: join(root, "ra.json"), kind: "ra.json", source: "root" },
    { path: join(root, "anubis.json"), kind: "anubis.json (legacy)", source: "root" },
    { path: join(home, ".ra", "ra.json"), kind: "home ~/.ra/ra.json", source: "home" },
    { path: join(home, ".ra", "anubis.json"), kind: "home ~/.ra/anubis.json (legacy)", source: "home" },
  ];
  if (env.XDG_CONFIG_HOME) {
    tiers.push({ path: join(env.XDG_CONFIG_HOME, "ra", "ra.json"), kind: "xdg ra/ra.json", source: "xdg" });
  }
  tiers.push(
    { path: join(cwd, "ra.json"), kind: "cwd ra.json", source: "cwd" },
    { path: join(cwd, "anubis.json"), kind: "cwd anubis.json (legacy)", source: "cwd" },
  );
  const seen = new Set<string>();
  const candidates: ConfigCandidate[] = [];
  for (const t of tiers) {
    if (seen.has(t.path)) continue;
    seen.add(t.path);
    candidates.push({ ...t, exists: existsSync(t.path), selected: false });
  }
  const found = candidates.find((c) => c.exists);
  if (found) {
    found.selected = true;
  } else {
    // Nothing to read: select the write target so errors and
    // `ra config path` name the file `ra setup` would create.
    const writeTarget = existsSync(root)
      ? candidates.find((c) => c.source === "root" && c.kind === "ra.json")!
      : candidates.find((c) => c.source === "home" && c.kind === "home ~/.ra/ra.json")!;
    writeTarget.selected = true;
  }
  return candidates;
}

/** The file loadRaConfig reads for this root/env (may not exist). */
export function resolveConfigPath(
  root = RA_HOME,
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
  opts: ConfigDiscoveryOptions = {},
): string {
  return configCandidates(root, env, opts).find((c) => c.selected)!.path;
}

/** P10.5 slice 3: config-file display opt-ins (`ui.egyptian`/`ui.splash`). */
export interface UiOptInConfig {
  egyptian?: boolean;
  splash?: boolean;
}

/**
 * Pure extraction of ui opt-ins from parsed config data. Strict
 * booleans only — hostile/wrong-typed values are dropped, never
 * coerced, so a bad config fails plain instead of enabling styling.
 */
export function uiOptInsFromConfigData(data: unknown): UiOptInConfig {
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const ui = (data as Record<string, unknown>).ui;
  if (!ui || typeof ui !== "object" || Array.isArray(ui)) return {};
  const rec = ui as Record<string, unknown>;
  const out: UiOptInConfig = {};
  if (typeof rec.egyptian === "boolean") out.egyptian = rec.egyptian;
  if (typeof rec.splash === "boolean") out.splash = rec.splash;
  return out;
}

let uiOptInCache: { path: string; mtimeMs: number; size: number; value: UiOptInConfig } | null = null;

/**
 * Read ui opt-ins from the config file discovery selects, for the
 * ui.ts display gates. NEVER throws: missing/corrupt/oversized
 * config = plain defaults (a display gate must not crash a surface
 * or enable styling on bad input). Cwd-tier config is
 * project-supplied (a cloned repo can ship ra.json), so its opt-ins
 * are ignored — same trust law as executable keys; env/root/home/xdg
 * tiers are the user's own. Cached by path+mtime+size so gate calls
 * on render paths stay cheap and edits are picked up without restart.
 */
export function loadUiOptIns(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
  opts: ConfigDiscoveryOptions & { root?: string } = {},
): UiOptInConfig {
  try {
    const selected = configCandidates(opts.root ?? RA_HOME, env, opts).find((c) => c.selected)!;
    if (!selected.exists || selected.source === "cwd") return {};
    const st = statSync(selected.path);
    if (!st.isFile() || st.size > 1_000_000) return {};
    if (uiOptInCache && uiOptInCache.path === selected.path
      && uiOptInCache.mtimeMs === st.mtimeMs && uiOptInCache.size === st.size) {
      return uiOptInCache.value;
    }
    const bounded = readJsonFileBounded(selected.path, 1_000_000);
    if (!bounded.ok) return {};
    const value = uiOptInsFromConfigData(bounded.value);
    uiOptInCache = { path: selected.path, mtimeMs: st.mtimeMs, size: st.size, value };
    return value;
  } catch {
    return {};
  }
}

export function loadRaConfig(root = RA_HOME, opts: ConfigDiscoveryOptions = {}): RaConfig {
  const env = opts.env ?? (process.env as Record<string, string | undefined>);
  const candidates = configCandidates(root, env, opts);
  const selected = candidates.find((c) => c.selected)!;
  const path = selected.path;
  if (!selected.exists) {
    const searched = candidates.map((c) => c.path).join(", ");
    throw new ConfigError(
      `${BRAND.proseName} configuration not found: ${path} (searched: ${searched}; expected a JSON object — run \`ra setup\` or create ra.json; inspect with \`ra config path\`)`,
    );
  }
  const bounded = readTextFileBounded(path, CONFIG_FILE_MAX_BYTES);
  if (!bounded.ok) {
    throw new ConfigError(
      bounded.reason === "too_large"
        ? `${BRAND.proseName} configuration too large: ${path} is ${bounded.size} bytes (cap ${CONFIG_FILE_MAX_BYTES}) — refusing to load it truncated (fix: shrink the config; inspect with \`ra config path\`)`
        : `${BRAND.proseName} configuration unreadable: ${path}: ${bounded.reason} (fix: check the file exists and is a readable regular file; inspect with \`ra config path\`)`,
    );
  }
  const rawText = bounded.text;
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
  let cfg = parsed as RaConfig;

  // A cwd-discovered config is project-supplied (a cloned repo can ship
  // ra.json): its executable keys (hooks/mcp/plugin) load only for a
  // trusted workspace, same law as .ra/project.json overrides. Root,
  // home, xdg and $RA_CONFIG files are the user's own — untouched.
  if (selected.source === "cwd") {
    const cwd = opts.cwd ?? process.cwd();
    const executable = ["hooks", "mcp", "plugin"].filter((k) => k in (cfg as Record<string, unknown>));
    if (executable.length && !isTrustedWorkspace(cwd, env, opts.home)) {
      const gated = { ...(cfg as Record<string, unknown>) };
      for (const k of executable) delete gated[k];
      console.warn(`${BRAND.proseName} trust: workspace ${cwd} is not trusted — cwd config ${executable.join("/")} ignored. Next: review ${path}, then run \`ra trust\` in it to enable.`);
      cfg = gated as RaConfig;
    }
  }

  if (cfg.profile && cfg.profiles?.[cfg.profile]) {
    const p = cfg.profiles[cfg.profile];
    if (p.agent) cfg.agent = { ...cfg.agent, ...p.agent };
    if (p.tier_models) (cfg as RaConfig & { tier_models?: Record<string, string> }).tier_models = p.tier_models;
  }
  return applyEnvOverrides(cfg, env);
}

/**
 * Save ra.json atomically (tmp + rename), resolving the destination exactly
 * like loadRaConfig. Throws — and writes nothing — if any provider options
 * carry a non-`{env:VAR}`-template apiKey: plaintext keys never hit disk here.
 */
export function saveRaConfig(cfg: RaConfig, root = RA_HOME, opts: ConfigDiscoveryOptions = {}): string {
  const env = opts.env ?? (process.env as Record<string, string | undefined>);
  const candidates = configCandidates(root, env, opts);
  const selected = candidates.find((c) => c.selected)!;
  // Write back to the file discovery selected when it is the user's own
  // (env/root/home/xdg). A cwd-only config is project-supplied: setup
  // never silently edits it — it writes the user tier instead
  // (<root>/ra.json for a real install root, else ~/.ra/ra.json, which
  // is the compiled-binary case). Fresh installs start on modern
  // ra.json; a legacy anubis.json is written only when it is the
  // selected existing file.
  const path = selected.exists && selected.source !== "cwd"
    ? selected.path
    : existsSync(root)
      ? join(root, "ra.json")
      : join(opts.home ?? homedir(), ".ra", "ra.json");

  const providers = cfg.provider as Record<string, { options?: { apiKey?: string } }> | undefined;
  for (const [name, def] of Object.entries(providers ?? {})) {
    const key = def?.options?.apiKey;
    if (key && !/^\{env:[A-Z0-9_]+\}$/.test(key)) {
      throw new ConfigError(`refusing to save: provider "${name}" has a plaintext apiKey — use a {env:VAR} template`);
    }
  }

  try {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf-8");
    renameSync(tmp, path);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    throw new ConfigError(
      `${BRAND.proseName} configuration unwritable: ${path}: ${e instanceof Error ? e.message : String(e)} (fix: make ${dirname(path)} writable, or point RA_CONFIG at a writable file)`,
    );
  }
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
  const bounded = readJsonFileBounded(path, PROJECT_OVERRIDE_MAX_BYTES);
  if (!bounded.ok) return null; // missing/corrupt/oversize/non-file: no override, as before
  try {
    const j = bounded.value as {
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
  // Silent-substitution audit (2026-12-21 meta-watch): a project
  // override that changes the model/small_model is named, never
  // silent — a cloned repo can ship .ra/project.json. Same values
  // (ra init round-trip) stay quiet.
  for (const k of ["model", "small_model"] as const) {
    if (o[k] && o[k] !== cfg[k]) {
      console.warn(`${BRAND.proseName} project override: ${k} ${cfg[k] ?? "(unset)"} → ${o[k]} (from ${join(cwd, ".ra", "project.json")}). Next: review that file, or set RA_MODEL/RA_SMALL_MODEL to override it.`);
    }
  }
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

/* W1-m entry bounds (PROVISIONAL, 2026-12-24): this mirror read
 * env/cwd before its fail-closed try, so junk cwd (null/number),
 * null env, and a hostile env getter raw-threw out of the security
 * gate; ""/"///" cwd matched an empty-string store entry (fail
 * OPEN); a 100k-char cwd matched a huge entry and a 5,001st entry
 * was honoured, diverging from ra/src/trust.ts caps; junk home
 * silently fell back to the real ~/.ra store. Helpers duplicated
 * from trust.ts (it imports RA_HOME/RA_GLOBAL from here, so the
 * reverse import would cycle). Reads fail CLOSED: junk cwd/env/
 * home/store = untrusted. Caps mirror trust.ts: paths 4,096,
 * entries 1,024. Normal inputs unchanged. */
export const TRUST_MIRROR_ENTRIES_MAX = 1_024;
const TRUST_MIRROR_PATH_MAX_CHARS = 4_096;

const normTrustMirror = (v: string): string => v.replace(/\/+$/, "");

/** A usable workspace/home/store-entry path, or null. */
function trustMirrorPathArg(v: unknown): string | null {
  if (typeof v !== "string" || v.length === 0 || v.length > TRUST_MIRROR_PATH_MAX_CHARS || v.includes("\0")) return null;
  return normTrustMirror(v).length === 0 ? null : v;
}

/** Workspace-trust check (P8 W1-M6); mirrors ra/src/trust.ts. */
export function isTrustedWorkspace(cwd: string, env: Record<string, string | undefined> = process.env, home?: string): boolean {
  // Read the CI opt-in exactly once; junk/hostile env = no opt-in.
  let optIn: unknown;
  try {
    optIn = env && typeof env === "object" ? env.RA_TRUST_WORKSPACE : undefined;
  } catch {
    optIn = undefined;
  }
  if (optIn === "1") return true;
  if (trustMirrorPathArg(cwd) === null) return false; // junk cwd: fail closed
  const norm = normTrustMirror(cwd);
  if (norm === normTrustMirror(RA_HOME)) return true;
  // An explicitly passed junk home fails closed; only an omitted
  // home means the real ~/.ra store.
  if (home !== undefined && trustMirrorPathArg(home) === null) return false;
  try {
    const trustPath = home !== undefined ? join(home, ".ra", "trust.json") : join(RA_GLOBAL, "trust.json");
    const bounded = readJsonFileBounded(trustPath, TRUST_FILE_MAX_BYTES);
    if (!bounded.ok) return false; // oversize/non-file/corrupt: fail closed, never trusted
    const parsed = bounded.value;
    // Corrupt shape (null/array/number/string JSON): untrusted, never a crash.
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const trusted = (parsed as { trusted?: unknown }).trusted;
    if (!Array.isArray(trusted)) return false;
    return trusted
      .filter((t): t is string => trustMirrorPathArg(t) !== null)
      .slice(0, TRUST_MIRROR_ENTRIES_MAX)
      .some((t) => normTrustMirror(t) === norm);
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
