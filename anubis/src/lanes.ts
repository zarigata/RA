/** Human-readable small@LAN / BIG@cloud lane map for bash + TUI */
import { lanTagFromEnv } from "./tui.ts";
import { BRAND } from "../../ra/src/brand.ts";
import { capRenderField, safeGet } from "./truncate.ts";

export function formatLanes(
  cfg: { model?: string; small_model?: string },
  env: Record<string, string | undefined> = process.env,
): string {
  // W1-m core bounds: throwing getters crashed the render raw;
  // unreadable fields read as absent, normal output identical.
  const srcEnv = env && typeof env === "object" ? env : {};
  const safeEnv: Record<string, string | undefined> = {};
  for (const k of ["OLLAMA_LAN_URL", "OLLAMA_LOCAL_URL"]) {
    const v = safeGet(srcEnv, k);
    if (typeof v === "string") safeEnv[k] = v;
  }
  const lan = safeEnv.OLLAMA_LAN_URL ?? "http://localhost:11434";
  const local = safeEnv.OLLAMA_LOCAL_URL ?? "http://localhost:11434";
  const smallRaw = safeGet(cfg, "small_model");
  const bigRaw = safeGet(cfg, "model");
  const small = typeof smallRaw === "string" ? capRenderField(smallRaw) : "ollama-lan/qwen3.8:latest";
  const big = typeof bigRaw === "string" ? capRenderField(bigRaw) : "ollama-cloud/glm-5.2";
  const tag = capRenderField(lanTagFromEnv(safeEnv), 128);
  return [
    `${BRAND.proseName} lanes`,
    `small  ${small}  → @${tag} (${capRenderField(lan)})`,
    `        fallback → @local (${capRenderField(local)})`,
    `BIG    ${big}  → @cloud`,
    `RA prefer small@${tag} → big@cloud`,
  ].join("\n");
}
