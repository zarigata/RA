/** Sanitize env display — never print API keys */
import { preferLine } from "./tui.ts";
import { capRenderField } from "./truncate.ts";

export function formatRaEnv(env: Record<string, string | undefined> = process.env): string {
  const e = env && typeof env === "object" ? env : {};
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
