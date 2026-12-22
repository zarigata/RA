/** Resolve which small host FeverBug would use right now (no chat) */
import { BRAND } from "../../ra/src/brand.ts";
import { pickOllamaEndpoint } from "./ollama.ts";
import { hostTag } from "./tui.ts";
import { profileNotableRegex } from "./ping.ts";
import { capRenderField, capRenderList } from "./truncate.ts";

export async function formatRaWhich(
  envIn: Record<string, string | undefined>,
  configured?: { small_model?: string; model?: string; provider?: Record<string, { models?: Record<string, unknown> }> },
): Promise<string> {
  const env = envIn && typeof envIn === "object" ? envIn : {};
  try {
    const small = await pickOllamaEndpoint(env);
    const host = hostTag(small.baseURL, small.kind);
    const notable = profileNotableRegex(configured);
    const picks = small.availableModels.filter((m) => notable.test(m));
    // W1-m delegated render bounds (PROVISIONAL): endpoint/model/
    // error fields echoed whole; cap 512 id / 2,048 prose, rows as
    // before (4) with named omission, normal output byte-identical.
    return [
      `${BRAND.proseName} which`,
      `small → @${host}  ${capRenderField(small.baseURL.replace(/\/v1\/?$/, ""), 2048)}`,
      picks.length
        ? `  models: ${capRenderList(picks, ", ", 4)}`
        : `  models: (none of the configured profile models on this host — first 4: ${capRenderList(small.availableModels, ", ", 4) || "none"})`,
      `RA prefer small@${host} → ${env.OLLAMA_API_KEY ? "big@cloud" : "big@down"}`,
    ].join("\n");
  } catch (e) {
    return `${BRAND.proseName} which\nsmall → unreachable (${capRenderField(String(e), 2048)})`;
  }
}
