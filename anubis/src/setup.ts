// src/setup.ts — the setup engine: orchestrate the existing discovery code
// (scanHost / pingUrl / buildLanConfig / context table), no TUI, no process.exit.

import { networkInterfaces } from "node:os";
import { existsSync, appendFileSync, writeFileSync, chmodSync } from "node:fs";
import { readJsonFileBounded } from "../../ra/src/server/bounded-json.ts";
import { join } from "node:path";
import { scanHost, scanSubnetBounded, buildLanConfig, isValidLanHost, LAN_PORTS, type DiscoveredHost } from "./lan.ts";
import { validModelNames } from "./probe-fetch.ts";
import { saveRaConfig, loadRaConfig, type RaConfig } from "./config.ts";
import { tableContext } from "./context-limits.ts";
import { formatContext, usableContext, contextPolicy, type ContextInfo } from "./context-limits.ts";
import { profileNotableRegex, pingUrl } from "./ping.ts";
import { capRenderField, renderArr, renderNum, renderOmitted, renderStr, safeGet, RENDER_ITEMS_MAX } from "./truncate.ts";

export type ScanFn = (host: string, port: number, timeoutMs?: number) => Promise<string[] | null>;

/** One probe target (Phase 0 localhost / configured-URL entries). */
export interface SetupTarget {
  host: string;
  port: number;
  label: string;   // e.g. "Ollama, localhost"
  url?: string;    // source env URL (configured LAN target only)
}

/** A found server = DiscoveredHost + latency (ms measured around scanHost). */
export interface SetupFound extends DiscoveredHost {
  ms: number;
}

/** Best-guess defaults for the two lanes (§5.5). */
export interface SetupPick {
  small?: string;
  big?: string;
}

export interface SetupResult {
  ok: boolean;
  configPath?: string;
  small?: string;
  big?: string;
  found: Array<{ host: string; port: number; provider: string; name: string; models: string[]; ms: number }>;
  skipped?: boolean;
  reason?: string; // why LAN was skipped / why not ok
  warnings?: string[]; // named non-fatal warnings about the pick (absent = none)
}


/** Entry bounds (W1-m setup, 2026-12-24; caps PROVISIONAL): renders
 *  and the config merge read were bounded earlier, but the setup
 *  entries trusted callers — null/hostile env/status/choice threw,
 *  a rejecting scanFn killed local discovery, junk models passed
 *  through, junk lanes were written into ra.json, a cloudKey with
 *  newlines injected extra .env lines, junk existing provider
 *  shapes threw or char-spread. Junk reads as absent, unreadable
 *  fields drop their own entry, normal paths identical. */
export const SETUP_FOUND_MAX = 512;
const SETUP_LANE_MAX_CHARS = 512;
const SETUP_PROVIDER_MAX_CHARS = 128;
const SETUP_URL_MAX_CHARS = 2048;
const SETUP_CLOUD_KEY_MAX_CHARS = 4096;
const SETUP_FLAT_MODELS_MAX = 4096;

const plainObj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
/** Lane/provider-ish string: bounded, no control chars, else absent. */
const saneStr = (v: unknown, max: number): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : undefined;
/** Model list from an untrusted scanFn/entry: fresh cleaned copy. */
function cleanModels(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const rows: unknown[] = [];
  try {
    for (let i = 0; i < v.length && i < SETUP_FLAT_MODELS_MAX; i++) {
      try { rows.push(v[i]); } catch { /* unreadable row reads as absent */ }
    }
  } catch { /* hostile length: keep what was read */ }
  return validModelNames(rows, (m) => m);
}
/** Found entries cleaned field-by-field; junk rows drop alone. */
function cleanFound(v: unknown): SetupFound[] {
  if (!Array.isArray(v)) return [];
  const out: SetupFound[] = [];
  try {
    for (let i = 0; i < v.length && i < SETUP_FOUND_MAX; i++) {
      let row: unknown;
      try { row = v[i]; } catch { continue; }
      if (!plainObj(row)) continue;
      const host = saneStr(safeGet(row, "host"), 253);
      const provider = saneStr(safeGet(row, "provider"), SETUP_PROVIDER_MAX_CHARS);
      const models = cleanModels(safeGet(row, "models"));
      if (!host || !provider || models.length === 0) continue;
      const port = safeGet(row, "port"), ms = safeGet(row, "ms");
      out.push({
        host,
        port: typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : 0,
        provider,
        name: saneStr(safeGet(row, "name"), SETUP_LANE_MAX_CHARS) ?? provider,
        models,
        ms: typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? ms : 0,
      });
    }
  } catch { /* hostile length: keep what was read */ }
  return out;
}

const LOCAL: Array<{ host: string; port: number; label: string }> = LAN_PORTS.map((d) => ({
  host: "127.0.0.1",
  port: d.port,
  label: `${d.name}, localhost`,
}));

function parseUrl(url: unknown): { host: string; port: number } | null {
  if (typeof url !== "string" || url.length === 0 || url.length > SETUP_URL_MAX_CHARS) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    // hostname keeps brackets for IPv6 in Bun; isValidLanHost gates both
    if (!isValidLanHost(u.hostname)) return null;
    const port = u.port ? Number(u.port) : 80;
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
    return { host: u.hostname, port };
  } catch {
    return null;
  }
}

/** Phase 0 — localhost loopback + the configured LAN URL, probed in parallel (300ms each). */
export async function scanLocalTargets(
  env: Record<string, string | undefined>,
  scanFn: ScanFn = scanHost,
): Promise<{ targets: SetupTarget[]; found: SetupFound[] }> {
  const targets: SetupTarget[] = LOCAL.map((t) => ({ ...t }));
  const lanRaw = safeGet(env, "OLLAMA_LAN_URL");
  const localRaw = safeGet(env, "OLLAMA_LOCAL_URL");
  const lanUrl = typeof lanRaw === "string" ? lanRaw : typeof localRaw === "string" ? localRaw : undefined;
  if (lanUrl && lanUrl !== localRaw) {
    const p = parseUrl(lanUrl);
    if (p && !targets.some((t) => t.host === p.host && t.port === p.port)) {
      targets.push({ host: p.host, port: p.port, label: "Ollama, configured LAN URL", url: lanUrl });
    }
  }
  const scan = typeof scanFn === "function" ? scanFn : null;
  const probe = async (t: SetupTarget): Promise<SetupFound | null> => {
    if (!scan) return null;
    const t0 = Date.now();
    const def = LAN_PORTS.find((d) => d.port === t.port);
    let models: string[];
    try { models = cleanModels(await scan(t.host, t.port, 300)); }
    catch { return null; } // one rejecting probe never kills discovery
    if (models.length === 0) return null;
    return { host: t.host, port: t.port, provider: def?.provider ?? "ollama-lan", name: def?.name ?? "Ollama", models, ms: Date.now() - t0 };
  };
  const found = (await Promise.all(targets.map(probe))).filter((f): f is SetupFound => f !== null);
  return { targets, found };
}

/** Derive the local /24 from the machine's own interfaces — never hardcoded. */
export function deriveSubnet(interfaces: unknown = networkInterfaces()): string | null {
  const map = plainObj(interfaces);
  if (!map) return null;
  let seen = 0;
  for (const key of Object.keys(map)) {
    const list = safeGet(map, key);
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length && seen < SETUP_FOUND_MAX; i++, seen++) {
      let ni: unknown;
      try { ni = list[i]; } catch { continue; }
      if (!plainObj(ni)) continue;
      if (safeGet(ni, "family") !== "IPv4" || safeGet(ni, "internal")) continue;
      const address = safeGet(ni, "address");
      if (typeof address !== "string" || !isValidLanHost(address)) continue;
      const m = address.match(/^(\d+\.\d+\.\d+)\.\d+$/);
      if (m) return `${m[1]}.0/24`;
    }
  }
  return null;
}

/** Phase 1 — bounded, cancellable LAN scan with progress. */
export async function scanLanTargets(
  subnet: string | null,
  onProgress?: (line: string) => void,
  scanFn: typeof scanHost = scanHost,
): Promise<{ found: SetupFound[]; skippedReason?: string }> {
  if (typeof subnet !== "string" || subnet.length === 0) return { found: [], skippedReason: "No local network interface found — LAN scan skipped." };
  const progress = typeof onProgress === "function" ? onProgress : undefined;
  const scan = typeof scanFn === "function" ? scanFn : scanHost;
  const t0 = Date.now();
  const discovered = await scanSubnetBounded(subnet, {
    concurrency: 32,
    timeoutMs: 300,
    scanFn: async (host, port) => scan(host, port, 300),
    onProgress: (p) => { try { progress?.(scanProgressLine(subnet, p)); } catch { /* advisory */ } },
  });
  // first-found order, latency approximated by probe elapsed (scanSubnetBounded measures none)
  const found: SetupFound[] = discovered.map((d) => ({ ...d, ms: Math.round((Date.now() - t0) / Math.max(1, discovered.length)) }));
  return { found };
}

/** ponytail: live per-host latency inside scanSubnetBounded would mean a
 *  richer ScanProgress; approximation via phase elapsed ÷ hosts is enough
 *  for the wizard's ms display. Upgrade: add per-host ms to ScanProgress. */
export function scanProgressLine(subnet: string, p: { probed: number; total: number; found: number; elapsedMs: number }): string {
  const num = (v: unknown) => Math.max(0, renderNum(v));
  const elapsed = num(safeGet(p, "elapsedMs"));
  return `Scanning ${capRenderField(subnet, 64)} … ${num(safeGet(p, "probed"))}/${num(safeGet(p, "total"))} hosts · ${num(safeGet(p, "found"))} found · ${(elapsed / 1000).toFixed(1)}s`;
}

/** Model families that make good small (detector) models (§5.5 rule 2). */
const SMALL_FAMILIES = /qwen3|gemma|flint|gpt-oss/i;

export interface LaneStatus { small_model?: string; model?: string; currentSmallOk?: boolean; currentBigOk?: boolean }

/**
 * Pick default lanes (§5.5): keep a working existing lane; else small =
 * first small-family model preferring localhost over LAN and the largest
 * usable context ≤32K; big = cloud only when a key exists.
 */
export function pickDefaults(found: SetupFound[], status: LaneStatus): SetupPick {
  const smallLane = saneStr(safeGet(status, "small_model"), SETUP_LANE_MAX_CHARS);
  const bigLane = saneStr(safeGet(status, "model"), SETUP_LANE_MAX_CHARS);
  const big = safeGet(status, "currentBigOk") === true ? bigLane : undefined;
  // 1. existing working lane wins
  if (safeGet(status, "currentSmallOk") === true && smallLane) {
    return { small: smallLane, big };
  }
  const isLocal = (h: SetupFound) => h.host === "127.0.0.1" || h.host === "localhost";
  const sorted = cleanFound(found).sort((a, b) => Number(isLocal(b)) - Number(isLocal(a)));
  const flat: Array<{ host: SetupFound; model: string }> = [];
  for (const h of sorted) {
    for (const m of h.models) {
      if (flat.length >= SETUP_FLAT_MODELS_MAX) break;
      flat.push({ host: h, model: m });
    }
    if (flat.length >= SETUP_FLAT_MODELS_MAX) break;
  }
  // 2. small: small-family match, largest usable context ≤ 32K
  const smallCtx = (m: string): number => usableLeq32K(m).windowTokens;
  const family = flat
    .filter((e) => SMALL_FAMILIES.test(e.model))
    .sort((a, b) => smallCtx(b.model) - smallCtx(a.model))[0];
  const pickSmall = family ?? flat[0];
  // 3. big: cloud key present → keep existing big; else unset (local-only)
  return {
    small: pickSmall ? `${pickSmall.host.provider}/${pickSmall.model}` : undefined,
    big,
  };
}

function usableLeq32K(modelId: string): ContextInfo {
  const max = modelMaxContextStatic(modelId);
  const policy = contextPolicy();
  const usable = usableContext(max, modelId, "local", policy);
  return usable.windowTokens > 32768 ? { windowTokens: 32768, source: usable.source } : usable;
}

function modelMaxContextStatic(modelId: string): ContextInfo {
  const t = tableContext(modelId);
  return t != null ? { windowTokens: t, source: "table" } : { windowTokens: 8192, source: "default" };
}

/** Usable-context display for a model on a found host (never the nominal number). */
export function foundContextLine(host: SetupFound, model: string): string {
  const m = saneStr(model, SETUP_LANE_MAX_CHARS) ?? "";
  return formatContext(usableLeq32K(m), modelMaxContextStatic(m));
}

export interface SaveChoice {
  root: string;
  found: SetupFound[];
  small?: string;
  big?: string;
  /** Cloud key typed in the wizard — written to <root>/.env only, never ra.json. */
  cloudKey?: string;
}

/** Save the lanes + merge provider entries in one saveRaConfig call (§5.5). */
/** W1-m residual (2026-12-21, PROVISIONAL): the merge read was whole
 *  unbounded — a fifo ra.json blocked setup save forever (timeout 124
 *  proven), a huge one cost unbounded RSS. Oversize/non-regular now
 *  refuses by name instead of falling into the corrupt path, which
 *  would silently overwrite the user's config with a fresh merge. */
export const SETUP_CONFIG_MERGE_MAX_BYTES = 16 * 1024 * 1024;

export function saveSetupChoice(choice: SaveChoice): { configPath: string } {
  const root = safeGet(choice, "root");
  if (typeof root !== "string" || root.length === 0 || root.length > 4096 || root.includes("\0")) {
    throw new Error("setup: root must be a non-empty directory path — nothing written");
  }
  // Validate the key BEFORE any write: a newline/control char would
  // inject extra lines into .env (proven pre-fix), junk types were
  // stringified into it. Empty/absent = no key, as before.
  const rawKey = safeGet(choice, "cloudKey");
  let cloudKey: string | undefined;
  if (rawKey !== undefined && rawKey !== null && rawKey !== "") {
    if (typeof rawKey !== "string" || rawKey.length > SETUP_CLOUD_KEY_MAX_CHARS || /[\s\u0000-\u001f\u007f]/.test(rawKey)) {
      throw new Error("setup: cloud key refused (not a bounded single-line token) — nothing written");
    }
    cloudKey = rawKey;
  }
  const small = saneStr(safeGet(choice, "small"), SETUP_LANE_MAX_CHARS);
  const big = saneStr(safeGet(choice, "big"), SETUP_LANE_MAX_CHARS);
  let cfg: RaConfig = {};
  const raPath = join(root, "ra.json");
  const bounded = readJsonFileBounded(raPath, SETUP_CONFIG_MERGE_MAX_BYTES);
  if (bounded.ok) {
    if (plainObj(bounded.value)) cfg = bounded.value as RaConfig;
  } else if (bounded.reason === "too_large" || bounded.reason === "unreadable") {
    throw new Error(`setup: refusing to overwrite ${raPath}: existing config is ${bounded.reason === "too_large" ? `${bounded.size} bytes (cap ${SETUP_CONFIG_MERGE_MAX_BYTES})` : "not a readable regular file"} — shrink or move it, then re-run setup`);
  } // missing/invalid: fresh merge, as before
  if (small) cfg.small_model = small;
  if (big) cfg.model = big;
  // §5.5: merge provider entries — a found host updates its provider's
  // baseURL + live model list, but never replaces the whole block (options,
  // apiKey templates, and unrelated providers survive). Junk existing
  // provider shapes (string/array/entry) read as absent, never throw
  // or char-spread into the saved config.
  const lan = buildLanConfig(safeGet(choice, "found") as SetupFound[]) as { providers: Record<string, Record<string, unknown>> };
  const providers = (plainObj(cfg.provider) ?? {}) as Record<string, Record<string, unknown>>;
  for (const [key, entry] of Object.entries(lan.providers)) {
    providers[key] = { ...(plainObj(providers[key]) ?? {}), ...entry };
  }
  cfg.provider = providers;
  if (cloudKey) {
    const existing = plainObj(providers["ollama-cloud"]) ?? {};
    const options = plainObj(existing.options) ?? {};
    providers["ollama-cloud"] = {
      ...existing,
      options: { ...options, baseURL: saneStr(options.baseURL, SETUP_URL_MAX_CHARS) ?? "https://ollama.com/v1", apiKey: "{env:OLLAMA_API_KEY}" },
    };
  }
  const configPath = saveRaConfig(cfg, root);
  if (cloudKey) {
    const envPath = join(root, ".env");
    const line = "OLLAMA_API_KEY=" + cloudKey;
    if (existsSync(envPath)) appendFileSync(envPath, `\n${line}\n`);
    else writeFileSync(envPath, `${line}\n`);
    try { chmodSync(envPath, 0o600); } catch { /* best-effort on odd filesystems */ }
  }
  return { configPath };
}

/** Headless / --json result object (§5.5). */
export function setupResult(args: { ok: boolean; configPath?: string; small?: string; big?: string; found: SetupFound[]; skipped?: boolean; reason?: string; warnings?: string[] }): SetupResult {
  const rawWarnings = safeGet(args, "warnings");
  const warnings: string[] = [];
  if (Array.isArray(rawWarnings)) {
    for (let i = 0; i < rawWarnings.length && warnings.length < RENDER_ITEMS_MAX; i++) {
      let w: unknown;
      try { w = rawWarnings[i]; } catch { continue; }
      const clean = typeof w === "string" && w.length > 0 && w.length <= 4096 && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(w) ? w : undefined;
      if (clean) warnings.push(clean);
    }
  }
  const skipped = safeGet(args, "skipped");
  return {
    ok: safeGet(args, "ok") === true,
    configPath: saneStr(safeGet(args, "configPath"), 4096),
    small: saneStr(safeGet(args, "small"), SETUP_LANE_MAX_CHARS),
    big: saneStr(safeGet(args, "big"), SETUP_LANE_MAX_CHARS),
    found: cleanFound(safeGet(args, "found")),
    skipped: typeof skipped === "boolean" ? skipped : undefined,
    reason: saneStr(safeGet(args, "reason"), 4096),
    ...(warnings.length ? { warnings } : {}),
  };
}

/** One-line-per-host summary: `host:port  Name  ms  models… (+N more)`. */
/* W1-m render bounds (PROVISIONAL): host/name/models/choice echoed
 * whole, rows uncapped, hostile shapes threw. Field 512 / rows 100
 * mirror truncate.ts caps; truncation/omission named, normal output
 * byte-identical, setupResult data untouched. */
export function setupSummary(found: SetupFound[], choice: { small?: string; big?: string }): string {
  const hosts = renderArr<SetupFound>(found);
  if (hosts.length === 0) return "No model servers found.";
  const lines = hosts.slice(0, RENDER_ITEMS_MAX).map((h) => {
    const models = Array.isArray(h.models) ? h.models : [];
    const shown = models.slice(0, 4).map((m) => capRenderField(m)).join(", ");
    const more = models.length > 4 ? ` +${models.length - 4} more` : "";
    return `+ ${capRenderField(h.host)}:${renderNum(h.port)}  ${capRenderField(h.name).padEnd(10)} ${renderNum(h.ms)}ms  ${shown}${more}`;
  });
  const omitted = renderOmitted(hosts.length, Math.min(hosts.length, RENDER_ITEMS_MAX), "hosts");
  if (omitted) lines.push(omitted);
  const small = renderStr(choice?.small), big = renderStr(choice?.big);
  if (small) lines.push(`small: ${capRenderField(small)}${big ? ` · big: ${capRenderField(big)}` : " · big: unset (local-only)"}`);
  return lines.join("\n");
}

export { pingUrl, profileNotableRegex };
