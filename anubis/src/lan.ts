// src/lan.ts — LAN host discovery (pure + IO, testable with mocks)

import { probeJson, validModelNames, type ProbeFetch } from "./probe-fetch.ts";
import { capRenderField, capRenderList, renderArr, renderNum, renderOmitted, RENDER_ITEMS_MAX } from "./truncate.ts";

export interface LanPortDef {
  port: number;
  provider: string;
  name: string;
}

export const LAN_PORTS: LanPortDef[] = [
  { port: 11434, provider: "ollama-lan", name: "Ollama" },
  { port: 1234, provider: "lmstudio-lan", name: "LM Studio" },
  { port: 8080, provider: "llamacpp-lan", name: "llama.cpp" },
];

export interface DiscoveredHost {
  host: string;
  port: number;
  provider: string;
  name: string;
  models: string[];
}

export async function scanHost(
  host: string,
  port: number,
  timeoutMs = 300,
  fetchImpl?: ProbeFetch,
): Promise<string[] | null> {
  try {
    const data = await probeJson(`http://${host}:${port}/v1/models`, { timeoutMs, fetchImpl });
    const list = (data as { data?: unknown } | null)?.data;
    if (!Array.isArray(list)) return null;
    return validModelNames(list, (m) =>
      m && typeof m === "object" ? (m as { id?: unknown }).id : undefined);
  } catch {
    return null;
  }
}

export async function scanSubnet(
  cidr: string,
  scanFn: (host: string, port: number) => Promise<string[] | null> = scanHost,
): Promise<DiscoveredHost[]> {
  const hosts = expandSubnet(cidr);
  const found: DiscoveredHost[] = [];
  await Promise.all(
    hosts.map(async (host) => {
      for (const def of LAN_PORTS) {
        const models = await scanFn(host, def.port);
        if (models && models.length > 0) {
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
    concurrency?: number;      // default 32
    timeoutMs?: number;        // default 300 — same as scanHost
    onProgress?: (p: ScanProgress) => void;
    signal?: AbortSignal;      // Esc / Ctrl+C — a cancelled scan is a partial result
    scanFn?: typeof scanHost;
  } = {},
): Promise<DiscoveredHost[]> {
  const hosts = expandSubnet(cidr);
  if (!hosts.length) throw new Error(`invalid CIDR: ${cidr}`);
  const concurrency = Math.max(1, opts.concurrency ?? 32);
  const scan = opts.scanFn ?? scanHost;
  const found: DiscoveredHost[] = [];
  const t0 = Date.now();
  let probed = 0;
  const total = hosts.length;
  const report = (currentHost: string) => {
    opts.onProgress?.({ probed, total, found: found.length, elapsedMs: Date.now() - t0, currentHost });
  };
  for (let i = 0; i < hosts.length; i += concurrency) {
    if (opts.signal?.aborted) break;
    const batch = hosts.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (host) => {
        for (const def of LAN_PORTS) {
          if (opts.signal?.aborted) break;
          const models = await scan(host, def.port);
          if (models && models.length > 0) found.push({ host, ...def, models });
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
  const m = cidr.match(/^(\d+)\.(\d+)\.(\d+)\.0\/(\d+)$/);
  if (!m) return [];
  const [, a, b, c, bitsStr] = m;
  const bits = parseInt(bitsStr, 10);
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
      `+ ${capRenderField(h.host)}:${renderNum(h.port)}  ${capRenderField(h.name).padEnd(10)} models: ${capRenderList(h.models, ", ", 25, 256)}`,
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
  for (const h of found) {
    providers[h.provider] = {
      baseURL: `http://${h.host}:${h.port}/v1`,
      models: h.models,
    };
  }
  return { providers };
}
