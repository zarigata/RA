/** Paths FeverBug uses — bash-greppable */
import { BRAND } from "../../ra/src/brand.ts";
import { preferLine } from "./tui.ts";
import { capRenderField } from "./truncate.ts";

export function formatRaHome(opts: {
  anubis: string;
  global: string;
  lastCwd?: string | null;
  lane?: string | null;
  intent?: string | null;
  env?: Record<string, string | undefined>;
}): string {
  const safe = opts && typeof opts === "object" ? opts : ({} as typeof opts);
  return [
    `${BRAND.proseName} home`,
    `anubis: ${capRenderField(safe.anubis)}`,
    `global: ${capRenderField(safe.global)}`,
    safe.lastCwd ? `last-cwd: ${capRenderField(safe.lastCwd)}` : "last-cwd: (none)",
    preferLine(safe.env && typeof safe.env === "object" ? safe.env : {}),
    safe.lane ? capRenderField(safe.lane, 2048) : null,
    safe.intent ? capRenderField(safe.intent, 2048) : null,
  ]
    .filter(Boolean)
    .join("\n");
}
