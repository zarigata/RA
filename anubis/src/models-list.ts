/** Live model inventory for bash + TUI `/models` */
import { OllamaClient, pickOllamaEndpoint } from "./ollama.ts";
import { hostTag } from "./tui.ts";
import { profileNotableRegex } from "./ping.ts";
import { BRAND } from "../../ra/src/brand.ts";
import { capRenderField, capRenderList } from "./truncate.ts";

export async function formatRaModels(
  cfgIn: { model?: string; small_model?: string; provider?: Record<string, { models?: Record<string, unknown> }> },
  envIn: Record<string, string | undefined>,
): Promise<string> {
  const cfg = cfgIn && typeof cfgIn === "object" ? cfgIn : {};
  const env = envIn && typeof envIn === "object" ? envIn : {};
  // W1-m delegated render bounds (PROVISIONAL): config/provider
  // model ids, notables rows and probe errors echoed whole; cap
  // 512 id / 2,048 prose, rows 10/100 with named omission, normal
  // output byte-identical.
  const lines = [
    `${BRAND.proseName} models`,
    `config BIG: ${typeof cfg.model === "string" ? capRenderField(cfg.model) : "(unset)"}`,
    `config small: ${typeof cfg.small_model === "string" ? capRenderField(cfg.small_model) : "(unset)"}`,
  ];
  let smallHost = "?";
  try {
    const small = await pickOllamaEndpoint(env);
    const host = hostTag(small.baseURL, small.kind);
    smallHost = host;
    const notable = profileNotableRegex(cfg);
    const notables = small.availableModels.filter((m) => notable.test(m));
    lines.push(
      `small @${host} (${small.availableModels.length}): ${capRenderList(small.availableModels, ", ", 10)}`,
    );
    if (notables.length) lines.push(`  notable: ${capRenderList(notables, ", ")}`);
    const wanted = cfg.small_model?.includes("/") ? cfg.small_model.split("/").pop()! : cfg.small_model;
    if (wanted && !small.availableModels.includes(wanted)) {
      lines.push(`  ⚠ configured small model "${capRenderField(wanted)}" is not on this host — pull it (ollama pull ${capRenderField(wanted)}) or set small_model in ra.json to a listed model`);
    }
  } catch (e) {
    lines.push(`small probe failed: ${capRenderField(String(e), 2048)}`);
  }
  if (env.OLLAMA_API_KEY) {
    try {
      const cloud = OllamaClient.fromEnv(env);
      const ids = await cloud.listModels();
      lines.push(`BIG @cloud (${ids.length}): ${capRenderList(ids, ", ", 10)}`);
    } catch (e) {
      lines.push(`cloud probe failed: ${capRenderField(String(e), 2048)}`);
    }
  } else {
    lines.push("BIG @cloud: (OLLAMA_API_KEY unset)");
  }
  lines.push(`RA prefer small@${smallHost} → ${env.OLLAMA_API_KEY ? "big@cloud" : "big@down"}`);
  return lines.join("\n");
}
