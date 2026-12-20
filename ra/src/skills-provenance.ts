// skills-provenance.ts — import provenance for native skills (P9 queue:
// skills marketplace/import). When `ra skills import` installs a skill it
// leaves a manifest (`.ra-import.json`) beside SKILL.md recording where the
// skill came from, when, and a sha256 of every installed file. Discovery
// reads it back so CLI/Board can show provenance in plain words and flag
// files changed after import (tamper-evident, not tamper-proof: the
// manifest itself is a local file the user owns). Imported skills are
// UNTRUSTED by definition — RA never executes skill scripts (the loader
// reads only SKILL.md), and import strips exec bits; the label exists so
// no surface ever presents imported code as RA-vouched.

import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { readFileBounded, readJsonFileBounded } from "./server/bounded-json.ts";
import { readDirEntriesBounded } from "./server/bounded-dir.ts";

/** W1-m residual (2026-12-20), PROVISIONAL caps: manifest (import
 * writes <=64 file records) and per-file hash verification (import
 * caps files at 1 MiB / total 8 MiB). Oversize manifest reads as
 * absent (same as invalid); a listed file whose size differs from
 * the record is tampered without being read at all. */
export const IMPORT_MANIFEST_MAX_BYTES = 1024 * 1024;
export const PROVENANCE_VERIFY_MAX_BYTES = 8 * 1024 * 1024;
/** W1-m residual PROVISIONAL: scripts/ tamper scan streaming cap;
 *  past it the scan flags unverifiable instead of a silent subset. */
export const PROVENANCE_SCRIPTS_MAX_ENTRIES = 4096;
import { join } from "node:path";

export const IMPORT_MANIFEST = ".ra-import.json";

export interface ImportedFileRecord {
  /** Path relative to the skill dir, forward slashes. */
  path: string;
  sha256: string;
  bytes: number;
}

export interface SkillImportManifest {
  kind: "ra-skill-import";
  version: 1;
  name: string;
  /**
   * Source as the user gave it: path as typed for local import; for URL
   * import the URL with query string and fragment redacted (signed URLs
   * carry secrets — they never enter provenance).
   */
  source: string;
  sourceKind: "dir" | "file" | "url" | "paste";
  /** URL import only: final URL after redirects, query/fragment redacted. */
  finalUrl?: string;
  importedAt: string;
  untrusted: true;
  /** Relative paths under scripts/ (installed inert, never run by RA). */
  scripts: string[];
  /** Foreign frontmatter fields dropped by name on import (portable-context). */
  droppedFields?: Array<{ field: string; reason: string }>;
  /** Board edit annotation (2026-12-15): an edited import is
   *  user-modified. Recorded file hashes are deliberately NOT
   *  refreshed on edit, so the changed-since-import flag stays. */
  editedAt?: string;
  editedBy?: string;
  editCount?: number;
  files: ImportedFileRecord[];
}

/** Provenance summary attached to a registry entry (skills.ts). */
export interface SkillProvenance {
  source: string;
  /** URL import only: final URL after redirects (redacted). */
  finalUrl?: string;
  importedAt: string;
  untrusted: true;
  scripts: string[];
  /** Files changed/missing since import, plus scripts added after import. */
  tampered: string[];
  /** When the user last edited this imported skill on the Board. */
  editedAt?: string;
}

export function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Read + shape-check a manifest; null when absent or not ours. Never throws. */
export function readImportManifest(skillDir: string): SkillImportManifest | null {
  try {
    const bounded = readJsonFileBounded(join(skillDir, IMPORT_MANIFEST), IMPORT_MANIFEST_MAX_BYTES);
    if (!bounded.ok) return null;
    const m = bounded.value as Partial<SkillImportManifest>;
    if (m.kind !== "ra-skill-import" || m.version !== 1) return null;
    if (typeof m.name !== "string" || typeof m.source !== "string" || typeof m.importedAt !== "string") return null;
    if (m.finalUrl !== undefined && typeof m.finalUrl !== "string") return null;
    if (!Array.isArray(m.files) || !Array.isArray(m.scripts)) return null;
    return m as SkillImportManifest;
  } catch {
    return null;
  }
}

/**
 * Provenance for one skill dir, or undefined when it was not imported
 * (bundled/hand-written skills carry no manifest — shown as their source,
 * never dressed up as imported). Hash check is over manifest-listed files
 * only; a scripts/ file that appeared after import is flagged too, since
 * that is exactly the payload a reviewer would want named.
 */
export function skillProvenance(skillDir: string): SkillProvenance | undefined {
  const m = readImportManifest(skillDir);
  if (!m) return undefined;
  const tampered: string[] = [];
  for (const f of m.files) {
    const p = join(skillDir, ...f.path.split("/"));
    let size: number;
    try {
      const st = statSync(p);
      if (!st.isFile()) { tampered.push(`${f.path} (unreadable since import)`); continue; }
      size = st.size;
    } catch {
      tampered.push(`${f.path} (missing since import)`);
      continue;
    }
    if (size !== f.bytes) { tampered.push(`${f.path} (changed since import)`); continue; }
    if (size > PROVENANCE_VERIFY_MAX_BYTES) { tampered.push(`${f.path} (too large to verify since import)`); continue; }
    const bounded = readFileBounded(p, PROVENANCE_VERIFY_MAX_BYTES);
    if (!bounded.ok) tampered.push(`${f.path} (unreadable since import)`);
    else if (sha256Hex(bounded.buf) !== f.sha256) tampered.push(`${f.path} (changed since import)`);
  }
  const known = new Set(m.files.map((f) => f.path));
  try {
    const scan = readDirEntriesBounded(join(skillDir, "scripts"), PROVENANCE_SCRIPTS_MAX_ENTRIES);
    for (const entry of scan.entries) {
      const rel = `scripts/${entry.name}`;
      if (entry.isFile() && !known.has(rel)) tampered.push(`${rel} (added after import)`);
    }
    if (scan.truncated) tampered.push(`scripts/ (more than ${PROVENANCE_SCRIPTS_MAX_ENTRIES} entries — too many to verify since import)`);
  } catch { /* no scripts dir: nothing added */ }
  return {
    source: m.source,
    ...(m.finalUrl ? { finalUrl: m.finalUrl } : {}),
    importedAt: m.importedAt,
    untrusted: true,
    scripts: m.scripts,
    tampered,
    ...(typeof m.editedAt === "string" ? { editedAt: m.editedAt } : {}),
  };
}
