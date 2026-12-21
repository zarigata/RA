// src/env.ts — load .env into process.env (simple, no deps)

import { readTextFileBounded } from "../../ra/src/server/bounded-json.ts";

/** W1-m residual (2026-12-21, PROVISIONAL): .env was read whole
 *  unbounded — a fifo blocked startup, a huge file OOM'd before any
 *  key parsed. Oversize/non-regular is ignored whole by name (never
 *  partially parsed: half a secrets file is worse than none). */
export const ENV_FILE_MAX_BYTES = 1024 * 1024;
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export function loadEnv(dir?: string): Record<string, string> {
  const root = dir ?? findRoot();
  const envPath = join(root, ".env");
  const out: Record<string, string> = {};
  const bounded = readTextFileBounded(envPath, ENV_FILE_MAX_BYTES);
  if (!bounded.ok && bounded.reason !== "missing") {
    console.warn(`env: ${envPath} ignored whole (${bounded.reason}${bounded.size !== undefined ? `, ${bounded.size} bytes` : ""}, cap ${ENV_FILE_MAX_BYTES}) — fix or shrink it; exported variables still apply.`);
  }
  if (bounded.ok) {
    const raw = bounded.text;
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      out[key] = val;
      if (process.env[key] === undefined) process.env[key] = val;
    }
  }
  // Exported values win over .env, and every caller sees the same environment.
  return { ...out, ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)) };
}

function findRoot(): string {
  try {
    const file = fileURLToPath(import.meta.url);
    return join(dirname(file), "..");
  } catch {
    return process.cwd();
  }
}
