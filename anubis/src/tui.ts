// src/tui.ts — FeverBug terminal UI (pure render + task display).
// P12.5 slice 5: visible labels sourced from the BRAND registry
// (ra/src/brand.ts — imports only anubis/src/version.ts, so no cycle;
// anubis already reaches into ra/ in runner.ts). Compat untouched:
// RA_* env, machine-greppable RA prefer/lane/intent lines, role keys.

import { formatBox, HIEROGLYPHS, getPalette, DEFAULT_UI_CONFIG, egyptianStylingEnabled, roleDisplayName } from "./ui.ts";
import { RA_VERSION } from "./version.ts";
import { BRAND } from "../../ra/src/brand.ts";

export const APP_NAME = BRAND.proseName;
export const APP_TAGLINE = BRAND.tagline;

/**
 * Host tag for display and bash greps: "cloud", "local", the last octet of an
 * IPv4 LAN address (192.168.1.N → "N"), or the hostname. Derived from the
 * endpoint URL — never a hardcoded address.
 */
export function hostTag(baseURL: string, kind: "cloud" | "local"): string {
  if (kind === "cloud") return "cloud";
  const host = baseURL.replace(/^\w+:\/\//, "").split(/[/:?#]/)[0] ?? "";
  if (/^(localhost|127\.0\.0\.1)$/.test(host)) return "local";
  const m = host.match(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.(\d{1,3})$/);
  if (m) return m[1]!;
  return host || "lan";
}

/** LAN host tag from the environment (OLLAMA_LAN_URL). */
export function lanTagFromEnv(env: Record<string, string | undefined> = process.env): string {
  return hostTag(env.OLLAMA_LAN_URL ?? "http://localhost:11434", "local");
}

/** One-line prefer policy; host tag derived from OLLAMA_LAN_URL.
 *  ASCII mode (RA_ASCII / TERM=dumb) stays plain-ASCII for dumb terminals. */
export function preferLine(env: Record<string, string | undefined> = process.env): string {
  const ascii = env.RA_ASCII === "1" || env.RA_ASCII === "true" || env.TERM === "dumb";
  const arrow = ascii ? "->" : "→";
  return `RA prefer small@${lanTagFromEnv(env)} ${arrow} big@cloud  (localhost fallback)`;
}

export function renderSplash(
  themeOverride?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const palette = getPalette(themeOverride ?? DEFAULT_UI_CONFIG.palette);
  // P10.5: hieroglyphs only under explicit RA_EGYPTIAN opt-in.
  const title = egyptianStylingEnabled(env)
    ? `${HIEROGLYPHS.ANUBIS}  ${BRAND.displayName}  ${HIEROGLYPHS.ANUBIS}`
    : BRAND.displayName;
  const banner = [
    title,
    APP_TAGLINE,
    `v${RA_VERSION}  ·  theme: ${palette.name}`,
    preferLine(),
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
  const lane =
    /glm-|cloud/i.test(model) || model.startsWith("ollama-cloud/")
      ? "BIG/cloud"
      : /^ollama\//.test(model)
        ? "small/local"
        : "small/LAN";
  const host = opts?.host ? ` @${opts.host}` : "";
  const took = opts?.ms != null ? `  took ${opts.ms}ms` : "";
  const body = [
    `stage: ${roleDisplayName(stage, opts?.env)}`,
    `model: ${model}  [${lane}${host}]${took}`,
    "",
    preview.slice(0, 200),
  ].join("\n");
  return formatBox(`${APP_NAME} pipeline`, body);
}

export function renderTaskComplete(
  task: string,
  stages: string[],
  summary: string,
  meta?: { lane?: string; prefer?: string; intent?: string; elapsed?: string; files?: string; env?: Record<string, string | undefined> },
): string {
  const body = [
    `task: ${task}`,
    `stages: ${stages.map((st) => roleDisplayName(st, meta?.env)).join(" → ")}`,
    meta?.lane,
    meta?.intent,
    meta?.prefer,
    meta?.elapsed,
    meta?.files,
    "",
    summary.slice(0, 500),
    "",
    `${APP_NAME} dev cycle complete.`,
  ]
    .filter((l) => l != null)
    .join("\n");
  return formatBox(`${APP_NAME} ✓ done`, body);
}
