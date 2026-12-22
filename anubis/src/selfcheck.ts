/** Splash + ping + which + lanes + models — no LLM */
import { renderSplash } from "./tui.ts";
import { pingAll, formatPings } from "./ping.ts";
import { formatLanes } from "./lanes.ts";
import { formatRaModels } from "./models-list.ts";
import { formatRaWhich } from "./which.ts";
import { loadLastRun, formatLaneLine, formatPreferLine } from "./last-run.ts";
import { BRAND } from "../../ra/src/brand.ts";

export async function formatSelfcheck(
  cfgIn: { model?: string; small_model?: string; provider?: Record<string, { models?: Record<string, unknown> }> },
  envIn: Record<string, string | undefined>,
): Promise<{ ok: boolean; text: string }> {
  // W1-m: hostile cfg/env shapes threw (cfg null / env null proven);
  // delegates already bound field echoes, so normalize shape only.
  const cfg = cfgIn && typeof cfgIn === "object" ? cfgIn : {};
  const env = envIn && typeof envIn === "object" ? envIn : {};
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
