/** Live model inventory for bash + TUI `/models` */
import { OllamaClient, pickOllamaEndpoint } from "./ollama.ts";
import { hostTag } from "./tui.ts";
import { profileNotableRegex } from "./ping.ts";
import { BRAND } from "../../ra/src/brand.ts";
import { capRenderField, capRenderList, renderStr, safeErrText, safeGet } from "./truncate.ts";

/** String(e) that cannot throw: normal errors byte-identical,
 *  hostile toString/message getters degrade via safeErrText. */
function errText(e: unknown): string {
  try {
    return String(e);
  } catch {
    return safeErrText(e);
  }
}

export async function formatRaModels(
  cfgIn: { model?: string; small_model?: string; provider?: Record<string, { models?: Record<string, unknown> }> },
  envIn: Record<string, string | undefined>,
): Promise<string> {
  const cfg = cfgIn && typeof cfgIn === "object" ? cfgIn : {};
  const env = envIn && typeof envIn === "object" ? envIn : {};
  // W1-m entry bounds (PROVISIONAL): raw cfg/env getters threw
  // before any try (hostile getter), non-string small_model broke
  // a successful probe at .includes, String(e) threw on hostile
  // errors. Snapshot once via safeGet+renderStr — unreadable or
  // non-string fields read as unset, normal output byte-identical.
  const modelRaw = safeGet(cfg, "model");
  const smallRaw = safeGet(cfg, "small_model");
  const model = renderStr(modelRaw);
  const smallModel = renderStr(smallRaw);
  const hasApiKey = renderStr(safeGet(env, "OLLAMA_API_KEY")) !== "";
  // W1-m delegated render bounds (PROVISIONAL): config/provider
  // model ids, notables rows and probe errors echoed whole; cap
  // 512 id / 2,048 prose, rows 10/100 with named omission, normal
  // output byte-identical.
  const lines = [
    `${BRAND.proseName} models`,
    `config BIG: ${typeof modelRaw === "string" ? capRenderField(model) : "(unset)"}`,
    `config small: ${typeof smallRaw === "string" ? capRenderField(smallModel) : "(unset)"}`,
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
    const wanted = smallModel.includes("/") ? smallModel.split("/").pop()! : smallModel;
    if (wanted && !small.availableModels.includes(wanted)) {
      lines.push(`  ⚠ configured small model "${capRenderField(wanted)}" is not on this host — pull it (ollama pull ${capRenderField(wanted)}) or set small_model in ra.json to a listed model`);
    }
  } catch (e) {
    lines.push(`small probe failed: ${capRenderField(errText(e), 2048)}`);
  }
  if (hasApiKey) {
    try {
      const cloud = OllamaClient.fromEnv(env);
      const ids = await cloud.listModels();
      lines.push(`BIG @cloud (${ids.length}): ${capRenderList(ids, ", ", 10)}`);
    } catch (e) {
      lines.push(`cloud probe failed: ${capRenderField(errText(e), 2048)}`);
    }
  } else {
    lines.push("BIG @cloud: (OLLAMA_API_KEY unset)");
  }
  lines.push(`RA prefer small@${smallHost} → ${hasApiKey ? "big@cloud" : "big@down"}`);
  return lines.join("\n");
}
