/** Resolve which small host FeverBug would use right now (no chat) */
import { BRAND } from "../../ra/src/brand.ts";
import { pickOllamaEndpoint } from "./ollama.ts";
import { hostTag } from "./tui.ts";
import { profileNotableRegex } from "./ping.ts";
import { capRenderField, capRenderList, renderStr, safeErrText, safeGet } from "./truncate.ts";

export async function formatRaWhich(
  envIn: Record<string, string | undefined>,
  configured?: { small_model?: string; model?: string; provider?: Record<string, { models?: Record<string, unknown> }> },
): Promise<string> {
  // Plain env via safeGet: pickOllamaEndpoint reads fields directly.
  const env: Record<string, string | undefined> = {};
  for (const k of ["OLLAMA_LAN_URL", "OLLAMA_LOCAL_URL", "OLLAMA_API_KEY", "OLLAMA_BASE_URL", "RA_LOCAL_ONLY"]) {
    const v = safeGet(envIn, k);
    if (typeof v === "string") env[k] = v;
  }
  try {
    const small = await pickOllamaEndpoint(env);
    const baseURL = renderStr(safeGet(small, "baseURL"));
    const kind = safeGet(small, "kind") === "cloud" ? "cloud" : "local";
    const available = Array.isArray(safeGet(small, "availableModels"))
      ? (safeGet(small, "availableModels") as unknown[]).filter((x): x is string => typeof x === "string") : [];
    const host = hostTag(baseURL, kind as never);
    const notable = profileNotableRegex(configured);
    const picks = available.filter((m) => notable.test(m));
    // W1-m delegated render bounds (PROVISIONAL): endpoint/model/
    // error fields echoed whole; cap 512 id / 2,048 prose, rows as
    // before (4) with named omission, normal output byte-identical.
    return [
      `${BRAND.proseName} which`,
      `small → @${host}  ${capRenderField(baseURL.replace(/\/v1\/?$/, ""), 2048)}`,
      picks.length
        ? `  models: ${capRenderList(picks, ", ", 4)}`
        : `  models: (none of the configured profile models on this host — first 4: ${capRenderList(available, ", ", 4) || "none"})`,
      `RA prefer small@${host} → ${env.OLLAMA_API_KEY ? "big@cloud" : "big@down"}`,
    ].join("\n");
  } catch (e) {
    return `${BRAND.proseName} which\nsmall → unreachable (${capRenderField(safeErrText(e), 2048)})`;
  }
}
