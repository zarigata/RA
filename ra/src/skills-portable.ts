// skills-portable.ts — portable-context conformance for SKILL.md
// (ROADMAP 2026-12-10 meta-watch: MCP + AGENTS.md + Agent Skills +
// Agent Plugins portability). Foreign skill shapes (Claude Code,
// Codex / agentskills.io) import into RA and RA skills export back
// to the portable folder shape, under one honest rule:
//
//   fields RA maps are kept verbatim (body byte-preserved);
//   fields RA does NOT honour are dropped BY NAME and reported —
//   never silently kept as a false promise (a Claude
//   `disable-model-invocation: true` or `allowed-tools:` restriction
//   RA cannot enforce must not ride along pretending it applies),
//   and never silently vanished either.
//
// PROVISIONAL field sets (director may overturn):
//   import keeps  name, description, when-to-use (+spellings RA
//                 reads), license, compatibility, metadata
//                 (inert/descriptive portable fields, lossless).
//   export keeps  name, description, license, compatibility,
//                 metadata — the portable set; RA's when-to-use
//                 drops by name (it has no portable equivalent).
//   everything else (Claude model/context/agent/hooks/shell/paths/
//   argument-hint/user-invocable/allowed-tools, unknown keys,
//   duplicate keys) drops by name on both directions.

export interface DroppedField {
  field: string;
  reason: string;
}

export interface PortableSkillMd {
  /** Rewritten SKILL.md: kept frontmatter lines verbatim, body byte-preserved. */
  text: string;
  /** Frontmatter fields kept, in file order. */
  keptFields: string[];
  /** Fields dropped, each named with why. */
  droppedFields: DroppedField[];
  /** True when a `name:` line had to be synthesized (export of a folder-named skill). */
  nameSynthesized: boolean;
}

const IMPORT_KEEP = new Set([
  "name", "description", "when-to-use", "whenToUse", "when_to_use",
  "license", "compatibility", "metadata",
]);
const EXPORT_KEEP = new Set([
  "name", "description", "license", "compatibility", "metadata",
]);

/** Known foreign directives RA cannot honour — named, not "unknown". */
const FOREIGN_UNHONOURED: Record<string, string> = {
  "allowed-tools": "tool restriction RA does not enforce per-skill",
  "argument-hint": "Claude Code invocation hint, no RA equivalent",
  "disable-model-invocation": "Claude Code invocation gate RA does not enforce",
  "user-invocable": "Claude Code invocation gate RA does not enforce",
  model: "foreign model pin; RA routes models by profile/config",
  context: "Claude Code context mode (e.g. fork), no RA equivalent",
  agent: "Claude Code subagent binding, no RA equivalent",
  hooks: "foreign hook definitions are never imported with a skill",
  shell: "Claude Code shell selector, no RA equivalent",
  paths: "foreign path-activation gate RA does not enforce for skills",
  version: "not part of the portable skill shape (use metadata)",
  "when-to-use": "RA-native trigger hint, no portable equivalent",
  whenToUse: "RA-native trigger hint, no portable equivalent",
  when_to_use: "RA-native trigger hint, no portable equivalent",
};

interface FrontmatterBlock {
  /** Lines before the opening fence (normally empty; BOM tolerated). */
  prefix: string;
  /** Top-level key groups: key + its verbatim lines (continuations included). */
  groups: Array<{ key: string | null; lines: string[] }>;
  /** Everything after the closing fence, byte-preserved. */
  rest: string;
  eol: string;
}

function splitFrontmatter(raw: string): FrontmatterBlock | null {
  const m = raw.match(/^(\uFEFF?)---(\r?\n)([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/);
  if (!m) return null;
  const eol = m[2]!;
  const lines = m[3]!.split(/\r?\n/);
  const groups: FrontmatterBlock["groups"] = [];
  for (const line of lines) {
    const key = line.match(/^([A-Za-z][\w-]*):/)?.[1];
    if (key !== undefined) groups.push({ key, lines: [line] });
    else if (groups.length) groups[groups.length - 1]!.lines.push(line);
    else groups.push({ key: null, lines: [line] }); // leading comment/blank
  }
  return { prefix: m[1]!, groups, rest: raw.slice(m[0].length), eol };
}

function rewrite(raw: string, keep: Set<string>, synthName?: string): PortableSkillMd {
  const fm = splitFrontmatter(raw);
  if (!fm) {
    // No frontmatter: nothing to map or drop. Export can still
    // synthesize the portable header around the untouched body.
    if (synthName === undefined) {
      return { text: raw, keptFields: [], droppedFields: [], nameSynthesized: false };
    }
    return {
      text: `---\nname: ${synthName}\n---\n\n${raw}`,
      keptFields: ["name"], droppedFields: [], nameSynthesized: true,
    };
  }
  const keptFields: string[] = [];
  const droppedFields: DroppedField[] = [];
  const keptLines: string[] = [];
  const seen = new Set<string>();
  for (const group of fm.groups) {
    if (group.key === null) { keptLines.push(...group.lines); continue; }
    if (seen.has(group.key)) {
      droppedFields.push({ field: group.key, reason: "duplicate frontmatter key (first occurrence kept)" });
      continue;
    }
    seen.add(group.key);
    if (keep.has(group.key)) {
      keptFields.push(group.key);
      keptLines.push(...group.lines);
    } else {
      droppedFields.push({
        field: group.key,
        reason: FOREIGN_UNHONOURED[group.key] ?? "unknown field, not part of the portable skill shape RA maps",
      });
    }
  }
  let nameSynthesized = false;
  if (synthName !== undefined && !seen.has("name")) {
    keptLines.unshift(`name: ${synthName}`);
    keptFields.unshift("name");
    nameSynthesized = true;
  }
  const text = `${fm.prefix}---${fm.eol}${keptLines.join(fm.eol)}${fm.eol}---${fm.eol}${fm.rest}`;
  return { text, keptFields, droppedFields, nameSynthesized };
}

/**
 * Foreign SKILL.md → RA shape for import: portable + RA fields kept
 * verbatim, unhonoured/unknown fields dropped by name, body untouched.
 */
export function portableImportSkillMd(raw: string): PortableSkillMd {
  return rewrite(raw, IMPORT_KEEP);
}

/**
 * RA SKILL.md → portable shape for export: portable fields kept
 * verbatim, RA-native/unknown fields dropped by name, body untouched.
 * `name` is synthesized from the folder when frontmatter lacks it
 * (the portable shape requires it).
 */
export function portableExportSkillMd(raw: string, name: string): PortableSkillMd {
  return rewrite(raw, EXPORT_KEEP, name);
}

/** One human line naming every dropped field (empty when none). */
export function droppedFieldsNote(dropped: DroppedField[], verb = "dropped on import"): string | null {
  if (!dropped.length) return null;
  return `frontmatter fields ${verb} (named, not silently kept — RA does not honour them): ${dropped.map((d) => `${d.field} (${d.reason})`).join(", ")}`;
}
