/** Paths FeverBug uses — bash-greppable */
import { BRAND } from "../../ra/src/brand.ts";
import { preferLine } from "./tui.ts";

export function formatRaHome(opts: {
  anubis: string;
  global: string;
  lastCwd?: string | null;
  lane?: string | null;
  intent?: string | null;
  env?: Record<string, string | undefined>;
}): string {
  return [
    `${BRAND.proseName} home`,
    `anubis: ${opts.anubis}`,
    `global: ${opts.global}`,
    opts.lastCwd ? `last-cwd: ${opts.lastCwd}` : "last-cwd: (none)",
    preferLine(opts.env),
    opts.lane || null,
    opts.intent || null,
  ]
    .filter(Boolean)
    .join("\n");
}
