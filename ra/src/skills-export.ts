// skills-export.ts — `ra skills export <name> <dest-dir>` (portable-
// context conformance, ROADMAP 2026-12-10): write a visible RA skill
// out as the portable folder shape `<dest>/<name>/SKILL.md` (+ support
// files) that Claude Code / Codex / agentskills.io consumers read.
//
// Same honesty rule as import (skills-portable.ts): portable fields
// kept verbatim, RA-native/unknown fields dropped BY NAME in the
// report, RA's import-provenance manifest excluded by name, body
// byte-preserved, the original skill never touched (read-only).
// Collision refuses without --force; install is stage-then-rename
// like import; support files land inert (0644), symlinks refused.

import {
  chmodSync, existsSync, lstatSync, mkdirSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import {
  discoverSkills, SKILL_MD_MAX_BYTES, type SkillDiscoveryOptions,
} from "./skills.ts";
import { IMPORT_MANIFEST } from "./skills-provenance.ts";
import { readFileBounded, readTextFileBounded } from "./server/bounded-json.ts";
import { readDirEntriesOrRefuse } from "./server/bounded-dir.ts";
import {
  droppedFieldsNote, portableExportSkillMd, type DroppedField,
} from "./skills-portable.ts";

export const EXPORT_CAPS = {
  fileBytes: 1024 * 1024,
  totalBytes: 8 * 1024 * 1024,
  fileCount: 64,
  depth: 4,
  // W1-m residual PROVISIONAL: streaming per-directory refusal cap.
  dirEntries: 512,
} as const;

const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;

export type SkillExportErrorKind = "invalid" | "collision" | "usage";

export class SkillExportError extends Error {
  readonly kind: SkillExportErrorKind;
  constructor(kind: SkillExportErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface SkillExportOptions extends SkillDiscoveryOptions {
  /** Project dir for skill discovery. */
  cwd?: string;
  /** Replace an existing `<dest>/<name>` folder. */
  force?: boolean;
}

export interface SkillExportResult {
  name: string;
  source: string;
  sourcePath: string;
  exportedPath: string;
  files: string[];
  droppedFields: DroppedField[];
  /** Files not carried, each named (provenance manifest). */
  excludedFiles: string[];
  warnings: string[];
}

function refuse(kind: SkillExportErrorKind, msg: string): never {
  throw new SkillExportError(kind, msg);
}

interface StagedFile { rel: string; data: Buffer }

/** Collect support files under the skill dir; hostile shapes refused by name. */
function collectSupport(root: string): { files: StagedFile[]; excluded: string[] } {
  const files: StagedFile[] = [];
  const excluded: string[] = [];
  let total = 0;
  const walk = (dir: string, relPrefix: string, depth: number): void => {
    if (depth > EXPORT_CAPS.depth) {
      refuse("invalid", `ra skills export: '${relPrefix}' nests deeper than ${EXPORT_CAPS.depth} levels — refusing (nothing exported)`);
    }
    const entries = readDirEntriesOrRefuse(dir, EXPORT_CAPS.dirEntries, () =>
      new SkillExportError("invalid", `ra skills export: '${relPrefix || "."}' has more than ${EXPORT_CAPS.dirEntries} entries in one directory — refusing (nothing exported)`));
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = join(dir, entry.name);
      if (!resolve(abs).startsWith(resolve(root) + sep)) {
        refuse("invalid", `ra skills export: '${rel}' escapes the skill directory — refusing (nothing exported)`);
      }
      if (entry.isSymbolicLink()) {
        refuse("invalid", `ra skills export: '${rel}' is a symlink — symlinks are refused (they can point outside the skill); copy the real file in, then re-export (nothing exported)`);
      }
      if (entry.isDirectory()) { walk(abs, rel, depth + 1); continue; }
      if (!entry.isFile()) {
        refuse("invalid", `ra skills export: '${rel}' is not a regular file — refusing (nothing exported)`);
      }
      if (rel === IMPORT_MANIFEST) { excluded.push(rel); continue; }
      if (rel === "SKILL.md") continue; // rewritten portable, added by caller
      const st = lstatSync(abs);
      if (st.size > EXPORT_CAPS.fileBytes) {
        refuse("invalid", `ra skills export: '${rel}' is ${st.size} bytes, over the ${EXPORT_CAPS.fileBytes}-byte cap — refusing (nothing exported)`);
      }
      total += st.size;
      if (total > EXPORT_CAPS.totalBytes) {
        refuse("invalid", `ra skills export: support files total over the ${EXPORT_CAPS.totalBytes}-byte cap at '${rel}' — refusing (nothing exported)`);
      }
      // fd-capped read (W1-m): stat-cap then readFileSync loaded a
      // file that grew / lied about size whole past the cap first.
      const read = readFileBounded(abs, EXPORT_CAPS.fileBytes);
      if (!read.ok)
        refuse("invalid", read.reason === "too_large"
          ? `ra skills export: '${rel}' is ${read.size} bytes, over the ${EXPORT_CAPS.fileBytes}-byte cap — refusing (nothing exported)`
          : `ra skills export: '${rel}' could not be read (${read.reason}) — refusing (nothing exported)`);
      total += read.bytes - st.size;
      if (total > EXPORT_CAPS.totalBytes) {
        refuse("invalid", `ra skills export: support files total over the ${EXPORT_CAPS.totalBytes}-byte cap at '${rel}' — refusing (nothing exported)`);
      }
      files.push({ rel, data: read.buf });
      if (files.length > EXPORT_CAPS.fileCount) {
        refuse("invalid", `ra skills export: more than ${EXPORT_CAPS.fileCount} support files — refusing (nothing exported)`);
      }
    }
  };
  walk(root, "", 0);
  return { files, excluded };
}

/**
 * Export one visible skill to `<destDir>/<name>/` in portable shape.
 * Throws SkillExportError (usage: unknown/bad name or dest;
 * collision: target exists without --force; invalid: hostile or
 * oversized support tree) with nothing written.
 */
export function exportSkill(name: string, destDir: string, opts: SkillExportOptions = {}): SkillExportResult {
  const cwd = opts.cwd ?? process.cwd();
  if (!NAME_RE.test(name) || name.length > 64) {
    refuse("usage", `ra skills export: '${name}' is not a valid skill name (letters, digits, '-' and '_', max 64 chars) — refusing (nothing exported)`);
  }
  if (!destDir.trim()) {
    refuse("usage", "ra skills export: give a destination directory — the skill lands in <dest>/<name>/");
  }
  const { skills, diagnostics } = discoverSkills(cwd, opts);
  const entry = skills.find((s) => s.name === name);
  if (!entry) {
    const refused = diagnostics.find((d) => d.name === name);
    if (refused) {
      refuse("invalid", `ra skills export: skill '${name}' is refused (${refused.problem}, ${refused.path}) — fix the file, then re-export (nothing exported)`);
    }
    refuse("usage", `ra skills export: unknown skill '${name}'. Known: ${skills.map((s) => s.name).join(", ") || "(none)"} — try: ra skills list`);
  }
  const destAbs = resolve(cwd, destDir);
  if (existsSync(destAbs) && !lstatSync(destAbs).isDirectory()) {
    refuse("usage", `ra skills export: '${destDir}' exists and is not a directory — give a destination directory (nothing exported)`);
  }
  const targetDir = join(destAbs, name);
  // Belt and braces: the target must stay inside the destination.
  if (!resolve(targetDir).startsWith(destAbs + sep)) {
    refuse("usage", `ra skills export: '${name}' would land outside '${destDir}' — refusing (nothing exported)`);
  }
  const skillDir = dirname(entry!.path);
  if (resolve(targetDir) === resolve(skillDir)) {
    refuse("collision", `ra skills export: '${targetDir}' is the skill's own directory — export somewhere else (nothing exported)`);
  }
  const targetExists = existsSync(targetDir);
  if (targetExists && !opts.force) {
    refuse("collision", `ra skills export: '${targetDir}' already exists — exporting would replace it. Re-run with --force if that is what you mean (nothing exported)`);
  }

  const boundedMd = readTextFileBounded(entry!.path, SKILL_MD_MAX_BYTES);
  if (!boundedMd.ok) {
    refuse("invalid", `ra skills export: SKILL.md at ${entry!.path} is ${boundedMd.reason === "too_large" ? `${boundedMd.size} bytes, over the ${SKILL_MD_MAX_BYTES}-byte cap` : "not a readable regular file"} — refusing (nothing exported)`);
  }
  const raw = boundedMd!.text;
  const portable = portableExportSkillMd(raw, name);
  const { files: support, excluded } = collectSupport(skillDir);
  const files: StagedFile[] = [
    { rel: "SKILL.md", data: Buffer.from(portable.text, "utf-8") },
    ...support,
  ];
  const warnings: string[] = [];
  const note = droppedFieldsNote(portable.droppedFields, "dropped on export");
  if (note) warnings.push(note);
  if (portable.nameSynthesized) {
    warnings.push(`frontmatter had no name: — synthesized 'name: ${name}' from the folder (portable shape requires it)`);
  }
  if (excluded.length) {
    warnings.push(`not carried (RA-local provenance, meaningless elsewhere): ${excluded.join(", ")}`);
  }
  const scripts = support.filter((f) => f.rel.startsWith("scripts/")).map((f) => f.rel);
  if (scripts.length) {
    warnings.push(`carries ${scripts.length} script(s) (${scripts.join(", ")}) — exported inert without exec permission`);
  }
  if (targetExists) warnings.push(`replaced the existing folder at ${targetDir}`);

  // Atomic stage-then-rename beside the target, mirroring import.
  mkdirSync(destAbs, { recursive: true });
  const stamp = `${process.pid}-${Date.now().toString(36)}`;
  const stageDir = join(destAbs, `.ra-export-stage-${name}-${stamp}`);
  const asideDir = join(destAbs, `.ra-export-old-${name}-${stamp}`);
  try {
    for (const f of files) {
      const dest = join(stageDir, ...f.rel.split("/"));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, f.data);
      chmodSync(dest, 0o644);
    }
    if (targetExists) renameSync(targetDir, asideDir);
    try {
      renameSync(stageDir, targetDir);
    } catch (e) {
      if (targetExists && existsSync(asideDir)) renameSync(asideDir, targetDir);
      throw e;
    }
    if (targetExists) rmSync(asideDir, { recursive: true, force: true });
  } catch (e) {
    rmSync(stageDir, { recursive: true, force: true });
    if (e instanceof SkillExportError) throw e;
    refuse("invalid", `ra skills export: export of '${name}' failed (${e instanceof Error ? e.message : String(e)}) — nothing half-exported`);
  }

  return {
    name,
    source: entry!.source,
    sourcePath: entry!.path,
    exportedPath: join(targetDir, "SKILL.md"),
    files: files.map((f) => f.rel),
    droppedFields: portable.droppedFields,
    excludedFiles: excluded,
    warnings,
  };
}
