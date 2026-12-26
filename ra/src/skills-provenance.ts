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
import { lstatSync } from "node:fs";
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

/** Supply-chain audit (2026-12-25): manifest entries are untrusted
 * input too — a hand-planted .ra-import.json listed "../../secret.md"
 * and the tamper check stat/read outside the skill dir, and unbounded
 * files/scripts/source echoed whole to every surface. Entries are
 * validated before any path is touched; invalid ones are flagged as
 * tampered (never silently dropped, which would dress the skill up
 * as verified) and never read. PROVISIONAL caps mirror import caps
 * (<=64 files, <=1 MiB/file) with headroom. */
export const PROVENANCE_MAX_FILES = 128;
export const PROVENANCE_MAX_SCRIPTS = 128;
const PROVENANCE_TEXT_MAX = 4096;
function validManifestRelPath(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= 512 &&
    !/[\u0000-\u001f\u007f]/.test(v) && !v.includes("\\") && !v.startsWith("/") &&
    !/^[A-Za-z]:/.test(v) &&
    v.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}
function validFileRecord(v: unknown): v is ImportedFileRecord {
  if (!v || typeof v !== "object") return false;
  const f = v as Record<string, unknown>;
  return validManifestRelPath(f.path) &&
    typeof f.sha256 === "string" && /^[0-9a-f]{64}$/i.test(f.sha256) &&
    // No upper bound on bytes: a recorded size over the verify cap is a
    // well-formed entry whose file classifies "too large to verify"
    // downstream (stat only, never hash-read), not an invalid entry.
    (f.bytes === undefined || (typeof f.bytes === "number" && Number.isInteger(f.bytes) &&
    f.bytes >= 0));
}

/** Skills provenance audit (2026-12-26, SEP-2640/Qwen installed-path
 *  warning): manifest text is attacker-controlled when a repo ships a
 *  forged .ra-import.json. Control chars in source/finalUrl/dates are
 *  flattened (never a reason to drop the manifest — dropping it would
 *  dress the skill up as non-imported) so no surface, above all the
 *  model-facing trust frame, can be line-injected by provenance. */
function flatProvenanceText(v: string): string {
  return v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Read + shape-check a manifest; null when absent or not ours. Never throws. */
export function readImportManifest(skillDir: string): SkillImportManifest | null {
  try {
    const bounded = readJsonFileBounded(join(skillDir, IMPORT_MANIFEST), IMPORT_MANIFEST_MAX_BYTES);
    if (!bounded.ok) return null;
    const m = bounded.value as Partial<SkillImportManifest>;
    if (m.kind !== "ra-skill-import" || m.version !== 1) return null;
    if (typeof m.name !== "string" || m.name.length > 256 ||
        typeof m.source !== "string" || m.source.length > PROVENANCE_TEXT_MAX ||
        typeof m.importedAt !== "string" || m.importedAt.length > 128) return null;
    if (m.finalUrl !== undefined && (typeof m.finalUrl !== "string" || m.finalUrl.length > PROVENANCE_TEXT_MAX)) return null;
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
  if (m.files.length > PROVENANCE_MAX_FILES)
    tampered.push(`.ra-import.json (lists ${m.files.length} files, over the ${PROVENANCE_MAX_FILES} verification cap — unverifiable since import)`);
  for (const f of m.files.slice(0, PROVENANCE_MAX_FILES)) {
    if (!validFileRecord(f)) {
      const shown = f && typeof f === "object" && typeof (f as {path?:unknown}).path === "string"
        ? flatProvenanceText(String((f as {path:string}).path)).slice(0, 128) || "(entry)" : "(entry)";
      tampered.push(`${shown} (invalid manifest entry — not verified, never read outside the skill)`);
      continue;
    }
    const p = join(skillDir, ...f.path.split("/"));
    let size: number;
    try {
      // Installed-path audit (2026-12-26): import never installs
      // symlinks, so any symlinked component means the recorded file
      // now resolves outside the skill dir — flag it and never read
      // through it (a matching outside hash must not verify clean).
      let cur = skillDir;
      let linked = false;
      let st: ReturnType<typeof lstatSync> | undefined;
      for (const seg of f.path.split("/")) {
        cur = join(cur, seg);
        st = lstatSync(cur);
        if (st.isSymbolicLink()) { linked = true; break; }
      }
      if (linked) { tampered.push(`${f.path} (symlink since import — not verified, never read outside the skill)`); continue; }
      if (!st!.isFile()) { tampered.push(`${f.path} (unreadable since import)`); continue; }
      size = st!.size;
    } catch {
      tampered.push(`${f.path} (missing since import)`);
      continue;
    }
    if (f.bytes !== undefined && size !== f.bytes) { tampered.push(`${f.path} (changed since import)`); continue; }
    if (size > PROVENANCE_VERIFY_MAX_BYTES) { tampered.push(`${f.path} (too large to verify since import)`); continue; }
    const bounded = readFileBounded(p, PROVENANCE_VERIFY_MAX_BYTES);
    if (!bounded.ok) tampered.push(`${f.path} (unreadable since import)`);
    else if (sha256Hex(bounded.buf) !== f.sha256) tampered.push(`${f.path} (changed since import)`);
  }
  const known = new Set(m.files.filter(validFileRecord).map((f) => f.path));
  try {
    // A symlinked scripts/ would list an outside directory's names
    // into provenance; flag it instead of scanning through it.
    if (lstatSync(join(skillDir, "scripts")).isSymbolicLink()) {
      tampered.push("scripts/ (symlink since import — not scanned, never read outside the skill)");
      throw new Error("scripts symlink");
    }
    const scan = readDirEntriesBounded(join(skillDir, "scripts"), PROVENANCE_SCRIPTS_MAX_ENTRIES);
    for (const entry of scan.entries) {
      const rel = `scripts/${entry.name}`;
      if ((entry.isFile() || entry.isSymbolicLink()) && !known.has(rel)) tampered.push(`${rel} (added after import)`);
    }
    if (scan.truncated) tampered.push(`scripts/ (more than ${PROVENANCE_SCRIPTS_MAX_ENTRIES} entries — too many to verify since import)`);
  } catch { /* no scripts dir: nothing added */ }
  return {
    source: flatProvenanceText(m.source),
    ...(m.finalUrl ? { finalUrl: flatProvenanceText(m.finalUrl) } : {}),
    importedAt: flatProvenanceText(m.importedAt),
    untrusted: true,
    scripts: m.scripts.filter((x): x is string => validManifestRelPath(x)).slice(0, PROVENANCE_MAX_SCRIPTS),
    tampered,
    ...(typeof m.editedAt === "string" ? { editedAt: flatProvenanceText(m.editedAt).slice(0, 128) } : {}),
  };
}
