// src/tui.ts — FeverBug terminal UI (pure render + task display).
// P12.5 slice 5: visible labels sourced from the BRAND registry
// (ra/src/brand.ts — imports only anubis/src/version.ts, so no cycle;
// anubis already reaches into ra/ in runner.ts). Compat untouched:
// RA_* env, machine-greppable RA prefer/lane/intent lines, role keys.

import { formatBox, HIEROGLYPHS, getPalette, DEFAULT_UI_CONFIG, egyptianStylingEnabled, roleDisplayName } from "./ui.ts";
import { RA_VERSION } from "./version.ts";
import { BRAND } from "../../ra/src/brand.ts";
import { capRenderField, renderOmitted, renderStr } from "./truncate.ts";

export const APP_NAME = BRAND.proseName;
export const APP_TAGLINE = BRAND.tagline;

/**
 * Host tag for display and bash greps: "cloud", "local", the last octet of an
 * IPv4 LAN address (192.168.1.N → "N"), or the hostname. Derived from the
 * endpoint URL — never a hardcoded address.
 */
export function hostTag(baseURL: string, kind: "cloud" | "local"): string {
  if (kind === "cloud") return "cloud";
  const host = renderStr(baseURL).replace(/^\w+:\/\//, "").split(/[/:?#]/)[0] ?? "";
  if (/^(localhost|127\.0\.0\.1)$/.test(host)) return "local";
  const m = host.match(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.(\d{1,3})$/);
  if (m) return m[1]!;
  // W1-m: a hostile/huge endpoint host echoed whole into the greppable
  // prefer line (10,050 chars proven); DNS names cap at 253, so 256
  // keeps every real host byte-identical.
  return capRenderField(host, 256) || "lan";
}

/** LAN host tag from the environment (OLLAMA_LAN_URL). */
/* Entry bounds (W1-m, 2026-12-24; PROVISIONAL): env/opts/meta/stages
 * were read directly — hostile getters/Proxy raw-threw out of every
 * render entry (preferLine, lanTagFromEnv, renderSplash,
 * renderStageProgress, renderTaskComplete; probe-proven). Unreadable
 * reads as absent; a caller env is copied key-by-key (strings only).
 * process.env passes through untouched (identity gates config
 * opt-ins in ui.ts); undefined env stays undefined so defaults hold.
 * Normal output byte-identical. */
const safeGet = (obj: unknown, key: string): unknown => {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
};
const ENV_KEYS = ["RA_ASCII", "TERM", "OLLAMA_LAN_URL", "RA_EGYPTIAN"] as const;
const safeEnv = (
  env: Record<string, string | undefined> | undefined,
): Record<string, string | undefined> | undefined => {
  if (env === undefined || env === process.env) return env;
  const out: Record<string, string | undefined> = {};
  for (const key of ENV_KEYS) {
    const v = safeGet(env, key);
    if (typeof v === "string") out[key] = v;
  }
  return out;
};

export function lanTagFromEnv(env: Record<string, string | undefined> = process.env): string {
  const url = safeGet(safeEnv(env), "OLLAMA_LAN_URL");
  return hostTag(typeof url === "string" ? url : "http://localhost:11434", "local");
}

/** One-line prefer policy; host tag derived from OLLAMA_LAN_URL.
 *  ASCII mode (RA_ASCII / TERM=dumb) stays plain-ASCII for dumb terminals. */
export function preferLine(env: Record<string, string | undefined> = process.env): string {
  env = safeEnv(env) ?? {};
  const ascii = env.RA_ASCII === "1" || env.RA_ASCII === "true" || env.TERM === "dumb";
  const arrow = ascii ? "->" : "→";
  return `RA prefer small@${lanTagFromEnv(env)} ${arrow} big@cloud  (localhost fallback)`;
}

export function renderSplash(
  themeOverride?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  env = safeEnv(env) ?? {};
  const palette = getPalette(themeOverride ?? DEFAULT_UI_CONFIG.palette);
  // P10.5: hieroglyphs only under explicit RA_EGYPTIAN opt-in.
  const title = egyptianStylingEnabled(env)
    ? `${HIEROGLYPHS.ANUBIS}  ${BRAND.displayName}  ${HIEROGLYPHS.ANUBIS}`
    : BRAND.displayName;
  const banner = [
    title,
    APP_TAGLINE,
    `v${RA_VERSION}  ·  theme: ${palette.name}`,
    preferLine(env),
  ].join("\n");
  return formatBox(`${APP_NAME} TUI`, banner);
}

export function renderRolesTable(table: string): string {
  return formatBox(`${APP_NAME} /roles`, table);
}

export function renderStageProgress(
  stage: string,
  model: string,
  preview: string,
  opts?: { host?: string; ms?: number; env?: Record<string, string | undefined> },
): string {
  model = renderStr(model);
  const lane =
    /glm-|cloud/i.test(model) || model.startsWith("ollama-cloud/")
      ? "BIG/cloud"
      : /^ollama\//.test(model)
        ? "small/local"
        : "small/LAN";
  const hostVal = safeGet(opts, "host");
  const host = hostVal ? ` @${capRenderField(hostVal)}` : "";
  const ms = safeGet(opts, "ms");
  // Negative/absurd elapsed is nonsense display, not a measurement.
  const took =
    typeof ms === "number" && Number.isFinite(ms) && ms >= 0 && ms <= 2_592_000_000
      ? `  took ${ms}ms`
      : "";
  const stageEnv = safeEnv(safeGet(opts, "env") as Record<string, string | undefined> | undefined);
  const body = [
    `stage: ${capRenderField(roleDisplayName(stage, stageEnv))}`,
    `model: ${capRenderField(model)}  [${lane}${host}]${took}`,
    "",
    // W1-m: 200-char preview truncation was silent — name it.
    renderStr(preview).length <= 200 ? renderStr(preview) : `${renderStr(preview).slice(0, 200)}… [preview truncated in render: ${renderStr(preview).length} chars total]`,
  ].join("\n");
  return formatBox(`${APP_NAME} pipeline`, body);
}

export function renderTaskComplete(
  task: string,
  stages: string[],
  summary: string,
  meta?: { lane?: string; prefer?: string; intent?: string; elapsed?: string; files?: string; env?: Record<string, string | undefined> },
): string {
  // W1-m: task/stages/meta echoed whole (13,004,031 chars proven on
  // 10K fields x 100 stages). Shared caps: field 512, stages 100,
  // composed meta lines 2,048; normal output byte-identical.
  const stageList = Array.isArray(stages) ? stages : [];
  const rawLen = safeGet(stageList, "length");
  const stageCount = typeof rawLen === "number" && Number.isFinite(rawLen) && rawLen > 0 ? Math.floor(rawLen) : 0;
  const taskEnv = safeEnv(safeGet(meta, "env") as Record<string, string | undefined> | undefined);
  const shownStages: string[] = [];
  for (let i = 0; i < Math.min(stageCount, 100); i++) {
    shownStages.push(capRenderField(roleDisplayName(safeGet(stageList, String(i)) as string, taskEnv)));
  }
  const omittedStages = renderOmitted(stageCount, shownStages.length, "stages");
  const metaLine = (key: string) => {
    const v = safeGet(meta, key);
    return typeof v === "string" ? capRenderField(v, 2048) : undefined;
  };
  const body = [
    `task: ${capRenderField(task)}`,
    `stages: ${shownStages.join(" → ")}${omittedStages ? ` ${omittedStages}` : ""}`,
    metaLine("lane"),
    metaLine("intent"),
    metaLine("prefer"),
    metaLine("elapsed"),
    metaLine("files"),
    "",
    renderStr(summary).slice(0, 500),
    "",
    `${APP_NAME} dev cycle complete.`,
  ]
    .filter((l) => l != null)
    .join("\n");
  return formatBox(`${APP_NAME} ✓ done`, body);
}
