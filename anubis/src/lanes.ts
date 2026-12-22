/** Human-readable small@LAN / BIG@cloud lane map for bash + TUI */
import { lanTagFromEnv } from "./tui.ts";
import { BRAND } from "../../ra/src/brand.ts";
import { capRenderField } from "./truncate.ts";

export function formatLanes(
  cfg: { model?: string; small_model?: string },
  env: Record<string, string | undefined> = process.env,
): string {
  const safeEnv = env && typeof env === "object" ? env : {};
  const lan = typeof safeEnv.OLLAMA_LAN_URL === "string" ? safeEnv.OLLAMA_LAN_URL : "http://localhost:11434";
  const local = typeof safeEnv.OLLAMA_LOCAL_URL === "string" ? safeEnv.OLLAMA_LOCAL_URL : "http://localhost:11434";
  const small = typeof cfg?.small_model === "string" ? capRenderField(cfg.small_model) : "ollama-lan/qwen3.8:latest";
  const big = typeof cfg?.model === "string" ? capRenderField(cfg.model) : "ollama-cloud/glm-5.2";
  const tag = capRenderField(lanTagFromEnv(safeEnv), 128);
  return [
    `${BRAND.proseName} lanes`,
    `small  ${small}  → @${tag} (${capRenderField(lan)})`,
    `        fallback → @local (${capRenderField(local)})`,
    `BIG    ${big}  → @cloud`,
    `RA prefer small@${tag} → big@cloud`,
  ].join("\n");
}
