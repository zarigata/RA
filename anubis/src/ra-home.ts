/** Paths FeverBug uses — bash-greppable */
import { BRAND } from "../../ra/src/brand.ts";
import { preferLine } from "./tui.ts";
import { capRenderField } from "./truncate.ts";

/** Entry bounds (W1-m, 2026-12-24; PROVISIONAL): fields were capped
 *  but read directly — a hostile getter/Proxy on opts (or on env's
 *  RA_ASCII/TERM/OLLAMA_LAN_URL, read inside preferLine) raw-threw.
 *  Unreadable reads as absent; env is copied key-by-key (strings
 *  only) before preferLine sees it. Normal output byte-identical. */
const safeGet = (obj: unknown, key: string): unknown => {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
};

export function formatRaHome(opts: {
  anubis: string;
  global: string;
  lastCwd?: string | null;
  lane?: string | null;
  intent?: string | null;
  env?: Record<string, string | undefined>;
}): string {
  const lastCwd = safeGet(opts, "lastCwd");
  const lane = safeGet(opts, "lane");
  const intent = safeGet(opts, "intent");
  const rawEnv = safeGet(opts, "env");
  const env: Record<string, string | undefined> = {};
  for (const key of ["RA_ASCII", "TERM", "OLLAMA_LAN_URL"]) {
    const v = safeGet(rawEnv, key);
    if (typeof v === "string") env[key] = v;
  }
  return [
    `${BRAND.proseName} home`,
    `anubis: ${capRenderField(safeGet(opts, "anubis"))}`,
    `global: ${capRenderField(safeGet(opts, "global"))}`,
    lastCwd ? `last-cwd: ${capRenderField(lastCwd)}` : "last-cwd: (none)",
    preferLine(env),
    lane ? capRenderField(lane, 2048) : null,
    intent ? capRenderField(intent, 2048) : null,
  ]
    .filter(Boolean)
    .join("\n");
}
