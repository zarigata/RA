// ra update (P8 W1-M3): update check against the GitHub releases
// API with an injectable fetch (tests pin the logic offline).
// RA installs from a git clone today; `ra update` fast-forwards the
// clone when clean, and names the exact manual step when it cannot
// (dirty tree, no git, offline) — never a silent half-update.

import { RA_VERSION } from "../../anubis/src/version.ts";
import { BRAND } from "./brand.ts";

export interface UpdateCheck {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  error?: string;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  const pb = b.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export async function checkForUpdate(
  fetchFn: typeof fetch = fetch,
  repo = "zarigata/RA",
): Promise<UpdateCheck> {
  try {
    const res = await fetchFn(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": `RA/${RA_VERSION}` },
    });
    if (res.status === 404) {
      return { current: RA_VERSION, latest: null, updateAvailable: false, error: `no published releases yet — ${BRAND.proseName} updates by git pull (ra update --apply)` };
    }
    if (!res.ok) return { current: RA_VERSION, latest: null, updateAvailable: false, error: `GitHub releases check HTTP ${res.status}` };
    const j = (await res.json()) as { tag_name?: string };
    const latest = (j.tag_name ?? "").replace(/^v/, "") || null;
    return {
      current: RA_VERSION,
      latest,
      updateAvailable: latest !== null && compareVersions(latest, RA_VERSION) > 0,
    };
  } catch (e) {
    return { current: RA_VERSION, latest: null, updateAvailable: false, error: `update check failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export function formatUpdateCheck(c: UpdateCheck): string {
  if (c.error && !c.latest) return `${BRAND.proseName} ${c.current} — ${c.error}\nNext: check your network, or update manually with git pull in the ${BRAND.proseName} clone.`;
  if (c.updateAvailable) return `${BRAND.proseName} ${c.current} → ${c.latest} available.\nNext: ra update --apply (fast-forwards the clone), or git pull in the ${BRAND.proseName} clone.`;
  return `${BRAND.proseName} ${c.current} is up to date${c.latest ? ` (latest release ${c.latest})` : ""}.`;
}
