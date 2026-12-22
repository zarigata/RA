/** Bash/TUI `ra status` snapshot (header label via BRAND registry) */
import { BRAND } from "../../ra/src/brand.ts";
import { formatLastRun, formatLaneLine, formatPreferLine, type LastRun } from "./last-run.ts";
import { capRenderField } from "./truncate.ts";

export function formatRaStatus(opts: {
  cwd: string;
  profile?: string;
  model?: string;
  small?: string;
  simple?: boolean;
  messages?: number;
  last: LastRun | null;
  usage: string;
}): string {
  const safe = opts && typeof opts === "object" ? opts : ({} as typeof opts);
  const last = safe.last && typeof safe.last === "object" ? safe.last : null;
  return [
    `${BRAND.proseName} status`,
    `cwd: ${capRenderField(safe.cwd)}`,
    `profile: ${typeof safe.profile === "string" ? capRenderField(safe.profile) : "default"}`,
    `model: ${typeof safe.model === "string" ? capRenderField(safe.model) : "(unset)"}`,
    `small: ${typeof safe.small === "string" ? capRenderField(safe.small) : "(unset)"}`,
    safe.simple != null ? `simple: ${safe.simple ? "on" : "off"}` : null,
    safe.messages != null ? `messages: ${typeof safe.messages === "number" && Number.isFinite(safe.messages) ? safe.messages : "unknown"}` : null,
    formatLastRun(last),
    Array.isArray(last?.timings) && last.timings.length ? formatLaneLine(last) : null,
    last?.intent ? `RA intent ${capRenderField(last.intent)}` : null,
    formatPreferLine(last),
    typeof last?.ms === "number" && Number.isFinite(last.ms) ? `elapsed: ${(last.ms / 1000).toFixed(1)}s` : null,
    last?.task ? "again: ra again --quick --verify" : null,
    capRenderField(safe.usage, 65536),
  ]
    .filter(Boolean)
    .join("\n");
}
