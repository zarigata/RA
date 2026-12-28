// `ra config` inspect commands (P4.5 config UX): show the resolved
// config with per-key provenance, list the search order, and validate
// with named errors (file + key + expected shape). Secrets are masked
// by key-name pattern — literal values never print; {env:VAR}
// templates print as-is because they are references, not secrets.

import { existsSync } from "node:fs";
import { readJsonFileBounded } from "./server/bounded-json.ts";

/** W1-m residual (2026-12-20), PROVISIONAL: inspect/edit config
 * reads. Oversize/non-file named as too-large/unreadable (never
 * "invalid JSON"), edit refuses untouched. */
export const CONFIG_CLI_FILE_MAX_BYTES = 16 * 10216 * 1024;
export const CONFIG_CLI_PROJECT_MAX_BYTES = 1024 * 1024;
import { join } from "node:path";
import { writeJsonAtomic } from "../../anubis/src/cost.ts";
import {
  configCandidates,
  loadRaConfig,
  ConfigError,
  type ConfigCandidate,
  type RaConfig,
} from "../../anubis/src/config.ts";
import { contextPolicy } from "../../anubis/src/context-limits.ts";
import { EXIT } from "./exit-codes.ts";
import { BRAND } from "./brand.ts";
import { validateHooksConfig } from "./hooks/config.ts";
import { validateIntelligenceBlock } from "./intelligence-config.ts";
import { HARNESS_PROFILES } from "./harness/matrix.ts";
import { effortRankOf, isEffortCeiling } from "./harness/wiring.ts";

/**
 * Per-run --config KEY=VALUE overrides (P8 W1-M6): dotted keys set
 * into a deep copy of the resolved config; values coerce
 * true/false/numbers/JSON, else stay strings. Secret-pattern keys
 * are refused (credentials belong in {env:VAR} templates).
 */
export function applyConfigOverrides(config: RaConfig, overrides: Record<string, string>): RaConfig {
  const out = JSON.parse(JSON.stringify(config)) as Record<string, unknown>;
  for (const [key, raw] of Object.entries(overrides)) {
    if (/(api[_-]?key|token|secret|password|credential)/i.test(key)) {
      throw new ConfigError(`${BRAND.proseName} config override refused: '${cfgId(key, "key")}' looks like a secret — use an {env:VAR} template in ra.json instead of --config.`);
    }
    const parts = key.split(".").filter(Boolean);
    if (!parts.length) throw new ConfigError(`${BRAND.proseName} config override refused: empty key (expected KEY=VALUE with a dotted key, e.g. effort=high).`);
    let value: unknown = raw;
    if (raw === "true") value = true;
    else if (raw === "false") value = false;
    else if (/^-?\d+(\.\d+)?$/.test(raw)) value = Number(raw);
    else if (/^[[{]/.test(raw)) {
      try { value = JSON.parse(raw); } catch { throw new ConfigError(`${BRAND.proseName} config override '${cfgId(key, "key")}': value looks like JSON but does not parse (fix: pass valid JSON or a plain string).`); }
    }
    let node = out;
    for (const part of parts.slice(0, -1)) {
      if (typeof node[part] !== "object" || node[part] === null || Array.isArray(node[part])) node[part] = {};
      node = node[part] as Record<string, unknown>;
    }
    node[parts[parts.length - 1]!] = value;
  }
  return out as RaConfig;
}

/** Parse repeated --config KEY=VALUE flag values into a record. */
export function parseConfigOverrides(values: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of values) {
    const eq = v.indexOf("=");
    if (eq <= 0) throw new ConfigError(`${BRAND.proseName} --config needs KEY=VALUE (got '${cfgId(v, "override")}'; fix: --config effort=high).`);
    out[v.slice(0, eq)] = v.slice(eq + 1);
  }
  return out;
}

export interface ConfigIssue {
  file: string;
  key: string;
  expected: string;
  message: string;
  severity: "error" | "warning";
}

export interface ConfigInspection {
  searched: ConfigCandidate[];
  /** Project override file (cwd/.ra/project.json), when present. */
  projectOverride: { path: string; exists: boolean };
  configPath: string | null;
  /** Parsed file content before merges (null when missing/invalid). */
  raw: Record<string, unknown> | null;
  /** Fully resolved config (profile + project + env + flag merges). */
  resolved: Record<string, unknown> | null;
  /** Dotted key → provenance: default | file:<path> | profile:<name> | project:<path> | env:<VAR> | flag:<--flag>. */
  sources: Record<string, string>;
  issues: ConfigIssue[];
}

const SECRET_KEY = /(api[-_]?key|token|secret|password|passwd|credential|authorization|auth)/i;
const ENV_TEMPLATE = /^\{env:[A-Z0-9_]+\}$/;

/** Mask literal secret values by key name; {env:VAR} templates stay visible. */
export function maskSecrets(value: unknown, key = ""): unknown {
  if (typeof value === "string") {
    if (SECRET_KEY.test(key) && !ENV_TEMPLATE.test(value)) return "***";
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => maskSecrets(v, key));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, maskSecrets(v, k)]),
    );
  }
  return value;
}

/** Flatten nested objects to dotted keys (arrays stay whole). */
export function flattenKeys(value: Record<string, unknown>, prefix = ""): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  for (const [k, v] of Object.entries(value)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) out.push(...flattenKeys(v as Record<string, unknown>, key));
    else out.push([key, v]);
  }
  return out;
}

const KNOWN_KEYS = new Set([
  "$schema", "model", "small_model", "agent", "profile", "profiles", "tier_models",
  "provider", "plugin", "moa", "teams", "routing", "capability_router", "budget",
  "agent_limits", "sandbox", "pipeline", "permission", "mcp", "airgap", "fallbacks",
  "theme", "keybinds", "context", "legion", "hooks", "intelligence", "plugin_runtime", "ui",
]);

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

/**
 * Schema validation for a parsed ra.json. Errors name file + key +
 * expected shape; unknown top-level keys are warnings (forward-compat:
 * a newer RA may know keys this build does not).
 */
export function validateConfigData(data: unknown, file: string): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const err = (key: string, expected: string, got: unknown) =>
    issues.push({ file, key, expected, severity: "error", message: `${key}: expected ${expected}, got ${typeName(got)}${typeof got === "string" ? ` ("${got.slice(0, 40)}")` : ""}` });
  const warn = (key: string, message: string) =>
    issues.push({ file, key, expected: "a known ra.json key", severity: "warning", message });

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    issues.push({ file, key: "(root)", expected: "a JSON object", severity: "error", message: `(root): expected a JSON object, got ${typeName(data)}` });
    return issues;
  }
  const cfg = data as Record<string, unknown>;

  for (const key of Object.keys(cfg)) {
    if (!KNOWN_KEYS.has(key)) warn(key, `${key}: unknown top-level key (ignored by this build; check for a typo)`);
  }

  const str = (key: string) => { if (cfg[key] !== undefined && typeof cfg[key] !== "string") err(key, "a string", cfg[key]); };
  const num = (key: string, min?: number) => {
    const v = cfg[key];
    if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || (min !== undefined && v < min))) err(key, `a number${min !== undefined ? ` >= ${min}` : ""}`, v);
  };
  const obj = (key: string) => { if (cfg[key] !== undefined && (typeof cfg[key] !== "object" || cfg[key] === null || Array.isArray(cfg[key]))) err(key, "an object", cfg[key]); };
  const strArr = (key: string, v: unknown) => {
    if (v !== undefined && (!Array.isArray(v) || v.some((x) => typeof x !== "string"))) err(key, "an array of strings", v);
  };

  str("model"); str("small_model"); str("profile"); str("theme"); str("$schema");
  if (cfg.airgap !== undefined && typeof cfg.airgap !== "boolean") err("airgap", "a boolean", cfg.airgap);
  // P10.5 slice 3: ui display opt-ins — strict booleans, named errors.
  if (cfg.ui !== undefined) {
    const ui = cfg.ui as Record<string, unknown> | null;
    if (!ui || typeof ui !== "object" || Array.isArray(ui)) err("ui", "an object { egyptian?, splash? }", cfg.ui);
    else {
      if (ui.egyptian !== undefined && typeof ui.egyptian !== "boolean") err("ui.egyptian", "a boolean", ui.egyptian);
      if (ui.splash !== undefined && typeof ui.splash !== "boolean") err("ui.splash", "a boolean", ui.splash);
    }
  }
  obj("agent"); obj("profiles"); obj("provider"); obj("moa"); obj("teams"); obj("routing");
  obj("capability_router"); obj("budget"); obj("agent_limits"); obj("sandbox"); obj("pipeline");
  obj("permission"); obj("mcp"); obj("fallbacks"); obj("keybinds"); obj("context"); obj("tier_models"); obj("legion");
  strArr("plugin", cfg.plugin);
  if (cfg.plugin_runtime !== undefined) {
    const pr = cfg.plugin_runtime as Record<string, unknown> | null;
    if (!pr || typeof pr !== "object" || Array.isArray(pr)) err("plugin_runtime", "an object { hooks?, install_allow? }", cfg.plugin_runtime);
    else {
      if (pr.hooks !== undefined && typeof pr.hooks !== "string") err("plugin_runtime.hooks", 'a string ("on" | "shadow" | "opt-in")', pr.hooks);
      strArr("plugin_runtime.install_allow", pr.install_allow);
    }
  }

  // agent.<role>.model / temperature
  if (cfg.agent && typeof cfg.agent === "object") {
    for (const [role, a] of Object.entries(cfg.agent as Record<string, unknown>)) {
      if (!a || typeof a !== "object" || Array.isArray(a)) { err(`agent.${role}`, "an object { model?, temperature? }", a); continue; }
      const rec = a as Record<string, unknown>;
      if (rec.model !== undefined && typeof rec.model !== "string") err(`agent.${role}.model`, "a string", rec.model);
      if (rec.temperature !== undefined && (typeof rec.temperature !== "number" || rec.temperature < 0 || rec.temperature > 2)) {
        err(`agent.${role}.temperature`, "a number between 0 and 2", rec.temperature);
      }
    }
  }

  // provider.<name>.options.apiKey must be an {env:VAR} template
  if (cfg.provider && typeof cfg.provider === "object") {
    for (const [name, def] of Object.entries(cfg.provider as Record<string, unknown>)) {
      if (!def || typeof def !== "object" || Array.isArray(def)) { err(`provider.${name}`, "an object { options?: { baseURL?, apiKey? } }", def); continue; }
      const opts = (def as Record<string, unknown>).options as Record<string, unknown> | undefined;
      if (opts !== undefined && (typeof opts !== "object" || opts === null || Array.isArray(opts))) { err(`provider.${name}.options`, "an object", opts); continue; }
      if (opts?.apiKey !== undefined && (typeof opts.apiKey !== "string" || !ENV_TEMPLATE.test(opts.apiKey))) {
        err(`provider.${name}.options.apiKey`, "an {env:VAR} template (plaintext keys are refused)", "***");
      }
      if (opts?.baseURL !== undefined && typeof opts.baseURL !== "string") err(`provider.${name}.options.baseURL`, "a string URL", opts.baseURL);
    }
  }

  const moa = cfg.moa as Record<string, unknown> | undefined;
  if (moa) {
    strArr("moa.roles", moa.roles); strArr("moa.models", moa.models);
    if (moa.layers !== undefined && (!Number.isInteger(moa.layers) || (moa.layers as number) < 1)) err("moa.layers", "a positive integer", moa.layers);
    if (moa.budget_usd !== undefined && (typeof moa.budget_usd !== "number" || moa.budget_usd < 0)) err("moa.budget_usd", "a number >= 0", moa.budget_usd);
    if (moa.concurrency !== undefined && (!Number.isInteger(moa.concurrency) || (moa.concurrency as number) < 1)) err("moa.concurrency", "a positive integer", moa.concurrency);
  }

  const budget = cfg.budget as Record<string, unknown> | undefined;
  if (budget?.session_usd !== undefined && (typeof budget.session_usd !== "number" || budget.session_usd < 0)) err("budget.session_usd", "a number >= 0", budget.session_usd);

  const limits = cfg.agent_limits as Record<string, unknown> | undefined;
  if (limits) for (const k of ["max_calls", "max_agents", "max_depth", "timeout_ms"]) {
    if (limits[k] !== undefined && (typeof limits[k] !== "number" || (limits[k] as number) <= 0)) err(`agent_limits.${k}`, "a positive number", limits[k]);
  }

  const sandbox = cfg.sandbox as Record<string, unknown> | undefined;
  if (sandbox?.mode !== undefined && !["workspace-write", "read-only", "off"].includes(String(sandbox.mode))) err("sandbox.mode", '"workspace-write" | "read-only" | "off"', sandbox.mode);
  if (sandbox?.network !== undefined && !["deny", "allow"].includes(String(sandbox.network))) err("sandbox.network", '"deny" | "allow"', sandbox.network);
  if (sandbox?.allow_credential_paths !== undefined) {
    const v = sandbox.allow_credential_paths;
    if (!Array.isArray(v) || v.some(e => typeof e !== "string" || !(e.startsWith("/") || e === "~" || e.startsWith("~/")))) {
      err("sandbox.allow_credential_paths", 'array of absolute or ~/ credential-store paths (named opt-in per path)', v);
    }
  }

  const routing = cfg.routing as Record<string, unknown> | undefined;
  if (routing?.mode !== undefined && !["local-first", "quality-first", "balanced", "economy"].includes(String(routing.mode))) {
    err("routing.mode", '"local-first" | "quality-first" | "balanced" | "economy"', routing.mode);
  }

  const cap = cfg.capability_router as Record<string, unknown> | undefined;
  if (cap) {
    if (cap.local_bonus !== undefined && typeof cap.local_bonus !== "number") err("capability_router.local_bonus", "a number", cap.local_bonus);
    if (cap.max_candidates !== undefined && (!Number.isInteger(cap.max_candidates) || (cap.max_candidates as number) < 1)) err("capability_router.max_candidates", "a positive integer", cap.max_candidates);
    strArr("capability_router.models", cap.models);
  }

  const perm = cfg.permission as Record<string, unknown> | undefined;
  if (perm) for (const scope of ["tool", "skill"]) {
    const rules = perm[scope] as Record<string, unknown> | undefined;
    if (rules && typeof rules === "object") {
      for (const [name, v] of Object.entries(rules)) {
        if (!["allow", "ask", "deny"].includes(String(v))) err(`permission.${scope}.${name}`, '"allow" | "ask" | "deny"', v);
      }
    }
  }

  const ctx = cfg.context as Record<string, unknown> | undefined;
  if (ctx) {
    for (const k of ["low_watermark", "critical_watermark"]) {
      if (ctx[k] !== undefined && (typeof ctx[k] !== "number" || (ctx[k] as number) <= 0 || (ctx[k] as number) > 1)) err(`context.${k}`, "a fraction between 0 and 1", ctx[k]);
    }
    if (typeof ctx.low_watermark === "number" && typeof ctx.critical_watermark === "number" && ctx.low_watermark >= ctx.critical_watermark) {
      err("context.low_watermark", "a fraction below context.critical_watermark", ctx.low_watermark);
    }
    for (const k of ["resume_limit", "min_context_tokens"]) {
      if (ctx[k] !== undefined && (typeof ctx[k] !== "number" || (ctx[k] as number) <= 0)) err(`context.${k}`, "a positive number", ctx[k]);
    }
  }

  const fb = cfg.fallbacks as Record<string, unknown> | undefined;
  if (fb) {
    strArr("fallbacks.default", fb.default);
    if (fb.models && typeof fb.models === "object") {
      for (const [m, chain] of Object.entries(fb.models as Record<string, unknown>)) strArr(`fallbacks.models.${m}`, chain);
    }
  }

  if (cfg.mcp && typeof cfg.mcp === "object") {
    for (const [name, def] of Object.entries(cfg.mcp as Record<string, unknown>)) {
      const rec = def as Record<string, unknown> | null;
      if (!rec || typeof rec !== "object" || (typeof rec.command !== "string" && typeof rec.url !== "string")) {
        err(`mcp.${name}`, "an object with a string `command` or `url`", def);
      }
    }
  }

  if (cfg.profile !== undefined && cfg.profiles && typeof cfg.profiles === "object") {
    if (!(String(cfg.profile) in (cfg.profiles as Record<string, unknown>))) {
      err("profile", `a key of profiles (${Object.keys(cfg.profiles as object).join(", ") || "none defined"})`, cfg.profile);
    }
  }

  // intelligence (P7): delegated to the intelligence validator so
  // `ra config validate` and the runtime resolver can never disagree.
  if (cfg.intelligence !== undefined) {
    for (const message of validateIntelligenceBlock(cfg.intelligence)) {
      const key = message.split(":")[0] ?? "intelligence";
      issues.push({ file, key, expected: "a valid intelligence block (docs/ADAPTIVE_HYBRID.md)", severity: "error", message });
    }
    // P6.4 org effort-lock: name every profile whose own reasoning
    // level the ceiling will clamp, so the lock's blast radius is
    // visible at validate time, not discovered mid-run.
    const intel = cfg.intelligence as Record<string, unknown>;
    const ceiling = intel.effort_ceiling ?? intel.effortCeiling;
    if (isEffortCeiling(ceiling)) {
      const exceeding = HARNESS_PROFILES.filter((p) => effortRankOf(p.reasoning) > effortRankOf(ceiling)).map((p) => p.id);
      if (exceeding.length) {
        issues.push({
          file,
          key: "intelligence.effort_ceiling",
          expected: "profiles at or under the ceiling run unclamped",
          severity: "warning",
          message: `intelligence.effort_ceiling=${ceiling}: ${exceeding.length} harness profile(s) exceed it and will clamp (named in run records): ${exceeding.join(", ")}`,
        });
      }
    }
  }

  // hooks (P4.8): delegated to the hooks validator so `ra config
  // validate`, `ra hooks validate`, and the runtime can never disagree.
  if (cfg.hooks !== undefined) {
    const { errors } = validateHooksConfig(cfg.hooks);
    for (const message of errors) {
      const key = message.split(":")[0] ?? "hooks";
      issues.push({ file, key, expected: "a valid hook definition (docs/HOOKS.md)", severity: "error", message });
    }
  }

  void num;
  return issues;
}

/** Defaults RA supplies when a key is absent (source: default). */
function configDefaults(): Record<string, unknown> {
  const ctx = contextPolicy({});
  return {
    "routing.mode": "local-first",
    "capability_router.local_bonus": 2,
    "capability_router.max_candidates": 3,
    "context.adaptive": ctx.adaptive,
    "context.low_watermark": ctx.lowWatermark,
    "context.critical_watermark": ctx.criticalWatermark,
    "context.resume_limit": ctx.resumeLimit,
    "context.min_context_tokens": ctx.minContextTokens,
  };
}

export interface InspectOptions {
  root: string;
  cwd: string;
  /** Home dir for the ~/.ra discovery tier (default os.homedir()). */
  home?: string;
  env?: Record<string, string | undefined>;
  flagModel?: string;
  flagSmallModel?: string;
}

/**
 * Resolve the effective config exactly like the runtime does
 * (loadRaConfig + project override), tracking where each key came
 * from. Never throws on a missing/invalid file — that becomes issues.
 */
export function inspectConfig(opts: InspectOptions): ConfigInspection {
  const env = opts.env ?? (process.env as Record<string, string | undefined>);
  const searched = configCandidates(opts.root, env, { cwd: opts.cwd, home: opts.home });
  const selected = searched.find((c) => c.selected)!;
  const projectPath = join(opts.cwd, ".ra", "project.json");
  const projectOverride = { path: projectPath, exists: existsSync(projectPath) };
  const issues: ConfigIssue[] = [];
  const sources: Record<string, string> = {};

  let raw: Record<string, unknown> | null = null;
  if (!selected.exists) {
    issues.push({
      file: selected.path, key: "(file)", expected: "an existing JSON config file", severity: "error",
      message: `config file not found (searched: ${searched.map((c) => c.path).join(", ")}); run \`ra setup\` or create ra.json`,
    });
  } else {
    const bounded = readJsonFileBounded(selected.path, CONFIG_CLI_FILE_MAX_BYTES);
    if (!bounded.ok && bounded.reason !== "invalid") {
      issues.push({
        file: selected.path, key: "(file)", expected: `a readable JSON config file under ${CONFIG_CLI_FILE_MAX_BYTES} bytes`, severity: "error",
        message: bounded.reason === "too_large" ? `config file too large: ${bounded.size} bytes (cap ${CONFIG_CLI_FILE_MAX_BYTES}) — refusing to inspect it truncated` : `config file unreadable: ${bounded.reason}`,
      });
    } else try {
      if (!bounded.ok) throw new Error("invalid JSON");
      const parsed = bounded.value as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        issues.push({ file: selected.path, key: "(root)", expected: "a JSON object", severity: "error", message: `(root): expected a JSON object, got ${typeName(parsed)}` });
      } else {
        raw = parsed as Record<string, unknown>;
        issues.push(...validateConfigData(raw, selected.path));
      }
    } catch (e) {
      issues.push({
        file: selected.path, key: "(file)", expected: "valid JSON", severity: "error",
        message: `invalid JSON: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  let resolved: Record<string, unknown> | null = null;
  if (raw) {
    for (const [k] of flattenKeys(raw)) sources[k] = `file:${selected.path}`;
    // Runtime resolution (profile merge + env overrides) via the loader.
    try {
      const loaded = loadRaConfig(opts.root, { cwd: opts.cwd, home: opts.home, env }) as unknown as Record<string, unknown>;
      resolved = { ...loaded };
      const profileName = typeof raw.profile === "string" ? raw.profile : undefined;
      if (profileName && raw.profiles && typeof raw.profiles === "object") {
        const prof = (raw.profiles as Record<string, unknown>)[profileName] as Record<string, unknown> | undefined;
        if (prof?.agent && typeof prof.agent === "object") {
          for (const [k] of flattenKeys(prof.agent as Record<string, unknown>, "agent")) sources[k] = `profile:${profileName}`;
        }
        if (prof?.tier_models) sources["tier_models"] = `profile:${profileName}`;
      }
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      resolved = { ...raw };
    }
    // Project override (cwd/.ra/project.json): model/small_model only.
    if (projectOverride.exists) {
      const boundedProject = readJsonFileBounded(projectPath, CONFIG_CLI_PROJECT_MAX_BYTES);
      if (!boundedProject.ok) {
        issues.push({ file: projectPath, key: "(file)", expected: "valid JSON", severity: "error", message: boundedProject.reason === "too_large" ? `project override too large: ${boundedProject.size} bytes (cap ${CONFIG_CLI_PROJECT_MAX_BYTES}) — ignored whole` : `invalid JSON: ${boundedProject.reason}` });
      } else {
        const j = boundedProject.value as Record<string, unknown>;
        if (typeof j.big === "string") { resolved.model = j.big; sources["model"] = `project:${projectPath}`; }
        if (typeof j.small === "string") { resolved.small_model = j.small; sources["small_model"] = `project:${projectPath}`; }
      }
    }
    // Env overrides (loadRaConfig already applied them; name the vars).
    const bigVar = env.RA_MODEL !== undefined ? "RA_MODEL" : env.ANUBIS_MODEL !== undefined ? "ANUBIS_MODEL" : undefined;
    const smallVar = env.RA_SMALL_MODEL !== undefined ? "RA_SMALL_MODEL" : env.ANUBIS_SMALL_MODEL !== undefined ? "ANUBIS_SMALL_MODEL" : undefined;
    if (bigVar) sources["model"] = `env:${bigVar}`;
    if (smallVar) sources["small_model"] = `env:${smallVar}`;
    if (env.RA_FALLBACK !== undefined || env.ANUBIS_FALLBACK !== undefined) sources["fallbacks"] = `env:${env.RA_FALLBACK !== undefined ? "RA_FALLBACK" : "ANUBIS_FALLBACK"}`;
    if (env.RA_SMALL_FALLBACK !== undefined || env.ANUBIS_SMALL_FALLBACK !== undefined) sources["fallbacks"] = `env:${env.RA_SMALL_FALLBACK !== undefined ? "RA_SMALL_FALLBACK" : "ANUBIS_SMALL_FALLBACK"}`;
    // Flag preview overrides (ra config show --model/--small-model).
    if (opts.flagModel) { resolved.model = opts.flagModel; sources["model"] = "flag:--model"; }
    if (opts.flagSmallModel) { resolved.small_model = opts.flagSmallModel; sources["small_model"] = "flag:--small-model"; }
    // Defaults for absent keys.
    for (const [k, v] of Object.entries(configDefaults())) {
      if (!(k in sources)) {
        const [head, ...rest] = k.split(".");
        const headVal = resolved[head!] as Record<string, unknown> | undefined;
        const present = rest.length === 0 ? resolved[head!] !== undefined : headVal?.[rest.join(".")] !== undefined;
        if (!present) {
          sources[k] = "default";
          if (rest.length === 0) resolved[head!] = v;
          else {
            if (!headVal || typeof headVal !== "object") resolved[head!] = {};
            (resolved[head!] as Record<string, unknown>)[rest.join(".")] = v;
          }
        }
      }
    }
  }

  return { searched, projectOverride, configPath: selected.exists ? selected.path : null, raw, resolved, sources, issues };
}


/** W1-m render bounds (PROVISIONAL, 2026-12-22): config-show/path/
 *  validate echoed paths/issues/keys/values/sources whole, so a
 *  hostile config rendered 405M chars. Identifier 512 / prose 2,048
 *  / rows 1,000 / list 100 mirror prior render slices; truncation/
 *  omission named, normal output byte-identical, already-marked
 *  text un-re-truncated, masked secrets stay masked. */
export const CONFIG_RENDER_ID_MAX_CHARS = 512;
export const CONFIG_RENDER_PROSE_MAX_CHARS = 2_048;
export const CONFIG_RENDER_MAX_ROWS = 1_000;
export const CONFIG_RENDER_MAX_LIST = 100;
const CONFIG_TRUNC_RE = /… \[[^\]]*truncated[^\]]*\]$/;
function boundConfigText(text: unknown, cap: number, what: string): string {
  const s = typeof text === "string" ? text : String(text ?? "");
  if (s.length <= cap) return s;
  if (s.length <= cap + 160 && CONFIG_TRUNC_RE.test(s)) return s;
  return `${s.slice(0, cap)}… [${what} truncated in render: ${s.length} chars exceeds the ${cap}-char cap]`;
}
function boundConfigValue(v: unknown): string {
  let s: string;
  try { s = formatValue(v); } catch { s = "(unrenderable value)"; }
  return boundConfigText(s ?? "", CONFIG_RENDER_PROSE_MAX_CHARS, "value");
}
/* W1-m residual (2026-12-22): config result-text (runConfigCommand
 * argv echoes, edit key/value/file/warnings, edit/override errors)
 * echoed whole; formatConfigShow/Path/Validate above already
 * bounded. Same caps, data/--json untouched. */
const cfgId = (v: unknown, what: string) => boundConfigText(v, CONFIG_RENDER_ID_MAX_CHARS, what);
const cfgProse = (v: unknown, what: string) => boundConfigText(v, CONFIG_RENDER_PROSE_MAX_CHARS, what);
function boundConfigWarnings(warnings: ConfigIssue[]): string {
  const shown = warnings.slice(0, 100).map((w) => cfgProse(w?.message, "warning"));
  if (warnings.length > 100) shown.push(`… ${warnings.length - 100} more warning(s) omitted in config render (100-row cap)`);
  return shown.join("; ");
}

/** Iterative flattenKeys twin for render: same DFS order, depth-capped
 *  so hostile nesting cannot stack-overflow the show surface. */
function flattenForRender(value: Record<string, unknown>): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = [];
  const stack: Array<{ obj: Record<string, unknown>; prefix: string; depth: number; keys: string[]; i: number }> =
    [{ obj: value, prefix: "", depth: 0, keys: Object.keys(value), i: 0 }];
  while (stack.length && out.length <= CONFIG_RENDER_MAX_ROWS) {
    const top = stack[stack.length - 1]!;
    if (top.i >= top.keys.length) { stack.pop(); continue; }
    const k = top.keys[top.i++]!;
    const key = top.prefix ? `${top.prefix}.${k}` : k;
    const v = top.obj[k];
    if (v && typeof v === "object" && !Array.isArray(v) && top.depth < 32) {
      const child = v as Record<string, unknown>;
      if (!Object.keys(child).length) continue; // flattenKeys parity: empty objects yield no row
      stack.push({ obj: child, prefix: key, depth: top.depth + 1, keys: Object.keys(child), i: 0 }); continue;
    }
    out.push([key, v]);
  }
  return out;
}

function formatValue(v: unknown): string {
  if (typeof v === "string") return v;
  try { return JSON.stringify(v) ?? String(v); } catch { return "(unrenderable value)"; }
}

export function formatConfigShow(insp: ConfigInspection): string {
  const searched = Array.isArray(insp?.searched) ? insp.searched : [];
  const issues = Array.isArray(insp?.issues) ? insp.issues : [];
  const lines: string[] = [];
  lines.push(`${BRAND.proseName} config — ${insp?.configPath == null ? "(no config file found)" : boundConfigText(insp.configPath, CONFIG_RENDER_PROSE_MAX_CHARS, "config path")}`);
  lines.push(`searched: ${searched.slice(0, CONFIG_RENDER_MAX_LIST).map((c) => `${boundConfigText(c?.path, CONFIG_RENDER_PROSE_MAX_CHARS, "path")}${c?.selected ? " [selected]" : ""}${c?.exists ? "" : " (missing)"}`).join(" · ")}${searched.length > CONFIG_RENDER_MAX_LIST ? ` · … ${searched.length - CONFIG_RENDER_MAX_LIST} more searched path(s) omitted in render (${CONFIG_RENDER_MAX_LIST}-item cap)` : ""}`);
  if (insp?.projectOverride?.exists) lines.push(`project override: ${boundConfigText(insp.projectOverride.path, CONFIG_RENDER_PROSE_MAX_CHARS, "project override path")}`);
  const errors = issues.filter((i) => i?.severity === "error");
  const warnings = issues.filter((i) => i?.severity === "warning");
  if (errors.length) {
    lines.push("", "Errors:");
    for (const i of errors.slice(0, CONFIG_RENDER_MAX_ROWS)) lines.push(`  ${boundConfigText(i.file, CONFIG_RENDER_PROSE_MAX_CHARS, "file")} ${boundConfigText(i.message, CONFIG_RENDER_PROSE_MAX_CHARS, "message")} (expected: ${boundConfigText(i.expected, CONFIG_RENDER_ID_MAX_CHARS, "expected")})`);
    if (errors.length > CONFIG_RENDER_MAX_ROWS) lines.push(`  … ${errors.length - CONFIG_RENDER_MAX_ROWS} more error(s) omitted in render (${CONFIG_RENDER_MAX_ROWS}-row cap)`);
  }
  if (warnings.length) {
    lines.push("", "Warnings:");
    for (const i of warnings.slice(0, CONFIG_RENDER_MAX_ROWS)) lines.push(`  ${boundConfigText(i.file, CONFIG_RENDER_PROSE_MAX_CHARS, "file")} ${boundConfigText(i.message, CONFIG_RENDER_PROSE_MAX_CHARS, "message")}`);
    if (warnings.length > CONFIG_RENDER_MAX_ROWS) lines.push(`  … ${warnings.length - CONFIG_RENDER_MAX_ROWS} more warning(s) omitted in render (${CONFIG_RENDER_MAX_ROWS}-row cap)`);
  }
  if (insp?.resolved) {
    lines.push("", "Resolved config (secrets masked; source per key):");
    let masked: Record<string, unknown>;
    try { masked = maskSecrets(insp.resolved) as Record<string, unknown>; }
    catch { lines.push("  (resolved config unrenderable: masking failed on hostile nesting; values withheld)"); return lines.join("\n"); }
    const flat = flattenForRender(masked && typeof masked === "object" ? masked : {});
    for (const [k, v] of flat.slice(0, CONFIG_RENDER_MAX_ROWS)) {
      lines.push(`  ${boundConfigText(k, CONFIG_RENDER_ID_MAX_CHARS, "key")} = ${boundConfigValue(v)}  [${boundConfigText(insp.sources?.[k] ?? insp.sources?.[k.split(".")[0]!] ?? "file", CONFIG_RENDER_ID_MAX_CHARS, "source")}]`);
    }
    if (flat.length > CONFIG_RENDER_MAX_ROWS) lines.push(`  … more resolved key(s) omitted in render (${CONFIG_RENDER_MAX_ROWS}-row cap)`);
  }
  return lines.join("\n");
}

export function formatConfigPath(insp: ConfigInspection): string {
  const lines = [`${BRAND.proseName} config search order:`];
  const searched = Array.isArray(insp?.searched) ? insp.searched : [];
  searched.slice(0, CONFIG_RENDER_MAX_ROWS).forEach((c, i) => {
    lines.push(`  ${i + 1}. ${boundConfigText(c?.path, CONFIG_RENDER_PROSE_MAX_CHARS, "path")} (${boundConfigText(c?.kind, CONFIG_RENDER_ID_MAX_CHARS, "kind")})${c?.exists ? "" : " — missing"}${c?.selected ? " ← selected" : ""}`);
  });
  if (searched.length > CONFIG_RENDER_MAX_ROWS) lines.push(`  … ${searched.length - CONFIG_RENDER_MAX_ROWS} more searched path(s) omitted in render (${CONFIG_RENDER_MAX_ROWS}-row cap)`);
  lines.push(`  project override: ${boundConfigText(insp?.projectOverride?.path, CONFIG_RENDER_PROSE_MAX_CHARS, "project override path")}${insp?.projectOverride?.exists ? " (present; model/small_model only)" : " (absent)"}`);
  lines.push("  env overrides: RA_MODEL/ANUBIS_MODEL → model · RA_SMALL_MODEL/ANUBIS_SMALL_MODEL → small_model · RA_FALLBACK/RA_SMALL_FALLBACK → fallbacks");
  return lines.join("\n");
}

export function formatConfigValidate(insp: ConfigInspection): string {
  const issues = Array.isArray(insp?.issues) ? insp.issues : [];
  const errors = issues.filter((i) => i?.severity === "error");
  const warnings = issues.filter((i) => i?.severity === "warning");
  if (!errors.length && !warnings.length) return `ra config validate: ${boundConfigText(insp?.configPath, CONFIG_RENDER_PROSE_MAX_CHARS, "config path")} valid (no errors, no warnings)`;
  const lines: string[] = [];
  for (const i of errors.slice(0, CONFIG_RENDER_MAX_ROWS)) lines.push(`error: ${boundConfigText(i.file, CONFIG_RENDER_PROSE_MAX_CHARS, "file")} ${boundConfigText(i.message, CONFIG_RENDER_PROSE_MAX_CHARS, "message")} (expected: ${boundConfigText(i.expected, CONFIG_RENDER_ID_MAX_CHARS, "expected")})`);
  if (errors.length > CONFIG_RENDER_MAX_ROWS) lines.push(`… ${errors.length - CONFIG_RENDER_MAX_ROWS} more error(s) omitted in render (${CONFIG_RENDER_MAX_ROWS}-row cap)`);
  for (const i of warnings.slice(0, CONFIG_RENDER_MAX_ROWS)) lines.push(`warning: ${boundConfigText(i.file, CONFIG_RENDER_PROSE_MAX_CHARS, "file")} ${boundConfigText(i.message, CONFIG_RENDER_PROSE_MAX_CHARS, "message")}`);
  if (warnings.length > CONFIG_RENDER_MAX_ROWS) lines.push(`… ${warnings.length - CONFIG_RENDER_MAX_ROWS} more warning(s) omitted in render (${CONFIG_RENDER_MAX_ROWS}-row cap)`);
  lines.push(errors.length ? `ra config validate: FAILED (${errors.length} error(s), ${warnings.length} warning(s))` : `ra config validate: valid with ${warnings.length} warning(s)`);
  return lines.join("\n");
}

export interface ConfigEditResult {
  code: number;
  file: string | null;
  key: string;
  /** Masked value written (secrets never echo); undefined on unset/refusal. */
  value?: unknown;
  unset?: boolean;
  warnings: ConfigIssue[];
  error?: string;
}

const KEY_SEGMENT = /^[A-Za-z0-9_-]+$/;

/** Parse a CLI scalar: JSON when it parses to a scalar, else the raw string. */
function parseScalar(raw: string): { ok: true; value: string | number | boolean | null } | { ok: false } {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || ["string", "number", "boolean"].includes(typeof parsed)) {
      return { ok: true, value: parsed as string | number | boolean | null };
    }
    return { ok: false }; // object/array — config edit sets scalars only
  } catch {
    return { ok: true, value: raw };
  }
}

/**
 * `ra config edit <key> <value>` / `--unset` (P5.4): set one scalar key
 * in the resolved config file. The candidate document is schema-validated
 * BEFORE anything is written — a validation error exits 3 with the file
 * byte-identical. Writes are atomic (tmp + rename). Secret-pattern keys
 * refuse literal values: they must use an {env:VAR} template, and the
 * error names that rule. Exit codes: 2 usage (bad key syntax, non-scalar
 * value, unset of an absent key) · 3 config (missing/invalid file,
 * schema refusal, secret refusal).
 */
export function editConfigValue(opts: { root: string; cwd: string; home?: string; key: string; value?: string; unset?: boolean; env?: Record<string, string | undefined> }): ConfigEditResult {
  const env = opts.env ?? (process.env as Record<string, string | undefined>);
  const selected = configCandidates(opts.root, env, { cwd: opts.cwd, home: opts.home }).find((c) => c.selected)!;
  const fail = (code: number, error: string): ConfigEditResult => ({ code, file: selected.exists ? selected.path : null, key: opts.key, warnings: [], error });

  const segments = opts.key.split(".");
  if (!segments.length || segments.some((s) => !KEY_SEGMENT.test(s))) {
    return fail(EXIT.USAGE, `ra config edit: invalid key '${cfgId(opts.key, "key")}' (dotted segments of letters/digits/_/-)`);
  }
  if (!selected.exists) {
    return fail(EXIT.CONFIG, `ra config edit: no config file at ${cfgProse(selected.path, "path")} — run \`ra setup\` or create ra.json first`);
  }
  let raw: Record<string, unknown>;
  const bounded = readJsonFileBounded(selected.path, CONFIG_CLI_FILE_MAX_BYTES);
  if (!bounded.ok) {
    return fail(EXIT.CONFIG, bounded.reason === "too_large"
      ? `ra config edit: ${cfgProse(selected.path, "path")} is too large (${bounded.size} bytes, cap ${CONFIG_CLI_FILE_MAX_BYTES}) — refusing to edit it; left untouched`
      : bounded.reason === "unreadable"
        ? `ra config edit: ${cfgProse(selected.path, "path")} is not a readable regular file — left untouched`
        : `ra config edit: ${cfgProse(selected.path, "path")} is invalid JSON — fix it before editing`);
  }
  if (!bounded.value || typeof bounded.value !== "object" || Array.isArray(bounded.value)) {
    return fail(EXIT.CONFIG, `ra config edit: ${cfgProse(selected.path, "path")} is not a JSON object — fix it before editing`);
  }
  raw = bounded.value as Record<string, unknown>;

  const candidate = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
  let value: string | number | boolean | null | undefined;
  if (opts.unset) {
    let node: Record<string, unknown> = candidate;
    for (const seg of segments.slice(0, -1)) {
      const next = node[seg];
      if (!next || typeof next !== "object" || Array.isArray(next)) return fail(EXIT.USAGE, `ra config edit: key '${cfgId(opts.key, "key")}' is not present in ${cfgProse(selected.path, "path")}`);
      node = next as Record<string, unknown>;
    }
    const last = segments.at(-1)!;
    if (!(last in node)) return fail(EXIT.USAGE, `ra config edit: key '${cfgId(opts.key, "key")}' is not present in ${cfgProse(selected.path, "path")}`);
    delete node[last];
  } else {
    if (opts.value === undefined) return fail(EXIT.USAGE, `ra config edit: missing value. Usage: ra config edit <key> <value> | ra config edit <key> --unset`);
    const parsed = parseScalar(opts.value);
    if (!parsed.ok) return fail(EXIT.USAGE, `ra config edit: value for '${cfgId(opts.key, "key")}' must be a scalar (string/number/boolean/null) — objects and arrays are edited in the file directly`);
    value = parsed.value;
    const last = segments.at(-1)!;
    if (SECRET_KEY.test(last) && !(typeof value === "string" && ENV_TEMPLATE.test(value))) {
      return fail(EXIT.CONFIG, `ra config edit: refusing to write a literal secret to '${cfgId(opts.key, "key")}' — secret keys must use an {env:VAR} template (e.g. {env:MY_API_KEY}); the literal value was not written`);
    }
    let node: Record<string, unknown> = candidate;
    for (const seg of segments.slice(0, -1)) {
      const next = node[seg];
      if (!next || typeof next !== "object" || Array.isArray(next)) node[seg] = {};
      node = node[seg] as Record<string, unknown>;
    }
    node[last] = value;
  }

  const issues = validateConfigData(candidate, selected.path);
  const errors = issues.filter((i) => i.severity === "error");
  if (errors.length) {
    return { code: EXIT.CONFIG, file: selected.path, key: opts.key, warnings: [], error: `ra config edit: ${cfgProse(errors[0]!.message, "message")} (expected: ${cfgId(errors[0]!.expected, "expected")}) — file untouched` };
  }
  writeJsonAtomic(selected.path, candidate);
  return {
    code: EXIT.OK,
    file: selected.path,
    key: opts.key,
    ...(opts.unset ? { unset: true } : { value: maskSecrets(value, segments.at(-1)!) }),
    warnings: issues.filter((i) => i.severity === "warning"),
  };
}

export interface ConfigCommandResult {
  code: number;
  text: string;
  data: unknown;
}

/**
 * Published JSON Schema for ra.json (P8 W1-M6): editors get
 * IntelliSense via "$schema": "./ra.schema.json". Generated from
 * one source so `ra config schema` and docs/ra.schema.json agree
 * (drift-pinned by test).
 */
export function buildConfigSchema(): Record<string, unknown> {
  const permLevel = { type: "string", enum: ["allow", "ask", "deny"] };
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://github.com/zarigata/RA/blob/main/docs/ra.schema.json",
    title: `${BRAND.proseName} configuration (ra.json)`,
    type: "object",
    additionalProperties: true,
    properties: {
      $schema: { type: "string" },
      model: { type: "string", description: "BIG lane model id (provider/model)" },
      small_model: { type: "string", description: "Small/planning lane model id" },
      profile: { type: "string" },
      theme: { type: "string" },
      effort: { type: "string", enum: ["low", "standard", "high"], description: "Reasoning-effort override" },
      edit_review: { type: "string", enum: ["review", "auto"], description: "Pre-apply edit review" },
      diff_style: { type: "string", enum: ["stacked", "side-by-side"] },
      statusline: { type: "string", description: "TUI statusline template ({cwd} {branch} {model} {effort} {cost} {mode})" },
      airgap: { type: "boolean" },
      ui: {
        type: "object",
        description: "Display opt-ins (plain/no-splash default; RA_EGYPTIAN/RA_SPLASH env wins, RA_NO_SPLASH force-off wins over all)",
        properties: {
          egyptian: { type: "boolean" },
          splash: { type: "boolean" },
        },
      },
      keybinds: { type: "object", additionalProperties: { type: "string" } },
      permission: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["ask", "auto", "read-only", "plan"] },
          tool: { type: "object", additionalProperties: permLevel },
          skill: { type: "object", additionalProperties: permLevel },
          bashPrefixes: { type: "array", items: { type: "string" }, description: "Persisted always-allow bash prefixes" },
        },
      },
      sandbox: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["workspace-write", "read-only", "off"] },
          network: { type: "string", enum: ["deny", "allow"] },
          allow_unsandboxed: { type: "boolean" },
          hosts: { type: "array", items: { type: "string" }, description: "Per-host network allowlist" },
          allow_credential_paths: { type: "array", items: { type: "string" }, description: "Named opt-in per credential-store path (absolute or ~/...); credential stores are denied by default" },
        },
      },
      budget: { type: "object", properties: { session_usd: { type: "number", minimum: 0 } } },
      trust: { type: "object", properties: { require: { type: "boolean" } } },
      provider: { type: "object", description: "Provider blocks; apiKey must be an {env:VAR} template" },
      mcp: { type: "object", description: "MCP servers: {command,args} stdio or {url,headers} http" },
      hooks: { description: "Lifecycle hooks (validated by ra hooks validate)" },
      intelligence: { description: "Adaptive hybrid intelligence block (validated by ra config validate; effort_ceiling caps reasoning effort org-wide, clamps named in run records)" },
    },
  };
}

/** `ra config show|path|validate|edit|schema [--json] [--cwd DIR] [--model ID] [--small-model ID]` */
export function runConfigCommand(argv: string[], opts: { root: string; cwd: string }): ConfigCommandResult {
  const asJson = argv.includes("--json");
  // Flag discipline (W2 sweep): unknown flags, missing values and
  // stray positionals are usage errors naming the fix.
  const usage = "ra config show|path|validate|edit <key> <value>|edit <key> --unset [--json] [--cwd DIR] [--model ID] [--small-model ID]";
  const valueFlags = new Set(["--cwd", "--model", "--small-model"]);
  const boolFlags = new Set(["--json", "--unset"]);
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq >= 0 ? a.slice(0, eq) : a;
      if (boolFlags.has(name)) {
        if (eq >= 0) return { code: EXIT.USAGE, text: `ra config: ${name} takes no value. Usage: ${usage}`, data: { ok: false, error: `${name} takes no value` } };
        continue;
      }
      if (valueFlags.has(name)) {
        if (eq >= 0) {
          if (!a.slice(eq + 1)) return { code: EXIT.USAGE, text: `ra config: ${name} needs a value. Usage: ${usage}`, data: { ok: false, error: `${name} needs a value` } };
          continue;
        }
        const v = argv[i + 1];
        if (v === undefined || v.startsWith("--")) return { code: EXIT.USAGE, text: `ra config: ${name} needs a value. Usage: ${usage}`, data: { ok: false, error: `${name} needs a value` } };
        i++;
        continue;
      }
      return { code: EXIT.USAGE, text: `ra config: unknown flag '${cfgId(name, "flag")}'. Usage: ${usage}`, data: { ok: false, error: `unknown flag '${name}'` } };
    }
    positionals.push(a);
  }
  const sub = positionals[0] ?? "show";
  if (sub !== "edit" && positionals.length > 1) {
    return { code: EXIT.USAGE, text: `ra config: unexpected argument '${cfgId(positionals[1], "argument")}'. Usage: ${usage}`, data: { ok: false, error: `unexpected argument '${positionals[1]}'` } };
  }
  if (sub === "edit" && positionals.length > 3) {
    return { code: EXIT.USAGE, text: `ra config edit: unexpected argument '${cfgId(positionals[3], "argument")}'. Usage: ra config edit <key> <value> | ra config edit <key> --unset`, data: { ok: false, error: `unexpected argument '${positionals[3]}'` } };
  }
  if (argv.includes("--unset") && sub !== "edit") {
    return { code: EXIT.USAGE, text: `ra config: --unset applies only to edit. Usage: ${usage}`, data: { ok: false, error: "--unset applies only to edit" } };
  }
  const flag = (name: string) => {
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === name) return argv[i + 1];
      if (argv[i]!.startsWith(name + "=")) return argv[i]!.slice(name.length + 1);
    }
    return undefined;
  };
  const cwd = flag("--cwd") ?? opts.cwd;

  if (sub === "edit") {
    // Positional args after "edit", skipping flags and their values.
    const positional: string[] = [];
    for (let i = argv.indexOf("edit") + 1; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === "--cwd" || a === "--model" || a === "--small-model") { i++; continue; }
      if (a.startsWith("--")) continue;
      positional.push(a);
    }
    const [key, value] = positional;
    if (!key) {
      return { code: EXIT.USAGE, text: "ra config edit: missing key. Usage: ra config edit <key> <value> | ra config edit <key> --unset", data: { ok: false, error: "missing key" } };
    }
    const unset = argv.includes("--unset");
    if (!unset && value === undefined) {
      return { code: EXIT.USAGE, text: "ra config edit: missing value. Usage: ra config edit <key> <value> | ra config edit <key> --unset", data: { ok: false, error: "missing value" } };
    }
    const result = editConfigValue({ root: opts.root, cwd, key, value, unset });
    const data = { ok: result.code === EXIT.OK, file: result.file, key: result.key, ...(result.unset ? { unset: true } : { value: result.value }), warnings: result.warnings, ...(result.error ? { error: result.error } : {}) };
    const text = result.error
      ? cfgProse(result.error, "error")
      : `ra config edit: ${cfgId(result.key, "key")} ${result.unset ? "unset" : `= ${boundConfigValue(result.value)}`} (${cfgProse(result.file, "path")})${result.warnings.length ? `\nwarnings: ${boundConfigWarnings(result.warnings)}` : ""}`;
    return { code: result.code, text, data };
  }
  const insp = inspectConfig({ root: opts.root, cwd, flagModel: flag("--model"), flagSmallModel: flag("--small-model") });
  const errors = insp.issues.filter((i) => i.severity === "error");
  const warnings = insp.issues.filter((i) => i.severity === "warning");

  if (sub === "schema") {
    const schema = buildConfigSchema();
    return { code: EXIT.OK, text: JSON.stringify(schema, null, 2), data: schema };
  }
  if (sub === "path") {
    const data = { searched: insp.searched, projectOverride: insp.projectOverride, configPath: insp.configPath };
    return { code: EXIT.OK, text: formatConfigPath(insp), data };
  }
  if (sub === "validate") {
    const data = { ok: errors.length === 0, configPath: insp.configPath, errors, warnings };
    return { code: errors.length ? EXIT.CONFIG : EXIT.OK, text: formatConfigValidate(insp), data };
  }
  if (sub === "show") {
    const data = {
      configPath: insp.configPath,
      searched: insp.searched,
      projectOverride: insp.projectOverride,
      resolved: insp.resolved ? maskSecrets(insp.resolved) : null,
      sources: insp.sources,
      errors,
      warnings,
    };
    return { code: errors.length ? EXIT.CONFIG : EXIT.OK, text: formatConfigShow(insp), data };
  }
  return {
    code: EXIT.USAGE,
    text: `ra config: unknown subcommand '${cfgId(sub, "subcommand")}'. Usage: ra config show|path|validate|edit [--json] [--cwd DIR]`,
    data: { ok: false, error: `unknown subcommand '${sub}'` },
  };
}
