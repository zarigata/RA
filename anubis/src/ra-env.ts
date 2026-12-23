/** Sanitize env display — never print API keys */
import { preferLine } from "./tui.ts";
import { capRenderField, safeGet } from "./truncate.ts";

export function formatRaEnv(env: Record<string, string | undefined> = process.env): string {
  // W1-m core bounds: throwing getters crashed the render raw;
  // unreadable env fields read as unset, normal env identical.
  const src = env && typeof env === "object" ? env : {};
  const e: Record<string, string | undefined> = {};
  for (const k of ["OLLAMA_LAN_URL", "OLLAMA_LOCAL_URL", "OLLAMA_BASE_URL", "OLLAMA_API_KEY", "ZAI_API_KEY", "RA_ASCII", "TERM"]) {
    const v = safeGet(src, k);
    if (typeof v === "string") e[k] = v;
  }
  const mask = (v?: string) => {
    if (typeof v !== "string" || !v) return "(unset)";
    if (v.length < 8) return "***";
    return `${v.slice(0, 4)}…${v.slice(-4)}`;
  };
  // W1-m: endpoint URLs echoed whole (40,151 chars on 10K values,
  // proven live 2026-12-22); shared 512 field cap, truncation named,
  // normal output byte-identical, hostile env shapes render.
  const url = (v: string | undefined, fallback: string) =>
    capRenderField(typeof v === "string" ? v : fallback);
  return [
    "RA env",
    `OLLAMA_LAN_URL=${url(e.OLLAMA_LAN_URL, "http://localhost:11434")}`,
    `OLLAMA_LOCAL_URL=${url(e.OLLAMA_LOCAL_URL, "http://localhost:11434")}`,
    `OLLAMA_BASE_URL=${url(e.OLLAMA_BASE_URL, "https://ollama.com/v1")}`,
    `OLLAMA_API_KEY=${mask(e.OLLAMA_API_KEY)}`,
    `ZAI_API_KEY=${e.ZAI_API_KEY ? mask(e.ZAI_API_KEY) : "(unset)"}`,
    preferLine(e),
  ].join("\n");
}
