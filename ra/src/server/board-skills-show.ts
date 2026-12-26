// Board "Read this skill" (P9 queue, 2026-12-15) — skill detail
// viewer in the web UI. The Board could already use, import, remove
// and make skills, but not READ one: `ra skills show` was CLI-only
// and cards showed a one-line description, so a starter user —
// especially with an imported, untrusted skill — had to trust the
// card or leave the Board to see the exact instructions RA would
// follow.
//
//   show → the client sends a skill NAME only (never a path; path
//          fields refuse by name). RA resolves the winning copy
//          through the same discovery precedence as run/import/
//          remove, and returns description / when-to-use / source /
//          provenance plus the instruction body. Starter fields are
//          plain words (secret values, path tokens and signed URLs
//          hidden, private-file warning flagged); advanced fields
//          are exact. The body is capped at the 8,000-char
//          injection cap (`loadSkillBody`) with honest truncation
//          and the real total size/word count — what you read is
//          what RA would follow, never a silent excerpt.
//   Usage parity (2026-12-16): the payload also carries the real
//   usage count (skills-usage core) the cards/registry/TUI already
//   state — starter plain words, advanced exact total/last/surfaces,
//   never-used teaches, counts-unavailable said plainly and never
//   faked as never-used. Reading is not a use: nothing is counted,
//   nothing runs, no model calls, no network, scripts stay inert
//   and are only named.

import { homedir } from "node:os";
import { BRAND } from "../brand.ts";
import { getSkill, type SkillSource } from "../skills.ts";
import { skillUsageCounts, type SkillUsageCount } from "../skills-usage.ts";
import {
  countWords,
  plainDisplayName,
  plainImportedSource,
  plainMessageText,
  plainSkillDescription,
  plainSkillSource,
  plainSkillWhenToUse,
  plainTampered,
  plainWhen,
} from "./plain-words.ts";

/** Matches the skill-body injection cap (`loadSkillBody` 8,000). */
export const SKILL_SHOW_BODY_CAP = 8_000;
/** Skill names are capped at 64 chars by discovery/scaffold. */
export const SKILL_SHOW_NAME_CAP = 64;
/** Fields a client may never use to name a filesystem location. */
const PATH_FIELDS = ["path", "targetDir", "dir", "directory", "cwd", "home", "destination", "folder", "target", "file"];
const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;
// W1-m (2026-12-23): delegate core read opts/input/usage shapes
// directly — null opts, throwing getters and hostile usage records
// crashed raw (proven live). PROVISIONAL deny/default: snapshot
// once, unusable dirs drop, unreadable input refuses by name,
// unusable usage delegate reads unavailable (never the real store,
// never faked as never-used). Normal behaviour identical.
const UNREADABLE = Symbol("unreadable");
const snapField = (o: unknown, k: string): unknown => {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined; }
  catch { return UNREADABLE; }
};
const validDir = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= 4096 && !v.includes("\0") ? v : undefined;
const nowOf = (v: unknown): number => {
  if (typeof v === "function") {
    try {
      const n = (v as () => unknown)();
      if (typeof n === "number" && Number.isFinite(n) && n > 0) return n;
    } catch { /* wall time below */ }
  }
  return Date.now();
};

export interface SkillShowDetail {
  name: string;
  plainName: string;
  description: string;
  plainDescription: string;
  whenToUse?: string;
  plainWhenToUse?: string;
  source: SkillSource;
  /** Plain words: which copy this is. */
  sourcePlain: string;
  /** Raw SKILL.md path (advanced detail; never client-supplied). */
  path: string;
  /** Exact instruction body, capped at the injection cap. */
  body: string;
  /** Starter body: secret values / paths / signed URLs in plain words. */
  plainBody: string;
  /** True when any starter field named a private file — warn both modes. */
  privateFile?: boolean;
  /** Real body size before the cap, and whether the cap cut it. */
  bodyChars: number;
  bodyWords: number;
  bodyTruncated: boolean;
  imported?: {
    source: string;
    plainSource: string;
    finalUrl?: string;
    importedAt: string;
    editedAt?: string;
    scripts: string[];
    tampered: string[];
    plainTampered: string[];
  };
  /** Real usage counts (skills-usage core); null = never used, or
   *  counts unavailable — `usageAvailable` tells the two apart. */
  usage: SkillUsageCount | null;
  /** False when the usage store could not be read/shaped; the UI
   *  must say unavailable, never dress it up as never-used. */
  usageAvailable: boolean;
  /** Starter usage line (plain words, no ISO date). */
  usagePlain: string;
  summary: string;
  plainSummary: string;
}

const USAGE_SURFACES = ["cli", "agent", "slash", "board"] as const;
/** An exact last-used stamp worth echoing in Advanced (ISO-ish). */
const USAGE_STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * Shape one raw usage count for the viewer. The skills-usage core
 * already validates store lines, but the payload boundary re-checks:
 * a huge/non-integer total, control-char or oversized last-used
 * stamp, or unknown surface names are never echoed — a malformed
 * count reads unavailable, not as a fabricated number. `raw ===
 * null` is the honest never-used; `raw === undefined` unavailable.
 */
export function shapeSkillShowUsage(
  raw: unknown,
  now: number,
): { usage: SkillUsageCount | null; usageAvailable: boolean; usagePlain: string } {
  if (raw === undefined) {
    return { usage: null, usageAvailable: false, usagePlain: "Usage counts are unavailable right now." };
  }
  if (raw === null) {
    return {
      usage: null,
      usageAvailable: true,
      usagePlain: "Never used yet — reading it here does not count as a use.",
    };
  }
  const rec = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const total = rec ? snapField(rec, "total") : undefined;
  const lastAtRaw = rec ? snapField(rec, "lastAt") : undefined;
  if (!rec || typeof total !== "number" || !Number.isSafeInteger(total) || total <= 0) {
    return { usage: null, usageAvailable: false, usagePlain: "Usage counts are unavailable right now." };
  }
  const stamp = typeof lastAtRaw === "string" && lastAtRaw.length <= 40 && USAGE_STAMP_RE.test(lastAtRaw)
    && Number.isFinite(Date.parse(lastAtRaw))
    ? lastAtRaw
    : "";
  const bySurface: SkillUsageCount["bySurface"] = {};
  const bySurfaceRaw = snapField(rec, "bySurface");
  const rawSurfaces = bySurfaceRaw && typeof bySurfaceRaw === "object" && !Array.isArray(bySurfaceRaw)
    ? (bySurfaceRaw as Record<string, unknown>)
    : {};
  for (const surface of USAGE_SURFACES) {
    const n = snapField(rawSurfaces, surface);
    if (typeof n === "number" && Number.isSafeInteger(n) && n > 0) bySurface[surface] = n;
  }
  const when = stamp ? plainWhen(Date.parse(stamp), typeof now === "number" && Number.isFinite(now) && now > 0 ? now : Date.now()) : "no date saved";
  return {
    usage: { total, lastAt: stamp, bySurface },
    usageAvailable: true,
    usagePlain: `Used ${total} time${total === 1 ? "" : "s"} so far${when === "no date saved" ? "" : ` (last used ${when})`}.`,
  };
}

export type SkillShowOutcome =
  | { ok: true; value: SkillShowDetail }
  | { ok: false; status: number; error: string; message: string; plainMessage: string };

function fail(status: number, error: string, message: string, plainMessage: string): SkillShowOutcome {
  return { ok: false, status, error, message, plainMessage };
}

export interface BoardSkillShowOptions {
  cwd?: string;
  home?: string;
  bundledDir?: string;
  /** Clock override for plain-words dates (tests). */
  now?: () => number;
  /** Injectable usage counts (tests); null/throw = unavailable. */
  usageCounts?: () => Map<string, unknown> | null;
}

/** Resolve one skill by name for the Board viewer. Pure read. */
export function showBoardSkill(input: unknown, opts: BoardSkillShowOptions = {}): SkillShowOutcome {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return fail(400, "skill_show_invalid", "skill show needs a JSON object {name}", `${BRAND.proseName} could not tell which skill to open. Pick Read this skill on a card and try again.`);
  }
  let body: Record<string, unknown>;
  try {
    for (const field of PATH_FIELDS) {
      if (field in (input as object)) {
        return fail(400, "skill_show_path_refused", `skill show takes a skill name only — '${field}' is never accepted`, `${BRAND.proseName} opens skills by name only, never by file location. Pick Read this skill on a card.`);
      }
    }
    body = { name: (input as Record<string, unknown>).name };
  } catch {
    return fail(400, "skill_show_input_unreadable", "skill show input was not readable", `${BRAND.proseName} could not read that request. Pick Read this skill on a card and try again.`);
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) {
    return fail(400, "skill_show_name_required", "skill show needs {name}", `${BRAND.proseName} could not tell which skill to open. Pick Read this skill on a card and try again.`);
  }
  if (name.length > SKILL_SHOW_NAME_CAP || !NAME_RE.test(name)) {
    return fail(400, "skill_show_name_invalid", `'${name.slice(0, 80)}' is not a skill name ${BRAND.proseName} can open`, `That is not a skill name ${BRAND.proseName} can open. Pick Read this skill on a card.`);
  }
  const optHome = validDir(snapField(opts, "home"));
  const optCwd = validDir(snapField(opts, "cwd"));
  const optBundled = validDir(snapField(opts, "bundledDir"));
  const home = optHome ?? homedir();
  const skill = getSkill(name, optCwd ?? process.cwd(), {
    ...(optHome ? { home: optHome } : {}),
    ...(optBundled ? { bundledDir: optBundled } : {}),
  });
  if (!skill) {
    return fail(404, "skill_show_unknown", `no skill named '${name}' (bundled, user, or project) — it may have been removed`, `${BRAND.proseName} could not find that skill — it may have been removed. Reload the page to see the current list.`);
  }
  const rawBody = skill.body;
  const capped = rawBody.length > SKILL_SHOW_BODY_CAP ? rawBody.slice(0, SKILL_SHOW_BODY_CAP) : rawBody;
  const descPlain = plainSkillDescription(skill.name, skill.description, home);
  const whenPlain = skill.whenToUse ? plainSkillWhenToUse(skill.name, skill.whenToUse, home) : undefined;
  const bodyPlain = plainMessageText(capped, home);
  let privateFile = descPlain.privateFile || (whenPlain?.privateFile ?? false) || bodyPlain.privateFile;
  const imported = skill.imported
    ? (() => {
        const srcPlain = plainImportedSource(skill.imported!.source, home);
        const tamperPlain = skill.imported!.tampered.map((t) => plainTampered(t, home));
        if (srcPlain.privateFile || tamperPlain.some((t) => t.privateFile)) privateFile = true;
        return {
          source: skill.imported!.source,
          plainSource: srcPlain.text,
          ...(skill.imported!.finalUrl ? { finalUrl: skill.imported!.finalUrl } : {}),
          importedAt: skill.imported!.importedAt,
          ...(skill.imported!.editedAt ? { editedAt: skill.imported!.editedAt } : {}),
          scripts: [...skill.imported!.scripts],
          tampered: [...skill.imported!.tampered],
          plainTampered: tamperPlain.map((t) => t.text),
        };
      })()
    : undefined;
  let usageRaw: unknown;
  try {
    const usageDelegate = snapField(opts, "usageCounts");
    const counts = usageDelegate !== undefined
      ? (typeof usageDelegate === "function" ? (usageDelegate as () => unknown)() : null) // unreadable/non-function: unavailable, never real store
      : skillUsageCounts(optHome ? { home: optHome } : {}).counts;
    usageRaw = counts === null || !counts || typeof (counts as Map<string, unknown>).get !== "function"
      ? undefined
      : ((counts as Map<string, unknown>).get(skill.name) ?? null);
  } catch {
    usageRaw = undefined; // unavailable, never faked as never-used
  }
  const usageShape = shapeSkillShowUsage(usageRaw, nowOf(snapField(opts, "now")));
  const words = countWords(rawBody);
  const plainName = plainDisplayName(skill.name, "A saved skill");
  const sourcePlain = plainSkillSource(skill.source, skill.compat);
  return {
    ok: true,
    value: {
      name: skill.name,
      plainName,
      description: skill.description,
      plainDescription: descPlain.text,
      ...(skill.whenToUse ? { whenToUse: skill.whenToUse } : {}),
      ...(whenPlain ? { plainWhenToUse: whenPlain.text } : {}),
      source: skill.source,
      ...(skill.compat ? { compat: skill.compat } : {}),
      sourcePlain,
      path: skill.path,
      body: capped,
      plainBody: bodyPlain.text,
      ...(privateFile ? { privateFile: true } : {}),
      bodyChars: rawBody.length,
      bodyWords: words,
      bodyTruncated: rawBody.length > SKILL_SHOW_BODY_CAP,
      ...(imported ? { imported } : {}),
      ...usageShape,
      summary: `${skill.name} (${skill.source}) — ${words} word${words === 1 ? "" : "s"} of instructions${rawBody.length > SKILL_SHOW_BODY_CAP ? `, shown to the ${SKILL_SHOW_BODY_CAP}-char injection cap` : ""}. Reading is not a use.`,
      plainSummary: `${plainName} is ${sourcePlain}. Its instructions are ${words} word${words === 1 ? "" : "s"}${rawBody.length > SKILL_SHOW_BODY_CAP ? ` — only the first part is shown, exactly as much as ${BRAND.proseName} would follow` : ""}. Reading it runs nothing and counts as no use.`,
    },
  };
}
