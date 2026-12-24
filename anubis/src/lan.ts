// src/lan.ts — LAN host discovery (pure + IO, testable with mocks)

import { probeJson, resolveProbeTimeoutMs, validModelNames, type ProbeFetch } from "./probe-fetch.ts";
import { capRenderField, capRenderList, renderArr, renderNum, renderOmitted, safeGet, RENDER_ITEMS_MAX } from "./truncate.ts";

export interface LanPortDef {
  port: number;
  provider: string;
  name: string;
}

/** Frozen: a mutated port table would steer every scan/config below. */
export const LAN_PORTS: LanPortDef[] = Object.freeze([
  Object.freeze({ port: 11434, provider: "ollama-lan", name: "Ollama" }),
  Object.freeze({ port: 1234, provider: "lmstudio-lan", name: "LM Studio" }),
  Object.freeze({ port: 8080, provider: "llamacpp-lan", name: "llama.cpp" }),
]) as LanPortDef[];

export interface DiscoveredHost {
  host: string;
  port: number;
  provider: string;
  name: string;
  models: string[];
}

/** PROVISIONAL caps (W1-m lan entry bounds): concurrency ceiling for the
 *  bounded scan, entries scanned into a config, provider key length. */
export const LAN_CONCURRENCY_MAX = 64;
const LAN_CONFIG_ENTRIES_MAX = 512;
const LAN_PROVIDER_MAX_CHARS = 128;

/** Host safe to interpolate into `http://<host>:<port>/v1/models`:
 *  hostname/IPv4 labels or bracketed IPv6 — never userinfo, path,
 *  query, fragment, whitespace or other URL syntax. Junk reads as
 *  no host (callers degrade to null/skip, never probe a steered URL). */
export function isValidLanHost(host: unknown): host is string {
  if (typeof host !== "string" || host.length === 0 || host.length > 253) return false;
  if (host.startsWith("[")) return /^\[[0-9a-fA-F:.]+\]$/.test(host) && host.includes(":");
  if (!/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(host)) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return host.split(".").every((o) => o === "0" || (/^[1-9]\d*$/.test(o) && Number(o) <= 255));
  }
  return true;
}

const isValidPort = (port: unknown): port is number =>
  typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65_535;

/** Model list from an untrusted scanFn/config entry: strings only,
 *  capped like probe-fetch's validModelNames; hostile element
 *  getters drop their own row; result is always a fresh array. */
function cleanModels(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const rows: unknown[] = [];
  try {
    for (let i = 0; i < v.length && i < 4096; i++) {
      try { rows.push(v[i]); } catch { /* unreadable row reads as absent */ }
    }
  } catch { /* hostile length: keep what was read */ }
  return validModelNames(rows, (m) => m);
}

/** One probe, honestly: a rejecting/throwing scanFn or junk model
 *  list reads as "nothing there", never kills the whole scan. */
async function probeOne(
  scan: (host: string, port: number, timeoutMs?: number) => Promise<string[] | null>,
  host: string,
  port: number,
  timeoutMs?: number,
): Promise<string[]> {
  try {
    return cleanModels(await scan(host, port, timeoutMs));
  } catch {
    return [];
  }
}

export async function scanHost(
  host: string,
  port: number,
  timeoutMs = 300,
  fetchImpl?: ProbeFetch,
): Promise<string[] | null> {
  if (!isValidLanHost(host) || !isValidPort(port)) return null;
  // Explicit junk fetch seam: no surprise real-network fallback.
  if (fetchImpl !== undefined && typeof fetchImpl !== "function") return null;
  try {
    const data = await probeJson(`http://${host}:${port}/v1/models`, { timeoutMs, fetchImpl });
    const list = safeGet(data, "data");
    if (!Array.isArray(list)) return null;
    const rows: unknown[] = [];
    try {
      for (let i = 0; i < list.length && i < 4096; i++) {
        try { rows.push(list[i]); } catch { /* unreadable row reads as absent */ }
      }
    } catch { /* hostile length: keep what was read */ }
    return validModelNames(rows, (m) => safeGet(m, "id"));
  } catch {
    return null;
  }
}

export async function scanSubnet(
  cidr: string,
  scanFn: (host: string, port: number) => Promise<string[] | null> = scanHost,
): Promise<DiscoveredHost[]> {
  const hosts = expandSubnet(cidr);
  // Explicit junk scanner probes nothing; undefined keeps the default.
  if (typeof scanFn !== "function") return [];
  const found: DiscoveredHost[] = [];
  await Promise.all(
    hosts.map(async (host) => {
      for (const def of LAN_PORTS) {
        const models = await probeOne(scanFn, host, def.port);
        if (models.length > 0) {
          found.push({ host, ...def, models });
        }
      }
    }),
  );
  return found;
}

/** ponytail: scanSubnet is all-at-once (762 concurrent fetches, no progress,
 *  no cancellation) — fine for the lan plugin batch flow, not for UI use.
 *  UIs must call scanSubnetBounded below. */
export interface ScanProgress {
  probed: number; total: number; found: number; elapsedMs: number;
  currentHost: string;
}

/** Bounded, progress-reporting /24 scan: batches of `concurrency` hosts × LAN_PORTS. */
export async function scanSubnetBounded(
  cidr: string,
  opts: {
    concurrency?: number;      // default 32, clamped 1..LAN_CONCURRENCY_MAX
    timeoutMs?: number;        // default 300 — same as scanHost, forwarded to scanFn
    onProgress?: (p: ScanProgress) => void;
    signal?: AbortSignal;      // Esc / Ctrl+C — a cancelled scan is a partial result
    scanFn?: typeof scanHost;
  } = {},
): Promise<DiscoveredHost[]> {
  const hosts = expandSubnet(cidr);
  if (!hosts.length) throw new Error(`invalid CIDR: ${capRenderField(cidr, 128)}`);
  // Junk/hostile opts degrade field-by-field to the documented defaults.
  const rawConcurrency = safeGet(opts, "concurrency");
  const concurrency = typeof rawConcurrency === "number" && Number.isFinite(rawConcurrency)
    ? Math.min(LAN_CONCURRENCY_MAX, Math.max(1, Math.floor(rawConcurrency)))
    : 32;
  const timeoutMs = resolveProbeTimeoutMs(safeGet(opts, "timeoutMs") as number | undefined, 300);
  const rawScan = safeGet(opts, "scanFn");
  if (rawScan !== undefined && rawScan !== null && typeof rawScan !== "function") return [];
  const scan = (typeof rawScan === "function" ? rawScan : scanHost) as typeof scanHost;
  const rawProgress = safeGet(opts, "onProgress");
  const onProgress = typeof rawProgress === "function"
    ? (rawProgress as (p: ScanProgress) => void) : undefined;
  const signal = safeGet(opts, "signal");
  const aborted = (): boolean => safeGet(signal, "aborted") === true;
  const found: DiscoveredHost[] = [];
  const t0 = Date.now();
  let probed = 0;
  const total = hosts.length;
  const report = (currentHost: string) => {
    // Progress is advisory: a throwing callback never kills the scan.
    try {
      onProgress?.({ probed, total, found: found.length, elapsedMs: Date.now() - t0, currentHost });
    } catch { /* advisory only */ }
  };
  for (let i = 0; i < hosts.length; i += concurrency) {
    if (aborted()) break;
    const batch = hosts.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (host) => {
        for (const def of LAN_PORTS) {
          if (aborted()) break;
          const models = await probeOne(scan, host, def.port, timeoutMs);
          if (models.length > 0) found.push({ host, ...def, models });
        }
        probed++;
        report(host);
      }),
    );
  }
  report(hosts[hosts.length - 1] ?? "");
  return found;
}

export function expandSubnet(cidr: string): string[] {
  // supports /24 only for simplicity; returns host list
  if (typeof cidr !== "string" || cidr.length > 64) return [];
  const m = cidr.match(/^(\d+)\.(\d+)\.(\d+)\.0\/(\d+)$/);
  if (!m) return [];
  const [, a, b, c, bitsStr] = m;
  const octets = [a, b, c];
  if (!octets.every((o) => o === "0" || (/^[1-9]\d*$/.test(o) && Number(o) <= 255))) return [];
  const bits = parseInt(bitsStr, 10);
  if (bits > 32) return [];
  if (bits !== 24) return [`${a}.${b}.${c}.1`]; // fallback
  const out: string[] = [];
  for (let i = 1; i < 255; i++) out.push(`${a}.${b}.${c}.${i}`);
  return out;
}

export function formatDiscovery(found: DiscoveredHost[]): string {
  const all = renderArr<DiscoveredHost>(found);
  if (all.length === 0) return "No LAN model servers found.";
  const lines = all.slice(0, RENDER_ITEMS_MAX).map(
    (h) =>
      `+ ${capRenderField(safeGet(h, "host"))}:${renderNum(safeGet(h, "port"))}  ${capRenderField(safeGet(h, "name")).padEnd(10)} models: ${capRenderList(safeGet(h, "models"), ", ", 25, 256)}`,
  );
  const omitted = renderOmitted(all.length, RENDER_ITEMS_MAX, "hosts");
  if (omitted) lines.push(omitted);
  lines.push(`Found ${all.length} LAN provider(s). Use /models to select.`);
  return lines.join("\n");
}

export interface LanProviderConfig {
  providers: Record<
    string,
    { baseURL: string; models: string[] }
  >;
}

export function buildLanConfig(found: DiscoveredHost[]): LanProviderConfig {
  const providers: LanProviderConfig["providers"] = {};
  if (!Array.isArray(found)) return { providers };
  let scanned = 0;
  try {
    for (let i = 0; i < found.length && scanned < LAN_CONFIG_ENTRIES_MAX; i++, scanned++) {
      let h: unknown;
      try { h = found[i]; } catch { continue; }
      const provider = safeGet(h, "provider");
      const host = safeGet(h, "host");
      const port = safeGet(h, "port");
      // Provider keys are internal constants; junk/dangerous keys and
      // URL-steering hosts are skipped, never written into config.
      if (typeof provider !== "string" || provider.length === 0
        || provider.length > LAN_PROVIDER_MAX_CHARS
        || provider === "__proto__" || provider === "constructor" || provider === "prototype") continue;
      if (!isValidLanHost(host) || !isValidPort(port)) continue;
      const models = cleanModels(safeGet(h, "models"));
      if (models.length === 0) continue;
      providers[provider] = {
        baseURL: `http://${host}:${port}/v1`,
        models,
      };
    }
  } catch { /* hostile length: keep what was built */ }
  return { providers };
}
