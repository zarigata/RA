// skills-import.ts — `ra skills import` (P9 queue: skills marketplace/
// import). Local-first: import a skill directory or a lone SKILL.md file
// from disk. URL import is deliberately NOT here (queued in ROADMAP):
// fetching untrusted instructions over the network needs its own design.
//
// Validate-then-install: the full contract (frontmatter, name, sizes,
// file tree) is checked BEFORE anything is written; a malformed or
// hostile source is refused by name with the reason and nothing is
// half-installed. Install is atomic — stage beside the target, rename
// into place; --force swaps the old copy out only after the new one is
// staged. Imported skills are untrusted: scripts/ payloads install
// inert (no exec bit; RA never runs skill scripts) and are labelled
// untrusted in the provenance manifest and every surface that shows it.
//
// PROVISIONAL choices (director may overturn): collision with ANY visible
// skill of the same name (bundled/user/project, or a refused diagnostic)
// requires --force and names what shadows what; default target is the
// user dir ~/.ra/skills, --project installs to <cwd>/.ra/skills; caps
// below; a lone file must carry its name in frontmatter (no parent-dir
// guessing).

import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import {
  discoverSkills, parseSkillFrontmatter, skillBody,
  type SkillDiscoveryOptions,
} from "./skills.ts";
import {
  IMPORT_MANIFEST, sha256Hex,
  type ImportedFileRecord, type SkillImportManifest,
} from "./skills-provenance.ts";

// ponytail: RA_PLUGIN_HOME seam shared with skills.ts — prod callers never set it.
const userHome = () => process.env.RA_PLUGIN_HOME ?? homedir();

export const IMPORT_CAPS = {
  skillMdBytes: 256 * 1024,
  fileBytes: 1024 * 1024,
  totalBytes: 8 * 1024 * 1024,
  fileCount: 64,
  depth: 4,
} as const;

const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;

export type SkillImportErrorKind = "invalid" | "collision" | "usage";

export class SkillImportError extends Error {
  readonly kind: SkillImportErrorKind;
  constructor(kind: SkillImportErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface SkillImportOptions extends SkillDiscoveryOptions {
  /** Project dir for collision discovery + --project target. */
  cwd?: string;
  /** Install to <cwd>/.ra/skills instead of ~/.ra/skills. */
  project?: boolean;
  /** Replace/shadow an existing same-name skill (named in warnings). */
  force?: boolean;
  /** Clock override for tests. */
  now?: () => Date;
}

export interface SkillImportResult {
  name: string;
  installedPath: string;
  source: string;
  sourceKind: "dir" | "file";
  files: string[];
  scripts: string[];
  warnings: string[];
}

interface StagedFile { rel: string; data: Buffer }

function refuse(kind: SkillImportErrorKind, msg: string): never {
  throw new SkillImportError(kind, msg);
}

/** Walk a source dir collecting regular files; hostile shapes refused by name. */
function collectDir(root: string): StagedFile[] {
  const files: StagedFile[] = [];
  let total = 0;
  const walk = (dir: string, relPrefix: string, depth: number): void => {
    if (depth > IMPORT_CAPS.depth) {
      refuse("invalid", `ra skills import: '${relPrefix}' nests deeper than ${IMPORT_CAPS.depth} levels — refusing (nothing installed)`);
    }
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const abs = join(dir, entry.name);
      // Belt and braces: a collected path must stay inside the source root.
      if (!resolve(abs).startsWith(resolve(root) + sep)) {
        refuse("invalid", `ra skills import: '${rel}' escapes the source directory — refusing (nothing installed)`);
      }
      if (entry.isSymbolicLink()) {
        refuse("invalid", `ra skills import: '${rel}' is a symlink — symlinks are refused (they can point outside the skill); copy the real file in, then re-import (nothing installed)`);
      }
      if (entry.isDirectory()) { walk(abs, rel, depth + 1); continue; }
      if (!entry.isFile()) {
        refuse("invalid", `ra skills import: '${rel}' is not a regular file — refusing (nothing installed)`);
      }
      if (rel === IMPORT_MANIFEST) continue; // ours replaces it; noted by caller
      const st = lstatSync(abs);
      const cap = rel === "SKILL.md" ? IMPORT_CAPS.skillMdBytes : IMPORT_CAPS.fileBytes;
      if (st.size > cap) {
        refuse("invalid", `ra skills import: '${rel}' is ${st.size} bytes, over the ${cap}-byte cap — refusing (nothing installed)`);
      }
      total += st.size;
      if (total > IMPORT_CAPS.totalBytes) {
        refuse("invalid", `ra skills import: skill totals over the ${IMPORT_CAPS.totalBytes}-byte cap at '${rel}' — refusing (nothing installed)`);
      }
      files.push({ rel, data: readFileSync(abs) });
      if (files.length > IMPORT_CAPS.fileCount) {
        refuse("invalid", `ra skills import: more than ${IMPORT_CAPS.fileCount} files — refusing (nothing installed)`);
      }
    }
  };
  walk(root, "", 0);
  return files;
}

/** The SKILL.md contract, same rules the loader enforces (skills.ts). */
function validateSkillMd(name: string, raw: string, sourceLabel: string): void {
  if (raw.includes("\0")) {
    refuse("invalid", `ra skills import: ${sourceLabel} contains NUL bytes — binary junk, not a SKILL.md (nothing installed)`);
  }
  const fm = parseSkillFrontmatter(raw);
  if (fm.name && fm.name !== name) {
    refuse("invalid", `ra skills import: frontmatter name '${fm.name}' does not match skill name '${name}' in ${sourceLabel} (nothing installed)`);
  }
  if (!fm.description) {
    refuse("invalid", `ra skills import: skill '${name}' has no description (frontmatter needs a one-line \`description:\`) in ${sourceLabel} (nothing installed)`);
  }
  if (fm.description.length > 1024) {
    refuse("invalid", `ra skills import: skill '${name}' description exceeds 1024 chars (${fm.description.length}) (nothing installed)`);
  }
  if (!skillBody(raw).trim() || !raw.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/, "").trim()) {
    refuse("invalid", `ra skills import: skill '${name}' has no body after the frontmatter in ${sourceLabel} — instructions are the skill (nothing installed)`);
  }
}

function validateName(name: string): void {
  if (!NAME_RE.test(name) || name.length > 64) {
    refuse("invalid", `ra skills import: '${name}' is not a valid skill name (letters, digits, '-' and '_', starting with a letter or digit, max 64 chars) — refusing (nothing installed)`);
  }
}

/**
 * Import one skill. Throws SkillImportError (kind: invalid → the source
 * is malformed/hostile; collision → same-name skill exists, needs
 * --force; usage → bad source argument) with nothing written.
 */
export function importSkill(sourceArg: string, opts: SkillImportOptions = {}): SkillImportResult {
  const cwd = opts.cwd ?? process.cwd();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(sourceArg)) {
    refuse("usage", `ra skills import: URL import is not supported yet (queued in ROADMAP) — download '${sourceArg}' yourself, review it, then import the folder or SKILL.md from disk`);
  }
  const sourceAbs = resolve(cwd, sourceArg);
  let st;
  try {
    st = lstatSync(sourceAbs);
  } catch {
    refuse("usage", `ra skills import: '${sourceArg}' does not exist — give a skill directory or a SKILL.md file`);
  }
  if (st!.isSymbolicLink()) {
    refuse("invalid", `ra skills import: '${sourceArg}' is a symlink — import the real path so provenance names what you reviewed (nothing installed)`);
  }

  const warnings: string[] = [];
  let name: string;
  let sourceKind: "dir" | "file";
  let files: StagedFile[];
  if (st!.isDirectory()) {
    sourceKind = "dir";
    name = basename(sourceAbs);
    validateName(name);
    if (!existsSync(join(sourceAbs, "SKILL.md"))) {
      refuse("invalid", `ra skills import: '${sourceArg}' has no SKILL.md — a skill directory needs one at its root (nothing installed)`);
    }
    if (existsSync(join(sourceAbs, IMPORT_MANIFEST))) {
      warnings.push(`source carried its own ${IMPORT_MANIFEST}; RA's fresh provenance manifest replaces it`);
    }
    files = collectDir(sourceAbs);
    const md = files.find((f) => f.rel === "SKILL.md")!;
    validateSkillMd(name, md.data.toString("utf-8"), `'${sourceArg}/SKILL.md'`);
  } else if (st!.isFile()) {
    sourceKind = "file";
    if (st!.size > IMPORT_CAPS.skillMdBytes) {
      refuse("invalid", `ra skills import: '${sourceArg}' is ${st!.size} bytes, over the ${IMPORT_CAPS.skillMdBytes}-byte SKILL.md cap — refusing (nothing installed)`);
    }
    const data = readFileSync(sourceAbs);
    const raw = data.toString("utf-8");
    const fm = parseSkillFrontmatter(raw);
    if (!fm.name) {
      refuse("invalid", `ra skills import: '${sourceArg}' has no frontmatter \`name:\` — a lone file must name itself (or import its containing directory) (nothing installed)`);
    }
    name = fm.name!;
    validateName(name);
    validateSkillMd(name, raw, `'${sourceArg}'`);
    files = [{ rel: "SKILL.md", data }];
  } else {
    refuse("invalid", `ra skills import: '${sourceArg}' is neither a directory nor a regular file (nothing installed)`);
  }

  // Collision: never silently shadow. Any visible same-name skill (or a
  // refused diagnostic claiming the name) needs explicit --force.
  const targetParent = opts.project
    ? join(cwd, ".ra", "skills")
    : join(opts.home ?? userHome(), ".ra", "skills");
  const targetDir = join(targetParent, name!);
  const { skills, diagnostics } = discoverSkills(cwd, opts);
  const existing = skills.find((s) => s.name === name);
  const refusedExisting = diagnostics.find((d) => d.name === name);
  const targetExists = existsSync(targetDir);
  if (!opts.force && (existing || refusedExisting || targetExists)) {
    const what = existing
      ? `a ${existing.source} skill '${name}' already exists (${existing.path})`
      : refusedExisting
        ? `a refused ${refusedExisting.source} skill '${name}' claims the name (${refusedExisting.path}: ${refusedExisting.problem})`
        : `'${targetDir}' already exists`;
    refuse("collision", `ra skills import: ${what} — importing would shadow or replace it. Re-run with --force if that is what you mean (nothing installed)`);
  }
  if (existing) {
    const installedSource = opts.project ? "project" : "user";
    warnings.push(
      existing.path === join(targetDir, "SKILL.md")
        ? `replaced the existing ${existing.source} skill '${name}' (${existing.path})`
        : `the imported ${installedSource} skill '${name}' ${installedSource === "project" || existing.source === "bundled" ? "shadows" : "is shadowed by"} the ${existing.source} skill at ${existing.path} (precedence: project > user > bundled)`,
    );
  } else if (refusedExisting) {
    warnings.push(`a refused ${refusedExisting.source} skill '${name}' still claims the name (${refusedExisting.path}) — fix or remove it or the import stays unreachable`);
  }

  const scripts = files!.filter((f) => f.rel.startsWith("scripts/")).map((f) => f.rel);
  if (scripts.length) {
    warnings.push(`carries ${scripts.length} script(s) (${scripts.join(", ")}) — installed inert without exec permission; RA never runs skill scripts. Review before running anything yourself`);
  }

  // Atomic install: stage beside the target, rename into place. On
  // --force the old copy is renamed aside first and removed only after
  // the new one lands; any failure restores it and cleans the stage.
  mkdirSync(targetParent, { recursive: true });
  const stamp = `${process.pid}-${Date.now().toString(36)}`;
  const stageDir = join(targetParent, `.ra-import-stage-${name}-${stamp}`);
  const asideDir = join(targetParent, `.ra-import-old-${name}-${stamp}`);
  const records: ImportedFileRecord[] = [];
  try {
    for (const f of files!) {
      const dest = join(stageDir, ...f.rel.split("/"));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, f.data);
      chmodSync(dest, 0o644); // inert: imported payloads never land executable
      records.push({ path: f.rel, sha256: sha256Hex(f.data), bytes: f.data.length });
    }
    const manifest: SkillImportManifest = {
      kind: "ra-skill-import",
      version: 1,
      name: name!,
      source: sourceArg,
      sourceKind: sourceKind!,
      importedAt: (opts.now?.() ?? new Date()).toISOString(),
      untrusted: true,
      scripts,
      files: records,
    };
    writeFileSync(join(stageDir, IMPORT_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
    if (targetExists) renameSync(targetDir, asideDir);
    try {
      renameSync(stageDir, targetDir);
    } catch (e) {
      if (targetExists && existsSync(asideDir)) renameSync(asideDir, targetDir); // restore
      throw e;
    }
    if (targetExists) rmSync(asideDir, { recursive: true, force: true });
  } catch (e) {
    rmSync(stageDir, { recursive: true, force: true });
    if (e instanceof SkillImportError) throw e;
    refuse("invalid", `ra skills import: install of '${name}' failed (${e instanceof Error ? e.message : String(e)}) — nothing half-installed`);
  }

  return {
    name: name!,
    installedPath: join(targetDir, "SKILL.md"),
    source: sourceArg,
    sourceKind: sourceKind!,
    files: files!.map((f) => f.rel),
    scripts,
    warnings,
  };
}
