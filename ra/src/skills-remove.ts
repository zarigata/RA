// skills-remove.ts — skill removal (P9 queue, completing the import
// story). One contract shared by the CLI (`ra skills remove`) and the
// Board remove preview; neither surface gets a weaker second path.
//
// Safety shape:
//   - The requested name is NEVER treated as a path. Every skill folder
//     discovery can see is enumerated and the name must match a folder
//     name exactly (transcript.ts pattern) — `../`, absolute paths and
//     backslash tricks simply match nothing and are refused by name.
//   - Only RA-owned folders are deletable: ~/.ra/skills (user) and
//     <project>/.ra/skills (project). Bundled skills are refused by
//     name; compat folders (~/.agents, ~/.claude, ~/.codex, ~/.cursor,
//     project .agents) are refused by name with their path — RA does
//     not delete from other tools' folders (PROVISIONAL, 2026-12-13).
//   - A symlinked skill folder (or symlinked SKILL.md) is refused by
//     name and never followed; nested symlinks are inventoried as
//     links, never chased.
//   - The plan names every other copy of the skill: copies above the
//     target (hiding it) and below it (revealed when the visible copy
//     is removed — stated before confirm, never a surprise).
//   - Provenance (imported from where/when, tamper flags) and real
//     usage counts ride the plan so removal is informed. Usage
//     telemetry history is KEPT and labelled, never deleted with the
//     skill: real counts stay real.
//   - Execution re-plans and re-checks the content identity (inventory
//     hash of every file/link in the folder); anything changed since
//     the plan removes nothing. Exactly the one skill folder is
//     deleted — siblings, parents and telemetry are untouched.
//   - Malformed (refused-by-discovery) RA-owned folders ARE removable:
//     cleaning up a broken skill is the point. The plan says it is
//     broken and why.

import { existsSync, lstatSync, rmSync, type Dirent } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  parseSkillFrontmatter,
  SKILL_MD_MAX_BYTES,
  skillDirs,
  type SkillDiscoveryOptions,
  type SkillSource,
} from "./skills.ts";
import { sha256Hex, skillProvenance, type SkillProvenance } from "./skills-provenance.ts";
import { readFileBounded, readTextFileBounded } from "./server/bounded-json.ts";
import { readDirEntriesOrRefuse, scanDirBounded } from "./server/bounded-dir.ts";
import { skillUsageCounts, type SkillUsageCount } from "./skills-usage.ts";

export type SkillRemoveOrigin = "user" | "project";

export type SkillRemoveErrorKind =
  | "usage" // empty/huge/hostile-shaped name, bad origin
  | "not-found" // no copy matches the name exactly
  | "bundled" // built into RA
  | "compat" // another tool's folder — RA never deletes there
  | "symlink" // symlinked skill folder / SKILL.md, never followed
  | "too-large" // inventory caps exceeded — delete by hand
  | "changed" // content changed between plan and execute
  | "declined"; // user said no / no confirmation available

export class SkillRemoveError extends Error {
  readonly kind: SkillRemoveErrorKind;
  constructor(kind: SkillRemoveErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

/** Inventory caps: a skill folder past these is deleted by hand. */
export const REMOVE_CAPS = {
  files: 2_000, bytes: 256 * 1024 * 1024, nameChars: 256,
  // W1-m residual PROVISIONAL: streaming per-directory caps — one
  // huge directory refuses by name instead of materialising whole
  // before the file cap / exact-name match could fire.
  dirEntries: 2_000, sourceDirEntries: 4_096,
} as const;

/** One copy of a skill name found during enumeration. */
export interface SkillCopy {
  source: SkillSource;
  /** The skill folder itself. */
  dir: string;
  /** <dir>/SKILL.md */
  path: string;
  /** True when RA owns the folder (.ra/skills) and may delete it. */
  owned: boolean;
  /** Folder (or SKILL.md) is a symlink — refused, never followed. */
  symlink: boolean;
  /** Description when SKILL.md parses; absent for broken copies. */
  description?: string;
  /** Why discovery refuses this copy, when it does. */
  problem?: string;
  /** Import provenance when installed via import (untrusted). */
  imported?: SkillProvenance;
  /** Compat folder name when in another tool's dir (see skills.ts). */
  compat?: string;
}

export interface SkillRemovalPlan {
  name: string;
  origin: SkillRemoveOrigin;
  /** The copy that would be deleted. */
  target: SkillCopy;
  /** True when the target is the copy RA currently uses. */
  visible: boolean;
  /** Copies above the target in precedence (hiding it), nearest first. */
  hiddenBy: SkillCopy[];
  /** Copies below the target; the first is revealed if target is visible. */
  underneath: SkillCopy[];
  /** The copy RA would use after removal, or null (name goes away). */
  revealed: SkillCopy | null;
  /** sha256 of the target SKILL.md bytes. */
  skillMdSha256: string;
  /** Content identity: hash of the full folder inventory. */
  identity: string;
  fileCount: number;
  totalBytes: number;
  /** Real usage counts (kept after removal); null = never used. */
  usage: SkillUsageCount | null;
}

export interface SkillRemovalResult {
  name: string;
  origin: SkillRemoveOrigin;
  removedDir: string;
  /** True when the removed copy was the one RA was using. */
  wasVisible: boolean;
  removedPath: string;
  fileCount: number;
  totalBytes: number;
  /** Copy now visible under the name, or null. */
  revealed: { source: SkillSource; dir: string; path: string; description?: string; compat?: string } | null;
  /** Usage history kept (labelled, never deleted). */
  usageKept: SkillUsageCount | null;
}

export interface SkillRemoveOptions extends SkillDiscoveryOptions {
  cwd?: string;
  /** Which copy to remove; default: the visible copy's origin when
   *  removable, else user (mirrors import's default target). */
  origin?: SkillRemoveOrigin;
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;

function isOwnedDir(skillsDir: string): boolean {
  return basename(skillsDir) === "skills" && basename(dirname(skillsDir)) === ".ra";
}

/**
 * Enumerate every copy of `name` across all source dirs, precedence
 * order. The name is only ever compared against folder names from
 * readdir — it is never joined into a path.
 */
export function enumerateSkillCopies(name: string, cwd: string, opts: SkillDiscoveryOptions = {}): SkillCopy[] {
  const copies: SkillCopy[] = [];
  for (const { source, dir, compat } of skillDirs(cwd, opts)) {
    // Stream looking for the exact name only (unique per directory,
    // so stopping at the match is complete). Past the cap with no
    // match, absence cannot be claimed — refuse by name rather than
    // present a subset scan as "no such copy" (hidden/revealed
    // copies ride this enumeration).
    let match: Dirent | undefined;
    let scan;
    try {
      scan = scanDirBounded(dir, REMOVE_CAPS.sourceDirEntries, (entryName, entry) => {
        if (entryName === name) { match = entry; return false; }
      });
    } catch {
      continue; // missing/unreadable source dir: not an error
    }
    if (!match && scan.truncated) {
      throw new SkillRemoveError(
        "too-large",
        `ra skills remove: skills folder ${dir} has more than ${REMOVE_CAPS.sourceDirEntries} entries — too many to check completely for '${name}'; trim that folder or delete by hand (nothing removed)`,
      );
    }
    for (const entry of match ? [match] : []) {
      const skillDir = join(dir, entry.name);
      const path = join(skillDir, "SKILL.md");
      if (entry.isSymbolicLink()) {
        copies.push({ source, dir: skillDir, path, owned: isOwnedDir(dir), symlink: true, ...(compat ? { compat } : {}) });
        continue;
      }
      if (!entry.isDirectory()) continue; // a file named like a skill is not a skill
      let mdStat;
      try {
        mdStat = lstatSync(path);
      } catch {
        continue; // folder without SKILL.md is not a skill
      }
      if (mdStat.isSymbolicLink()) {
        copies.push({ source, dir: skillDir, path, owned: isOwnedDir(dir), symlink: true, ...(compat ? { compat } : {}) });
        continue;
      }
      if (!mdStat.isFile()) continue;
      const copy: SkillCopy = { source, dir: skillDir, path, owned: isOwnedDir(dir), symlink: false, ...(compat ? { compat } : {}) };
      if (!NAME_RE.test(name)) {
        copy.problem = `skill name '${name}' is not a valid skill name (letters, digits, '-' and '_', starting with a letter or digit)`;
      } else {
        const bounded = readTextFileBounded(path, SKILL_MD_MAX_BYTES);
        if (!bounded.ok) {
          copy.problem = bounded.reason === "too_large" ? `SKILL.md is ${bounded.size} bytes, over the ${SKILL_MD_MAX_BYTES}-byte cap` : "unreadable (not a readable regular file)";
        } else {
          const fm = parseSkillFrontmatter(bounded.text);
          if (fm.name && fm.name !== name) copy.problem = `frontmatter name '${fm.name}' does not match folder name '${name}'`;
          else if (!fm.description) copy.problem = "description missing (frontmatter needs a one-line `description:`)";
          else copy.description = fm.description;
        }
      }
      const imported = skillProvenance(skillDir);
      if (imported) copy.imported = imported;
      copies.push(copy);
    }
  }
  return copies;
}

interface Inventory {
  identity: string;
  skillMdSha256: string;
  fileCount: number;
  totalBytes: number;
}

/**
 * Hash the whole folder without following symlinks. Caps keep a
 * hostile/huge folder from turning removal into an unbounded walk —
 * past the caps the refusal names them and nothing is deleted.
 */
function inventory(skillDir: string, name: string): Inventory {
  const rows: string[] = [];
  let fileCount = 0;
  let totalBytes = 0;
  let skillMdSha256 = "";
  const walk = (dir: string, rel: string): void => {
    const entries = readDirEntriesOrRefuse(dir, REMOVE_CAPS.dirEntries, () =>
      new SkillRemoveError(
        "too-large",
        `ra skills remove: skill '${name}' folder ${skillDir} is too large to remove safely here (over ${REMOVE_CAPS.files} files or ${REMOVE_CAPS.bytes} bytes) — delete that one folder by hand if you mean it (nothing removed)`,
      )).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const child = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        rows.push(`link ${childRel}`);
        fileCount++;
      } else if (entry.isDirectory()) {
        rows.push(`dir ${childRel}`);
        walk(child, childRel);
      } else if (entry.isFile()) {
        // W1-m residual: cap-check by stat BEFORE reading — one huge
        // file must refuse by name, not OOM first and refuse after.
        const size = lstatSync(child).size;
        if (totalBytes + size > REMOVE_CAPS.bytes) {
          throw new SkillRemoveError(
            "too-large",
            `ra skills remove: skill '${name}' folder ${skillDir} is too large to remove safely here (over ${REMOVE_CAPS.files} files or ${REMOVE_CAPS.bytes} bytes) — delete that one folder by hand if you mean it (nothing removed)`,
          );
        }
        // fd-capped at the remaining byte budget (W1-m): stat-cap
        // then readFileSync hashed a grown/lying-size file whole
        // past REMOVE_CAPS.bytes before the refusal could fire.
        const read = readFileBounded(child, REMOVE_CAPS.bytes - totalBytes);
        if (!read.ok) {
          throw new SkillRemoveError(
            "too-large",
            `ra skills remove: skill '${name}' folder ${skillDir} is too large to remove safely here (over ${REMOVE_CAPS.files} files or ${REMOVE_CAPS.bytes} bytes) — delete that one folder by hand if you mean it (nothing removed)`,
          );
        }
        const data = read.buf;
        const sha = sha256Hex(data);
        if (childRel === "SKILL.md") skillMdSha256 = sha;
        rows.push(`file ${childRel} ${data.length} ${sha}`);
        fileCount++;
        totalBytes += data.length;
      } else {
        rows.push(`other ${childRel}`);
        fileCount++;
      }
      if (fileCount > REMOVE_CAPS.files || totalBytes > REMOVE_CAPS.bytes) {
        throw new SkillRemoveError(
          "too-large",
          `ra skills remove: skill '${name}' folder ${skillDir} is too large to remove safely here (over ${REMOVE_CAPS.files} files or ${REMOVE_CAPS.bytes} bytes) — delete that one folder by hand if you mean it (nothing removed)`,
        );
      }
    }
  };
  walk(skillDir, "");
  return { identity: sha256Hex(rows.join("\n")), skillMdSha256, fileCount, totalBytes };
}

function refuseName(name: unknown): string {
  if (typeof name !== "string" || !name.trim()) {
    throw new SkillRemoveError("usage", "ra skills remove: give the skill name exactly as `ra skills list` shows it (nothing removed)");
  }
  if (name.length > REMOVE_CAPS.nameChars || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new SkillRemoveError("usage", "ra skills remove: that is not a skill name RA can match — names are matched exactly against installed skills, never treated as paths (nothing removed)");
  }
  return name;
}

/**
 * Plan a removal: pick the target copy, name every other copy, hash
 * the folder, attach provenance + usage. Mutates nothing. Every
 * refusal is by name with the reason.
 */
export function planSkillRemoval(nameArg: unknown, opts: SkillRemoveOptions = {}): SkillRemovalPlan {
  const name = refuseName(nameArg);
  const cwd = opts.cwd ?? process.cwd();
  const copies = enumerateSkillCopies(name, cwd, opts);
  if (!copies.length) {
    throw new SkillRemoveError(
      "not-found",
      `ra skills remove: no skill named '${name}' — names are matched exactly against installed skills, never treated as paths. Try: ra skills list (nothing removed)`,
    );
  }
  // The copy RA currently uses: first non-symlink copy claims the name
  // (discovery skips symlinked folders entirely).
  const visibleIdx = copies.findIndex((c) => !c.symlink);
  const visible = visibleIdx >= 0 ? copies[visibleIdx]! : null;

  let origin = opts.origin;
  if (origin !== undefined && origin !== "user" && origin !== "project") {
    throw new SkillRemoveError("usage", `ra skills remove: origin must be 'user' or 'project' (nothing removed)`);
  }
  if (!origin) {
    origin = visible && visible.source !== "bundled" ? visible.source : "user";
  }

  const targetIdx = copies.findIndex((c) => c.source === origin);
  if (targetIdx < 0) {
    const others = copies.map((c) => `${c.source} (${c.dir})`).join(", ");
    if (visible?.source === "bundled" && copies.every((c) => c.source === "bundled")) {
      throw new SkillRemoveError(
        "bundled",
        `ra skills remove: '${name}' is built into RA (${visible.dir}) — bundled skills cannot be removed. Add your own '${name}' to shadow it instead (nothing removed)`,
      );
    }
    throw new SkillRemoveError(
      "not-found",
      `ra skills remove: no ${origin} copy of '${name}' — copies that exist: ${others}${origin === "user" && copies.some((c) => c.source === "project") ? "; use --project for the project copy" : ""} (nothing removed)`,
    );
  }
  const target = copies[targetIdx]!;
  if (target.source === "bundled") {
    throw new SkillRemoveError("bundled", `ra skills remove: '${name}' is built into RA (${target.dir}) — bundled skills cannot be removed (nothing removed)`);
  }
  if (target.symlink) {
    throw new SkillRemoveError(
      "symlink",
      `ra skills remove: '${name}' at ${target.dir} is a symlink — RA never follows or deletes through symlinked skill folders. Remove the link by hand if you mean it (nothing removed)`,
    );
  }
  if (!target.owned) {
    throw new SkillRemoveError(
      "compat",
      `ra skills remove: '${name}' lives in ${target.dir}, a folder RA reads but does not manage — RA only removes skills from its own folders (~/.ra/skills, <project>/.ra/skills). Delete that folder by hand if you mean it (nothing removed)`,
    );
  }

  const inv = inventory(target.dir, name);
  const hiddenBy = copies.slice(0, targetIdx).filter((c) => !c.symlink);
  const underneath = copies.slice(targetIdx + 1).filter((c) => !c.symlink);
  const isVisible = visibleIdx === targetIdx;
  const revealed = isVisible ? (underneath[0] ?? null) : visible;
  const usage = skillUsageCounts(opts.home ? { home: opts.home } : {}).counts.get(name) ?? null;
  return {
    name,
    origin,
    target,
    visible: isVisible,
    hiddenBy,
    underneath,
    revealed,
    skillMdSha256: inv.skillMdSha256,
    identity: inv.identity,
    fileCount: inv.fileCount,
    totalBytes: inv.totalBytes,
    usage,
  };
}

/**
 * Execute a plan: re-plan from name+origin and require the same folder
 * with the same content identity, then delete exactly that folder.
 * Any drift removes nothing.
 */
export function executeSkillRemoval(plan: SkillRemovalPlan, opts: SkillRemoveOptions = {}): SkillRemovalResult {
  const fresh = planSkillRemoval(plan.name, { ...opts, origin: plan.origin });
  if (fresh.target.dir !== plan.target.dir || fresh.identity !== plan.identity) {
    throw new SkillRemoveError(
      "changed",
      `ra skills remove: '${plan.name}' changed since it was checked, so nothing removed. Check it again to see a fresh preview`,
    );
  }
  rmSync(fresh.target.dir, { recursive: true, force: false });
  if (existsSync(fresh.target.dir)) {
    throw new SkillRemoveError("changed", `ra skills remove: '${plan.name}' folder ${fresh.target.dir} is still there after removal — check it by hand`);
  }
  const revealed = fresh.revealed
    ? {
        source: fresh.revealed.source,
        dir: fresh.revealed.dir,
        path: fresh.revealed.path,
        ...(fresh.revealed.description ? { description: fresh.revealed.description } : {}),
        ...(fresh.revealed.compat ? { compat: fresh.revealed.compat } : {}),
      }
    : null;
  return {
    name: plan.name,
    origin: plan.origin,
    removedDir: fresh.target.dir,
    wasVisible: fresh.visible,
    removedPath: fresh.target.path,
    fileCount: fresh.fileCount,
    totalBytes: fresh.totalBytes,
    revealed,
    usageKept: fresh.usage,
  };
}
