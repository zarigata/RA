// Air-gapped mode — a single flag that forces 100% local operation and blocks
// external network access (cloud providers, webfetch, catalog).

import type { RaConfig } from "../../anubis/src/config.ts";

/** W1-m entry bounds (PROVISIONAL, 2026-12-24): this module is a
 *  security gate, so junk fails CLOSED, never crashes and never
 *  opens. Pre-fix: null config/env and hostile getters raw-threw
 *  out of isAirgapped/localizeModel, a junk small model was
 *  returned as-is (null, or a cloud model defeating the gate),
 *  any `ollama*` provider prefix was kept as "local", and
 *  isLocalUrl was an unanchored substring regex —
 *  `localhost.evil.com`, `127.0.0.1.evil.com`, `10.evil.com` and
 *  `example.com/localhost` all counted as local, so air-gapped
 *  webfetch would fetch them. Normal config/env/model/host
 *  behaviour is unchanged. */
export const AIRGAP_MODEL_MAX_CHARS = 1_024;
export const AIRGAP_HOST_MAX_CHARS = 2_048;
/** Last-resort local model when neither configured nor small is usable. */
export const AIRGAP_FALLBACK_MODEL = "ollama-lan/qwen3.8:latest";

/** True when air-gapped mode is enabled via config or env.
 *  Unreadable config/env (null, non-object, hostile getter) or an
 *  unrecognised defined value restricts (true): an intent we
 *  cannot read must not silently allow external network. */
export function isAirgapped(config: RaConfig, env: Record<string, string | undefined> = process.env as Record<string, string | undefined>): boolean {
  let flag: unknown;
  try {
    if (config === null || typeof config !== "object") return true;
    flag = (config as { airgap?: unknown }).airgap;
  } catch {
    return true;
  }
  if (flag === true) return true;
  if (flag !== undefined && flag !== false) return true;
  let raw: unknown;
  try {
    if (env === null || typeof env !== "object") return true;
    raw = (env as Record<string, unknown>).RA_AIRGAP;
  } catch {
    return true;
  }
  if (raw === undefined || raw === "" || raw === "0" || raw === "false") return false;
  // "1"/"true" enable; any other defined value ("yes", "TRUE", 1, …)
  // is an unreadable intent — restrict rather than open.
  return true;
}

const modelOk = (m: unknown): m is string =>
  typeof m === "string" && m.length > 0 && m.length <= AIRGAP_MODEL_MAX_CHARS &&
  !/[\u0000-\u001f\u007f]/.test(m);

/** Local providers kept under airgap; every other provider is cloud. */
const isLocalModel = (m: string): boolean => {
  const slash = m.indexOf("/");
  if (slash <= 0) return slash !== 0; // bare model id = local default
  if (slash === m.length - 1) return false; // provider with no model
  const provider = m.slice(0, slash).toLowerCase();
  return provider === "ollama" || provider === "ollama-lan";
};

/**
 * Filter a configured model to a local-only equivalent when air-gapped.
 * Cloud models (ollama-cloud/*, or any non-ollama provider) are replaced with
 * the LAN/local small model. Junk configured/small values never pass
 * through: an unusable small model falls back to AIRGAP_FALLBACK_MODEL,
 * so the result is always a usable local model string.
 */
export function localizeModel(configured: string, smallModel: string): string {
  const small = modelOk(smallModel) && isLocalModel(smallModel) ? smallModel : AIRGAP_FALLBACK_MODEL;
  if (!modelOk(configured)) return small;
  return isLocalModel(configured) ? configured : small;
}

const ipv4Local = (host: string): boolean | null => {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const p of parts) {
    // Strict decimal quad: no leading zeros (octal ambiguity), 0-255.
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    octets.push(n);
  }
  const [a, b] = octets as [number, number, number, number];
  return a === 127 || a === 10 || (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31);
};

/**
 * Whether a host (the webfetch caller passes URL.host; a full URL is
 * also accepted) is a local/LAN address allowed in air-gapped mode.
 * The hostname is parsed and matched whole — substrings of a public
 * hostname never count. Junk/oversize = not local (fail closed).
 * Link-local (169.254/16, fe80::/10) stays non-local: it carries
 * cloud metadata endpoints. ULA fc00::/7 likewise stays closed
 * (PROVISIONAL, no widening beyond loopback/RFC1918/localhost).
 */
export function isLocalUrl(url: string): boolean {
  if (typeof url !== "string" || url.length === 0 || url.length > AIRGAP_HOST_MAX_CHARS) return false;
  if (/[\u0000-\u0020\u007f]/.test(url)) return false;
  let host: string;
  if (url.includes("://")) {
    try {
      host = new URL(url).hostname;
    } catch {
      return false;
    }
  } else {
    host = url.split(/[/?#]/, 1)[0] ?? "";
    const at = host.lastIndexOf("@");
    if (at >= 0) host = host.slice(at + 1);
    if (host.startsWith("[")) {
      const close = host.indexOf("]");
      if (close < 0) return false;
      const port = host.slice(close + 1);
      if (port !== "" && !/^:\d{1,5}$/.test(port)) return false;
      if (port !== "" && Number(port.slice(1)) > 65_535) return false;
      host = host.slice(0, close + 1);
    } else {
      const colon = host.lastIndexOf(":");
      if (colon >= 0) {
        const port = host.slice(colon + 1);
        if (!/^\d{1,5}$/.test(port) || Number(port) > 65_535) return false;
        host = host.slice(0, colon);
      }
    }
  }
  host = host.toLowerCase().replace(/\.$/, "");
  if (host === "") return false;
  if (host.startsWith("[") && host.endsWith("]")) {
    const inner = host.slice(1, -1);
    if (inner === "::1") return true;
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(inner);
    if (mapped) {
      const hi = parseInt(mapped[1]!, 16);
      const lo = parseInt(mapped[2]!, 16);
      return ipv4Local(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`) === true;
    }
    if (inner.startsWith("::ffff:")) return ipv4Local(inner.slice(7)) === true;
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost")) {
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host);
  }
  return ipv4Local(host) === true;
}
