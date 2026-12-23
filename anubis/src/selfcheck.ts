/** Splash + ping + which + lanes + models — no LLM */
import { renderSplash } from "./tui.ts";
import { pingAll, formatPings } from "./ping.ts";
import { formatLanes } from "./lanes.ts";
import { formatRaModels } from "./models-list.ts";
import { formatRaWhich } from "./which.ts";
import { loadLastRun, formatLaneLine, formatPreferLine } from "./last-run.ts";
import { BRAND } from "../../ra/src/brand.ts";
import { safeGet, safeKeys } from "./truncate.ts";

export async function formatSelfcheck(
  cfgIn: { model?: string; small_model?: string; provider?: Record<string, { models?: Record<string, unknown> }> },
  envIn: Record<string, string | undefined>,
): Promise<{ ok: boolean; text: string }> {
  // W1-m: hostile cfg/env shapes threw (cfg null / env null, then
  // throwing small_model getter proven 2026-12-23); rebuild plain
  // cfg/env via safeGet before delegates read fields directly.
  const plain = (o: unknown): Record<string, unknown> =>
    Object.fromEntries(safeKeys(o).map((k) => [k, safeGet(o, k)]));
  const cfg = plain(cfgIn) as typeof cfgIn;
  const env = plain(envIn) as typeof envIn;
  const pings = await pingAll(env, cfg);
  const parts = [
    renderSplash(),
    formatPings(pings, cfg.small_model),
    await formatRaWhich(env, cfg),
    formatLanes(cfg, env),
    await formatRaModels(cfg, env),
  ];
  const last = loadLastRun();
  if (Array.isArray(last?.timings) && last.timings.length) {
    parts.push(formatLaneLine(last));
    parts.push(formatPreferLine(last));
  }
  const smallOk = pings.some((p) => p.name !== "cloud" && p.ok);
  parts.push(smallOk ? `${BRAND.proseName} selfcheck OK` : `${BRAND.proseName} selfcheck FAIL — no small Ollama`);
  return { ok: smallOk, text: parts.join("\n") };
}
