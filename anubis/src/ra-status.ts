/** Bash/TUI `ra status` snapshot (header label via BRAND registry) */
import { BRAND } from "../../ra/src/brand.ts";
import { formatLastRun, formatLaneLine, formatPreferLine, type LastRun } from "./last-run.ts";
import { capRenderField, safeGet } from "./truncate.ts";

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
  /* W1-m core bounds (2026-12-23; PROVISIONAL): throwing getters on
   * opts/last/timings crashed raw (proven live). Normalize once via
   * safeGet into plain shapes before last-run delegates read fields
   * directly; unreadable = absent, normal renders byte-identical. */
  const list = (v: unknown): string[] => {
    try { return Array.isArray(v) ? v.slice(0, 4096).map((x) => (typeof x === "string" ? x : "")) : []; }
    catch { return []; }
  };
  const rawLast = safeGet(opts, "last");
  const timingsRaw = safeGet(rawLast, "timings");
  let timings: Array<Record<string, unknown>> = [];
  try {
    timings = Array.isArray(timingsRaw)
      ? timingsRaw.slice(0, 4096).filter((t) => !!t && typeof t === "object")
          .map((t) => ({ stage: safeGet(t, "stage"), host: safeGet(t, "host"), model: safeGet(t, "model"), ms: safeGet(t, "ms") }))
      : [];
  } catch { timings = []; }
  const last = rawLast && typeof rawLast === "object" ? {
    at: safeGet(rawLast, "at"), task: safeGet(rawLast, "task"),
    stages: list(safeGet(rawLast, "stages")), models: list(safeGet(rawLast, "models")),
    hosts: list(safeGet(rawLast, "hosts")), intent: safeGet(rawLast, "intent"),
    cwd: safeGet(rawLast, "cwd"), timings, filesWritten: list(safeGet(rawLast, "filesWritten")),
    ms: safeGet(rawLast, "ms"),
  } as unknown as LastRun : null;
  const safe = {
    cwd: safeGet(opts, "cwd"), profile: safeGet(opts, "profile"), model: safeGet(opts, "model"),
    small: safeGet(opts, "small"), simple: safeGet(opts, "simple"),
    messages: safeGet(opts, "messages"), usage: safeGet(opts, "usage"),
  };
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
