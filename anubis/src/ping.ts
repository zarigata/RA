/** Quick latency probe for Ollama endpoints */

import { RA_USER_AGENT } from "./provider-error.ts";
import { BRAND } from "../../ra/src/brand.ts";
import { probeJson, redactProbeUrl, validModelNames, type ProbeFetch } from "./probe-fetch.ts";
import { capRenderField, capRenderList, renderArr, renderNum, renderOmitted, renderStr, safeErrText, safeGet, safeKeys, RENDER_ITEMS_MAX } from "./truncate.ts";

export interface PingResult {
  name: string;
  url: string;
  ok: boolean;
  ms: number;
  models?: number;
  /** notable small models seen (configured profile models) for bash greps */
  notable?: string[];
  error?: string;
}

/** Notable-model regex derived from the configured profile models + gemma fallback. */
/* W1-m bounds (PROVISIONAL): hostile config model ids / provider
 * model keys built an unbounded regex (proven: 100k-char model ->
 * 100,006-char source; 5,000 keys -> 562,785). Family tokens cap
 * at 128 chars, token count at 100; real model families are far
 * under both, so normal matching is byte-identical. */
export const NOTABLE_TOKEN_MAX_CHARS = 128;
export const NOTABLE_TOKENS_MAX = 100;

export function notableRegex(...configuredModels: Array<string | undefined>): RegExp {
  const tokens = new Set(["gemma"]);
  // Cap inspected ids too: 10M empty ids never fill the token cap.
  for (const m of configuredModels.slice(0, 4096)) {
    if (typeof m !== "string" || !m) continue;
    if (tokens.size >= NOTABLE_TOKENS_MAX) break;
    const bare = m.includes("/") ? m.split("/").pop()! : m;
    const family = bare.split(":")[0]!.slice(0, NOTABLE_TOKEN_MAX_CHARS);
    if (!family) continue;
    tokens.add(family);
    // Coarse family for compound names: "qwen3-coder-30b-a3b-…" → "qwen3-coder"
    const parts = family.split("-");
    if (parts.length > 1 && tokens.size < NOTABLE_TOKENS_MAX) tokens.add(parts.slice(0, 2).join("-"));
  }
  const pattern = [...tokens].map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(pattern, "i");
}

/** Notable regex for a whole config: lanes + the ollama-lan provider's model entries. */
export function profileNotableRegex(
  cfg?: { small_model?: string; model?: string; provider?: Record<string, { models?: Record<string, unknown> }> },
): RegExp {
  // Throwing getters / hostile Proxy keys read as absent (W1-m).
  const provider = safeGet(cfg, "provider");
  const lan = safeGet(provider, "ollama-lan");
  const lanModels = safeKeys(safeGet(lan, "models"));
  return notableRegex(renderStr(safeGet(cfg, "small_model")) || undefined,
    renderStr(safeGet(cfg, "model")) || undefined, ...lanModels);
}

export async function pingUrl(nameIn: string, url: string, timeoutMs = 3000, notable: RegExp = notableRegex(), fetchImpl?: ProbeFetch): Promise<PingResult> {
  const name = renderStr(nameIn);
  const base = renderStr(url).replace(/\/v1\/?$/, "").replace(/\/$/, "");
  const shown = redactProbeUrl(base);
  const t0 = Date.now();
  try {
    const data = await probeJson(`${base}/api/tags`, { timeoutMs, fetchImpl });
    const models = safeGet(data, "models");
    if (!Array.isArray(models)) {
      return { name, url: shown, ok: false, ms: Date.now() - t0, error: "malformed response (no models list)" };
    }
    const names = validModelNames(models, (m) => safeGet(m, "name") ?? safeGet(m, "model"));
    // A hostile/broken notable matcher must not fail a healthy ping.
    const notableNames = names.filter((n) => {
      try { return !!notable && typeof notable.test === "function" && notable.test(n); } catch { return false; }
    }).slice(0, 4);
    return { name, url: shown, ok: true, ms: Date.now() - t0, models: names.length, notable: notableNames };
  } catch (e) {
    return { name, url: shown, ok: false, ms: Date.now() - t0, error: safeErrText(e) };
  }
}

export async function pingCloud(baseURL: string, apiKey: string, timeoutMs = 5000, fetchImpl?: ProbeFetch): Promise<PingResult> {
  const base = renderStr(baseURL).replace(/\/$/, "");
  const shown = redactProbeUrl(base);
  const t0 = Date.now();
  try {
    const data = await probeJson(`${base}/models`, {
      timeoutMs,
      fetchImpl,
      headers: { Authorization: `Bearer ${renderStr(apiKey)}`, "User-Agent": RA_USER_AGENT },
    });
    const list = safeGet(data, "data");
    if (!Array.isArray(list)) {
      return { name: "cloud", url: shown, ok: false, ms: Date.now() - t0, error: "malformed response (no models list)" };
    }
    return { name: "cloud", url: shown, ok: true, ms: Date.now() - t0, models: list.length };
  } catch (e) {
    return { name: "cloud", url: shown, ok: false, ms: Date.now() - t0, error: safeErrText(e) };
  }
}

export async function pingAll(envIn: Record<string, string | undefined>, configured?: { small_model?: string; model?: string; provider?: Record<string, { models?: Record<string, unknown> }> }): Promise<PingResult[]> {
  const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
  const envGet = (k: string) => str(safeGet(envIn, k));
  const lan = envGet("OLLAMA_LAN_URL") ?? "http://localhost:11434";
  const local = envGet("OLLAMA_LOCAL_URL") ?? "http://localhost:11434";
  const notable = profileNotableRegex(configured);
  const lanTag = lanTagOf(lan);
  const out: PingResult[] = [
    await pingUrl(lanTag, lan, 3000, notable),
  ];
  if (local.replace(/\/$/, "") !== lan.replace(/\/$/, "")) {
    out.push(await pingUrl("local", local, 3000, notable));
  }
  if (envGet("OLLAMA_API_KEY")) {
    out.push(await pingCloud(envGet("OLLAMA_BASE_URL") ?? "https://ollama.com/v1", envGet("OLLAMA_API_KEY")!));
  }
  if (envGet("ANTHROPIC_API_KEY")) {
    const providers = safeGet(configured, "provider");
    out.push(await pingAnthropic(envIn, providers && typeof providers === "object" ? providers as never : undefined));
  }
  return out;
}

/** Claude (native /v1/models ping — x-api-key + anthropic-version headers). */
export async function pingAnthropic(
  env: Record<string, string | undefined>,
  providers?: Record<string, { options?: { baseURL?: string; apiKey?: string } }>,
): Promise<PingResult> {
  const { AnthropicClient } = await import("./anthropic.ts");
  // Rebuild plain records via safeGet: fromEnv reads fields directly,
  // so a throwing getter there would crash the ping raw (W1-m).
  const plain = (o: unknown, keys: string[]) => Object.fromEntries(
    keys.map((k) => [k, safeGet(o, k)]).filter(([, v]) => typeof v === "string"));
  // All string env vars (capped): {env:VAR} placeholders resolve as before.
  const safeEnv = plain(env, safeKeys(env)) as Record<string, string | undefined>;
  const def = safeGet(providers, "claude") ?? safeGet(providers, "anthropic");
  const opts = safeGet(def, "options");
  const safeDef = def && typeof def === "object"
    ? { options: plain(opts, ["baseURL", "apiKey"]) } : undefined;
  const client = AnthropicClient.fromEnv(safeEnv, safeDef as never);
  if (!client) return { name: "claude", url: "api.anthropic.com", ok: false, ms: 0, error: "no usable key" };
  const t0 = Date.now();
  try {
    const models = await client.listModels(5000);
    return { name: "claude", url: client.baseURL, ok: true, ms: Date.now() - t0, models: models.length };
  } catch (e) {
    return { name: "claude", url: client.baseURL, ok: false, ms: Date.now() - t0, error: safeErrText(e) };
  }
}

function lanTagOf(url: string): string {
  const host = url.replace(/^\w+:\/\//, "").split(/[/:?#]/)[0] ?? "";
  if (/^(localhost|127\.0\.0\.1)$/.test(host)) return "local";
  const m = host.match(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.(\d{1,3})$/);
  if (m) return m[1]!;
  return host || "lan";
}

export function formatPings(pings: PingResult[], configuredSmall?: string): string {
  // Normalize via safeGet once: throwing field getters read absent.
  const all: PingResult[] = renderArr<PingResult>(pings).map((p) => ({
    name: renderStr(safeGet(p, "name")), url: renderStr(safeGet(p, "url")),
    ok: safeGet(p, "ok") === true, ms: renderNum(safeGet(p, "ms")),
    models: renderNum(safeGet(p, "models")),
    notable: Array.isArray(safeGet(p, "notable")) ? (safeGet(p, "notable") as unknown[]).filter((x): x is string => typeof x === "string") : undefined,
    error: typeof safeGet(p, "error") === "string" ? safeGet(p, "error") as string : undefined,
  }));
  const lines = [`${BRAND.proseName} ping`];
  for (const p of all.slice(0, RENDER_ITEMS_MAX)) {
    if (p.ok) {
      const note = Array.isArray(p.notable) && p.notable.length ? `  [${capRenderList(p.notable, ", ", 25, 256)}]` : "";
      lines.push(`✓ ${capRenderField(p.name)} ${capRenderField(p.url)}  ${renderNum(p.ms)}ms  (${renderNum(p.models)} models)${note}`);
    } else {
      lines.push(`✗ ${capRenderField(p.name)} ${capRenderField(p.url)}  ${renderNum(p.ms)}ms  ${typeof p.error === "string" ? capRenderField(p.error) : "down"}`);
    }
  }
  const omitted = renderOmitted(all.length, RENDER_ITEMS_MAX, "pings");
  if (omitted) lines.push(omitted);
  // The claude ping is a cloud provider, not a small-host candidate.
  const lan = all.find((p) => p.name !== "local" && p.name !== "cloud" && p.name !== "claude");
  const local = all.find((p) => p.name === "local");
  const cloud = all.find((p) => p.name === "cloud");
  // If the configured small is a localhost-family model (e.g. ollama/gemma),
  // the small lane lives on @local when that host is up.
  const wantsLocal = /gemma|qwen2/i.test(renderStr(configuredSmall).split("/").pop() ?? "");
  let small: string;
  if (wantsLocal) small = local?.ok ? "small@local" : "small@down";
  else if (lan?.ok && Array.isArray(lan.notable) && lan.notable.length) small = `small@${capRenderField(lan.name, 128)}`;
  else if (local?.ok) small = "small@local";
  else if (lan?.ok) small = `small@${capRenderField(lan.name, 128)}`;
  else small = "small@down";
  const big = cloud?.ok ? "big@cloud" : "big@down";
  lines.push(`RA prefer ${small} → ${big}`);
  return lines.join("\n");
}
