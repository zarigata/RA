// src/env.ts — load .env into process.env (simple, no deps)

import { readTextFileBounded } from "../../ra/src/server/bounded-json.ts";

/** W1-m residual (2026-12-21, PROVISIONAL): .env was read whole
 *  unbounded — a fifo blocked startup, a huge file OOM'd before any
 *  key parsed. Oversize/non-regular is ignored whole by name (never
 *  partially parsed: half a secrets file is worse than none). */
export const ENV_FILE_MAX_BYTES = 1024 * 1024;
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** W1-m entry bounds (2026-12-24 loop 1246Z, PROVISIONAL): junk
 *  dir (Symbol/number/hostile object) threw raw from join, null
 *  silently loaded the default root's .env, and malformed keys
 *  ("BAD KEY", "export X", "", 5,000-char, __proto__/constructor)
 *  polluted the returned env and process.env; a huge dir echoed
 *  whole in the oversize warning. Junk dir now reads no file
 *  (exported env only, same degrade as missing), only shell-
 *  shaped keys parse (export prefix honoured, BOM stripped),
 *  NUL lines dropped, warning path capped. Normal .env and
 *  undefined-dir behaviour byte-identical. */
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;
const ENV_KEY_DENY = new Set(["__proto__", "constructor", "prototype"]);

export function loadEnv(dir?: string): Record<string, string> {
  const out: Record<string, string> = {};
  const root = dir === undefined ? findRoot()
    : typeof dir === "string" && dir && dir.length <= 4096 && !dir.includes("\0") ? dir : null;
  if (root !== null) {
    const envPath = join(root, ".env");
    const bounded = readTextFileBounded(envPath, ENV_FILE_MAX_BYTES);
    if (!bounded.ok && bounded.reason !== "missing") {
      const shown = envPath.length > 512 ? `${envPath.slice(0, 512)}… [truncated in render: ${envPath.length} chars total]` : envPath;
      console.warn(`env: ${shown} ignored whole (${bounded.reason}${bounded.size !== undefined ? `, ${bounded.size} bytes` : ""}, cap ${ENV_FILE_MAX_BYTES}) — fix or shrink it; exported variables still apply.`);
    }
    if (bounded.ok) {
      const raw = bounded.text.replace(/^\uFEFF/, "");
      for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#") || trimmed.includes("\0")) continue;
        const eq = trimmed.indexOf("=");
        if (eq === -1) continue;
        const key = trimmed.slice(0, eq).trim().replace(/^export\s+/, "");
        if (!ENV_KEY_RE.test(key) || ENV_KEY_DENY.has(key)) continue;
        let val = trimmed.slice(eq + 1).trim();
        if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
          val = val.slice(1, -1);
        }
        out[key] = val;
        if (process.env[key] === undefined) process.env[key] = val;
      }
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
