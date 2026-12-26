// Board "Edit this skill" (P9 queue, 2026-12-15) — edit an existing
// skill in the web UI. The Board could use, read, import, remove and
// make skills, but fixing a typo meant leaving the Board and
// hand-editing SKILL.md — the residual named by both Read-this-skill
// and Make-your-own-skill.
//
//   load → client sends a skill NAME + mode only (never a path; path
//          fields refuse by name). RA resolves the WINNING copy
//          (project > user > bundled, same enumeration as remove)
//          and returns description / when-to-use / instructions for
//          the editor, plus the file's sha256 as the save binding.
//          Only RA-owned copies (.ra/skills, user or project) are
//          editable: bundled refuses plainly ("built-in, make your
//          own copy"), compat/symlink copies refuse by name, exactly
//          like removal. Name is immutable in v1 (PROVISIONAL):
//          renaming is remove + make.
//   save → {name, mode, baseSha256, description, whenToUse?,
//          instructions}. Validated like creation (one-line fields
//          240, instructions 8,000 = the injection cap; an existing
//          body over the cap refuses honestly, never truncates into
//          loss). Unknown frontmatter lines are preserved verbatim.
//          Atomic temp-then-rename write, bound to the load-time
//          hash: a file changed on disk since load refuses and
//          nothing is overwritten. Busy run/workflow refuses 409.
//   secrets (critical): the starter editor never round-trips hidden
//          values. A skill whose text looks secret-bearing is LOCKED
//          in starter (plain guidance to Advanced/CLI; exact fields
//          are not even sent), and a crafted starter save refuses
//          with the file untouched — a redacted placeholder can
//          never be written over a real secret. Advanced sees exact
//          text and may preserve or remove existing secret-looking
//          text, but introducing a NEW secret value refuses in both
//          modes (a skill body is shown to the model when used).
//   imported skills: saving annotates `.ra-import.json`
//          (editedAt/editedBy/editCount) and deliberately does NOT
//          refresh the recorded file hashes, so the
//          changed-since-import tamper flag stays honest — an edited
//          import is user-modified, never re-stamped pristine.
//   Editing runs nothing and counts as no use. No model calls, no
//   network, scripts stay inert and untouched.

import { randomUUID } from "node:crypto";
import { BRAND } from "../brand.ts";
import { chmodSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { stripSecrets } from "../promptup-project.ts";
import { parseSkillFrontmatter, SKILL_MD_MAX_BYTES, type SkillSource } from "../skills.ts";
import { readTextFileBounded } from "./bounded-json.ts";
import { IMPORT_MANIFEST, readImportManifest, sha256Hex } from "../skills-provenance.ts";
import { enumerateSkillCopies, SkillRemoveError, type SkillCopy } from "../skills-remove.ts";
import {
  plainDisplayName,
  plainImportedSource,
  plainMessageText,
  plainSkillDescription,
  plainSkillSource,
  plainSkillWhenToUse,
  plainTampered,
} from "./plain-words.ts";

export const SKILL_EDIT_NAME_CAP = 64;
export const SKILL_EDIT_LINE_CAP = 240;
/** Matches the skill-body injection cap (`loadSkillBody` 8,000). */
export const SKILL_EDIT_INSTRUCTIONS_CAP = 8_000;
/** Fields a client may never use to name a filesystem location. */
const PATH_FIELDS = ["path", "targetDir", "dir", "directory", "cwd", "home", "destination", "folder", "target", "file"];

const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;
// W1-m (2026-12-23): delegate core read opts/input directly — null
// opts, throwing getters and non-function/throwing busy crashed raw
// (proven live). PROVISIONAL deny/default: snapshot once, unusable
// dirs drop, throwing busy fails closed, unusable clock -> wall
// time, unreadable input refuses by name. Normal behaviour identical.
const UNREADABLE = Symbol("unreadable");
const snapField = (o: unknown, k: string): unknown => {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined; }
  catch { return UNREADABLE; }
};
const validDir = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= 4096 && !v.includes("\0") ? v : undefined;
const busyFnOf = (v: unknown): (() => boolean) =>
  v === UNREADABLE ? () => true
  : typeof v === "function"
    ? () => { try { return Boolean((v as () => unknown)()); } catch { return true; } }
    : () => false;
const nowFnOf = (v: unknown): (() => number) => () => {
  if (typeof v === "function") {
    try {
      const n = (v as () => unknown)();
      if (typeof n === "number" && Number.isFinite(n) && n > 0) return n;
    } catch { /* wall time below */ }
  }
  return Date.now();
};
interface NormalizedEditOptions {
  cwd?: string; home?: string; bundledDir?: string;
  busy: () => boolean; now: () => number; editedBy: string;
}
const normalizeEditOptions = (opts: unknown): NormalizedEditOptions => {
  const editedBy = snapField(opts, "editedBy");
  return {
    cwd: validDir(snapField(opts, "cwd")),
    home: validDir(snapField(opts, "home")),
    bundledDir: validDir(snapField(opts, "bundledDir")),
    busy: busyFnOf(snapField(opts, "busy")),
    now: nowFnOf(snapField(opts, "now")),
    editedBy: typeof editedBy === "string" && editedBy.trim()
      ? editedBy.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 64) : "board",
  };
};

export type SkillEditMode = "starter" | "advanced";

export interface SkillEditLoad {
  name: string;
  plainName: string;
  source: SkillSource;
  sourcePlain: string;
  /** Raw SKILL.md path (advanced detail; never client-supplied). */
  path: string;
  editable: boolean;
  /** Why not editable (advanced exact / starter plain), when locked. */
  lockReason?: string;
  plainLockReason?: string;
  /** Exact fields — present only when editable (starter secret-lock omits). */
  description?: string;
  whenToUse?: string;
  instructions?: string;
  plainDescription: string;
  plainWhenToUse?: string;
  /** Starter-safe body (secret/path/URL plain words), for locked view. */
  plainInstructions: string;
  /** Save binding: sha256 of the file as loaded. Editable only. */
  baseSha256?: string;
  /** Existing text looks secret-bearing (starter locks; advanced warns). */
  hasSecret?: boolean;
  privateFile?: boolean;
  /** Why discovery refuses this copy, when broken but still editable. */
  problem?: string;
  imported?: {
    source: string;
    plainSource: string;
    importedAt: string;
    editedAt?: string;
    scripts: string[];
    tampered: string[];
    plainTampered: string[];
  };
  summary: string;
  plainSummary: string;
}

export interface SkillEditResult {
  name: string;
  plainName: string;
  source: SkillSource;
  path: string;
  sha256: string;
  /** True when an imported skill was annotated user-modified. */
  importedEdited?: boolean;
  message: string;
  plainMessage: string;
}

export type SkillEditOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; message: string; plainMessage: string };

function fail<T>(status: number, error: string, message: string, plainMessage: string): SkillEditOutcome<T> {
  return { ok: false, status, error, message, plainMessage };
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

// Secret-value fingerprints: vibeguard token shapes (anubis redact)
// plus `password=…` assignments and `password is …` prose. Values are
// hashed immediately; only the multiset of hashes is compared, so a
// save may preserve/remove existing secrets but never add a new one.
const SECRET_VALUE_RES: RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{20,}/g,
  /sk-[A-Za-z0-9]{20,}/g,
  /AIza[A-Za-z0-9_-]{20,}/g,
  /ghp_[A-Za-z0-9]{30,}/g,
  /gho_[A-Za-z0-9]{30,}/g,
  /AKIA[A-Z0-9]{16}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /[0-9a-f]{32}\.[0-9a-zA-Z_-]{16,}/g,
  /\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)\b\s*[:=]\s*(\S+)/gi,
  /\b(?:password|passwd|secret|token|api key|access key|private key)\b\s+(?:is|was)\s+["']?(\S+?)["']?(?=[\s.,;]|$)/gi,
];

export function secretFingerprints(text: string): string[] {
  if (typeof text !== "string" || !text) return [];
  const out: string[] = [];
  for (const re of SECRET_VALUE_RES) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) out.push(sha256Hex(m[1] ?? m[0]));
  }
  return out;
}

export function looksSecretBearing(text: string): boolean {
  if (typeof text !== "string" || !text) return false;
  return stripSecrets(text).redactions > 0 || secretFingerprints(text).length > 0;
}

/** True when every secret in `next` already existed in `prev` (multiset). */
function noNewSecrets(prev: string, next: string): boolean {
  const pool = new Map<string, number>();
  for (const fp of secretFingerprints(prev)) pool.set(fp, (pool.get(fp) ?? 0) + 1);
  for (const fp of secretFingerprints(next)) {
    const left = pool.get(fp) ?? 0;
    if (left <= 0) return false;
    pool.set(fp, left - 1);
  }
  // Belt and braces: a redaction shape we cannot fingerprint still
  // counts — the redacted count may only stay or fall.
  return stripSecrets(next).redactions <= stripSecrets(prev).redactions || secretFingerprints(next).length > 0;
}

export interface BoardSkillEditOptions {
  cwd?: string;
  home?: string;
  bundledDir?: string;
  busy?: () => boolean;
  now?: () => number;
  /** Provenance annotation for imported edits (Board default; TUI passes "tui"). */
  editedBy?: string;
}

interface Resolved {
  copy: SkillCopy;
  raw: string;
  /** SKILL.md byte size when it exceeds the loader cap (raw stays ""). */
  oversize?: number;
  description: string;
  whenToUse?: string;
  /** Body after the frontmatter fence ("" when frontmatter-only). */
  body: string;
  fmName?: string;
}

function parseRaw(raw: string): { description: string; whenToUse?: string; body: string; fmName?: string } {
  const fm = parseSkillFrontmatter(raw);
  const m = raw.match(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/);
  const body = m ? raw.slice(m[0].length) : raw;
  return {
    description: fm.description,
    ...(fm.whenToUse ? { whenToUse: fm.whenToUse } : {}),
    body: body.trim(),
    ...(fm.name ? { fmName: fm.name } : {}),
  };
}

type NameCheck =
  | { ok: true; name: string; mode: SkillEditMode; body: Record<string, unknown> }
  | { ok: false; outcome: SkillEditOutcome<never> };

function checkInput(input: unknown, verb: string): NameCheck {
  const pick = `Pick Edit this skill on a card and try again. Nothing was changed.`;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, outcome: fail(400, "skill_edit_invalid", `skill edit ${verb} needs a JSON object {name, …}`, `${BRAND.proseName} could not tell which skill to edit. ${pick}`) };
  }
  let body: Record<string, unknown>;
  try {
    for (const field of PATH_FIELDS) {
      if (field in (input as object)) {
        return { ok: false, outcome: fail(400, "skill_edit_path_refused", `skill edit takes a skill name only — '${field}' is never accepted`, `${BRAND.proseName} edits skills by name only, never by file location. ${pick}`) };
      }
    }
    if ("newName" in (input as object) || "rename" in (input as object)) {
      return { ok: false, outcome: fail(400, "skill_edit_name_immutable", "a skill's name cannot be changed by editing — remove it and make a new one under the new name", "A skill keeps its name when you edit it. To rename one, remove it and make a new skill with the new name. Nothing was changed.") };
    }
    body = {};
    for (const field of ["name", "mode", "description", "whenToUse", "instructions", "baseSha256"]) {
      body[field] = (input as Record<string, unknown>)[field];
    }
  } catch {
    return { ok: false, outcome: fail(400, "skill_edit_input_unreadable", `skill edit ${verb} input was not readable`, `${BRAND.proseName} could not read that edit request. ${pick}`) };
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) {
    return { ok: false, outcome: fail(400, "skill_edit_name_required", `skill edit ${verb} needs {name}`, `${BRAND.proseName} could not tell which skill to edit. ${pick}`) };
  }
  if (name.length > SKILL_EDIT_NAME_CAP || !NAME_RE.test(name)) {
    return { ok: false, outcome: fail(400, "skill_edit_name_invalid", `'${name.slice(0, 80)}' is not a skill name ${BRAND.proseName} can edit`, `That is not a skill name ${BRAND.proseName} can edit. ${pick}`) };
  }
  const mode = body.mode === undefined ? "starter" : body.mode;
  if (mode !== "starter" && mode !== "advanced") {
    return { ok: false, outcome: fail(400, "skill_edit_mode_invalid", "skill edit mode must be 'starter' or 'advanced'", `${BRAND.proseName} could not tell which editor to open. ${pick}`) };
  }
  return { ok: true, name, mode, body };
}

function resolveWinning(name: string, opts: NormalizedEditOptions): Resolved | null {
  const copies = enumerateSkillCopies(name, opts.cwd ?? process.cwd(), {
    ...(opts.home ? { home: opts.home } : {}),
    ...(opts.bundledDir ? { bundledDir: opts.bundledDir } : {}),
  });
  const copy = copies[0];
  if (!copy) return null;
  // W1-m residual (2026-12-21): the loader caps SKILL.md at
  // SKILL_MD_MAX_BYTES, but the editor re-read the winning file whole
  // unbounded — a hostile/huge SKILL.md hung/OOM'd the daemon on
  // edit-open (proven: 200 MB file, >35 s, killed). Bounded read,
  // same cap; oversize locks honestly below, never truncates.
  const bounded = readTextFileBounded(copy.path, SKILL_MD_MAX_BYTES);
  const raw = bounded.ok ? bounded.text : "";
  return {
    copy, raw, ...parseRaw(raw),
    ...(bounded.ok || bounded.reason !== "too_large" ? {} : { oversize: bounded.size ?? SKILL_MD_MAX_BYTES + 1 }),
  };
}

/** Why the winning copy cannot be edited here, or null when it can. */
function lockFor(r: Resolved, mode: SkillEditMode, plainName: string): { reason: string; plain: string } | null {
  const { copy } = r;
  if (copy.source === "bundled") {
    return {
      reason: `'${copy.dir}' is a bundled skill shipped with ${BRAND.proseName} — bundled skills are never edited in place. Make your own copy with the same name to cover it, or edit that copy.`,
      plain: `“${plainName}” is built into ${BRAND.proseName}, so it cannot be edited here. Make your own skill with the same name instead — yours will cover the built-in one, and you can edit yours any time. Nothing was changed.`,
    };
  }
  if (copy.symlink) {
    return {
      reason: `'${copy.dir}' is a symlink — ${BRAND.proseName} never edits through symlinks. Edit the real folder, or replace the link with a real copy.`,
      plain: `“${plainName}” is a shortcut (a link) to a folder somewhere else, and ${BRAND.proseName} never edits through shortcuts. Nothing was changed.`,
    };
  }
  if (!copy.owned) {
    return {
      reason: `'${copy.dir}' lives in a compat folder ${BRAND.proseName} reads but does not own — ${BRAND.proseName} never writes there. Copy it into ~/.ra/skills (or the project's .ra/skills) to edit it here.`,
      plain: `“${plainName}” lives in a folder ${BRAND.proseName} reads but does not look after, so ${BRAND.proseName} will not edit it there. The advanced view shows the exact folder if you want to edit it by hand. Nothing was changed.`,
    };
  }
  if (r.oversize !== undefined) {
    return {
      reason: `'${copy.path}' is ${r.oversize} bytes, over the ${SKILL_MD_MAX_BYTES}-byte SKILL.md cap ${BRAND.proseName} loads — the editor refuses rather than opening a file discovery itself rejects. Shrink it by hand, or split the skill.`,
      plain: `\u201c${plainName}\u201d is far larger than a skill file ${BRAND.proseName} will read, so this editor will not open it. The advanced view shows the exact file if you want to shrink it by hand. Nothing was changed.`,
    };
  }
  if (!r.raw) {
    return {
      reason: `'${copy.path}' could not be read, so there is nothing safe to edit.`,
      plain: `${BRAND.proseName} could not read “${plainName}”, so there is nothing safe to edit. Nothing was changed.`,
    };
  }
  if (r.fmName && r.fmName !== copy.dir.split(/[\\/]/).pop()) {
    return {
      reason: `frontmatter name '${r.fmName}' does not match the folder name — fix that by hand first; editing here keeps the name and would not repair the mismatch.`,
      plain: `“${plainName}” has a name inside the file that does not match its folder, so ${BRAND.proseName} will not edit it here until that is fixed by hand. Nothing was changed.`,
    };
  }
  if (r.body.length > SKILL_EDIT_INSTRUCTIONS_CAP) {
    return {
      reason: `instructions are ${r.body.length} chars, over the ${SKILL_EDIT_INSTRUCTIONS_CAP}-char injection cap — the Board editor refuses rather than truncating into loss. Edit ${copy.path} by hand, or split the skill.`,
      plain: `“${plainName}” has more instructions than ${BRAND.proseName} reads from one skill, so this editor will not touch it — trimming it here could lose words. The advanced view shows the exact file if you want to edit it by hand. Nothing was changed.`,
    };
  }
  if (mode === "starter" && looksSecretBearing(`${r.description}\n${r.whenToUse ?? ""}\n${r.body}`)) {
    return {
      reason: "this skill's text looks like it contains a secret (password, key, or token). The starter editor hides secret values, so it will not open this skill — saving from hidden words could overwrite the real secret. Use Advanced mode (exact text) or edit the file by hand, and consider removing the secret: skill text is shown to the model when the skill is used.",
      plain: `“${plainName}” looks like it contains a secret — a password, key, or token. Starter hides secrets, so it will not open this skill for editing: saving from hidden words could wipe out the real secret. Switch to Advanced mode to see the exact words, or edit the file by hand. Nothing was changed.`,
    };
  }
  return null;
}

/** Load one skill for the Board editor. Pure read; counts nothing. */
export function loadBoardSkillEdit(input: unknown, opts: BoardSkillEditOptions = {}): SkillEditOutcome<SkillEditLoad> {
  const check = checkInput(input, "load");
  if (!check.ok) return check.outcome;
  const { name, mode } = check;
  const norm = normalizeEditOptions(opts);
  const home = norm.home ?? homedir();
  let r;
  try {
    r = resolveWinning(name, norm);
  } catch (e) {
    if (e instanceof SkillRemoveError) return fail(422, "skill_edit_too_large", e.message, "That skills folder has too many entries for the editor to check completely, so nothing was opened or changed. Trim that folder, then try again.");
    throw e;
  }
  if (!r) {
    return fail(404, "skill_edit_unknown", `no skill named '${name}' (bundled, user, or project) — it may have been removed`, `${BRAND.proseName} could not find that skill — it may have been removed. Reload the page to see the current list. Nothing was changed.`);
  }
  const plainName = plainDisplayName(name, "A saved skill");
  const lock = lockFor(r, mode, plainName);
  const editable = !lock;
  const descPlain = plainSkillDescription(name, r.description, home);
  const whenPlain = r.whenToUse ? plainSkillWhenToUse(name, r.whenToUse, home) : undefined;
  const bodyPlain = plainMessageText(r.body, home);
  let privateFile = descPlain.privateFile || (whenPlain?.privateFile ?? false) || bodyPlain.privateFile;
  const manifest = readImportManifest(dirname(r.copy.path));
  const imported = r.copy.imported
    ? (() => {
        const srcPlain = plainImportedSource(r.copy.imported!.source, home);
        const tamperPlain = r.copy.imported!.tampered.map((t) => plainTampered(t, home));
        if (srcPlain.privateFile || tamperPlain.some((t) => t.privateFile)) privateFile = true;
        return {
          source: r.copy.imported!.source,
          plainSource: srcPlain.text,
          importedAt: r.copy.imported!.importedAt,
          ...(manifest?.editedAt ? { editedAt: manifest.editedAt } : {}),
          scripts: [...r.copy.imported!.scripts],
          tampered: [...r.copy.imported!.tampered],
          plainTampered: tamperPlain.map((t) => t.text),
        };
      })()
    : undefined;
  const hasSecret = looksSecretBearing(`${r.description}\n${r.whenToUse ?? ""}\n${r.body}`);
  return {
    ok: true,
    value: {
      name,
      plainName,
      source: r.copy.source,
      sourcePlain: plainSkillSource(r.copy.source, r.copy.compat),
      path: r.copy.path,
      editable,
      ...(lock ? { lockReason: lock.reason, plainLockReason: lock.plain } : {}),
      ...(editable
        ? {
            description: r.description,
            ...(r.whenToUse ? { whenToUse: r.whenToUse } : {}),
            instructions: r.body,
            baseSha256: sha256Hex(r.raw),
          }
        : {}),
      plainDescription: descPlain.text,
      ...(whenPlain ? { plainWhenToUse: whenPlain.text } : {}),
      plainInstructions: bodyPlain.text,
      ...(hasSecret ? { hasSecret: true } : {}),
      ...(privateFile ? { privateFile: true } : {}),
      ...(r.copy.problem ? { problem: r.copy.problem } : {}),
      ...(imported ? { imported } : {}),
      summary: editable
        ? `Edit '${name}' (${r.copy.source}) at ${r.copy.path}. Name is fixed; saving is bound to the loaded file hash. Editing counts as no use.`
        : `Edit '${name}' (${r.copy.source}): locked — ${lock!.reason}`,
      plainSummary: editable
        ? `Change the words of “${plainName}” (${plainSkillSource(r.copy.source, r.copy.compat)}). Its name stays the same. Saving runs nothing and counts as no use.`
        : lock!.plain,
    },
  };
}

/**
 * Rebuild SKILL.md with new description/when/body, preserving every
 * other frontmatter line (unknown keys, comments, folded blocks)
 * verbatim. Name/description/when blocks are replaced wholesale.
 */
export function rebuildSkillMarkdown(raw: string, name: string, description: string, whenToUse: string, body: string): string {
  if (typeof raw !== "string") raw = "";
  if (typeof name !== "string") name = "";
  if (typeof description !== "string") description = "";
  if (typeof whenToUse !== "string") whenToUse = "";
  if (typeof body !== "string") body = "";
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const lines = fm ? fm[1]!.split(/\r?\n/) : [];
  const preserved: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^(?:name|description|when-to-use|whenToUse|when_to_use):/.test(line)) {
      // Skip the key line plus its folded/indented continuation.
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) i++;
      continue;
    }
    preserved.push(line);
  }
  while (preserved.length && !preserved[0]!.trim()) preserved.shift();
  while (preserved.length && !preserved[preserved.length - 1]!.trim()) preserved.pop();
  const head = [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    ...(whenToUse ? [`when-to-use: ${whenToUse}`] : []),
    ...preserved,
    "---",
    "",
  ];
  return `${head.join("\n")}${body.trim()}\n`;
}

function atomicWrite(path: string, content: string): void {
  const tmp = join(dirname(path), `.${randomUUID()}.ra-edit.tmp`);
  try {
    writeFileSync(tmp, content, { encoding: "utf-8", flag: "wx" });
    try {
      chmodSync(tmp, statSync(path).mode & 0o777);
    } catch { /* new file or stat race: default mode is fine */ }
    renameSync(tmp, path);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw e;
  }
}

/** Save an edited skill. Any refusal leaves the file byte-identical. */
export function saveBoardSkillEdit(input: unknown, opts: BoardSkillEditOptions = {}): SkillEditOutcome<SkillEditResult> {
  const check = checkInput(input, "save");
  if (!check.ok) return check.outcome;
  const { name, mode, body } = check;
  const plainName = plainDisplayName(name, "A saved skill");
  const norm = normalizeEditOptions(opts);
  if (norm.busy()) {
    return fail(409, "skill_edit_busy", `a Board run/workflow is active — skill edits refuse while ${BRAND.proseName} is working; stop it or let it finish, then save again`, `${BRAND.proseName} is working on something you started here right now. Let it finish, or press Stop first, then save the skill. Nothing was changed.`);
  }
  const description = typeof body.description === "string" ? oneLine(body.description) : "";
  const whenToUse = typeof body.whenToUse === "string" ? oneLine(body.whenToUse) : "";
  const instructions = typeof body.instructions === "string" ? body.instructions.trim() : "";
  const baseSha256 = typeof body.baseSha256 === "string" ? body.baseSha256 : "";
  if (!baseSha256) {
    return fail(400, "skill_edit_base_required", `skill edit save needs baseSha256 from the load step — open the editor again so ${BRAND.proseName} can bind the save to the file you saw`, `${BRAND.proseName} needs to open the skill again before saving, so it can be sure it is changing the words you saw. Nothing was changed.`);
  }
  if (!description) {
    return fail(400, "skill_edit_description_required", "description is required (one line, shown on the skill card)", "Say what the skill does in one line — that line is what you will see on its card. Nothing was changed.");
  }
  if (description.length > SKILL_EDIT_LINE_CAP) {
    return fail(400, "skill_edit_description_too_long", `description is ${description.length} chars; ${SKILL_EDIT_LINE_CAP} is the most`, `That one line is too long (${description.length} characters; ${SKILL_EDIT_LINE_CAP} is the most). Keep it to the job it does. Nothing was changed.`);
  }
  if (whenToUse.length > SKILL_EDIT_LINE_CAP) {
    return fail(400, "skill_edit_when_too_long", `when-to-use is ${whenToUse.length} chars; ${SKILL_EDIT_LINE_CAP} is the most`, `The “when to use it” line is too long (${whenToUse.length} characters; ${SKILL_EDIT_LINE_CAP} is the most). Nothing was changed.`);
  }
  if (!instructions) {
    return fail(400, "skill_edit_instructions_required", "instructions are required — a skill with no instructions does nothing", `Write the instructions ${BRAND.proseName} should follow when it uses this skill — the steps, in your own words. Nothing was changed.`);
  }
  if (instructions.length > SKILL_EDIT_INSTRUCTIONS_CAP) {
    return fail(400, "skill_edit_instructions_too_long", `instructions are ${instructions.length} chars; ${SKILL_EDIT_INSTRUCTIONS_CAP} is the most ${BRAND.proseName} will read from one skill`, `Those instructions are too long (${instructions.length} characters; ${SKILL_EDIT_INSTRUCTIONS_CAP} is the most ${BRAND.proseName} will read from one skill). Split the job into two skills, or trim the detail. Nothing was changed.`);
  }
  let r;
  try {
    r = resolveWinning(name, norm);
  } catch (e) {
    if (e instanceof SkillRemoveError) return fail(422, "skill_edit_too_large", e.message, "That skills folder has too many entries for the editor to check completely, so nothing was opened or changed. Trim that folder, then try again.");
    throw e;
  }
  if (!r) {
    return fail(404, "skill_edit_unknown", `no skill named '${name}' (bundled, user, or project) — it may have been removed`, `${BRAND.proseName} could not find that skill — it may have been removed. Reload the page to see the current list. Nothing was changed.`);
  }
  const lock = lockFor(r, mode, plainName);
  if (lock) {
    return fail(422, "skill_edit_locked", lock.reason, lock.plain);
  }
  if (sha256Hex(r.raw) !== baseSha256) {
    return fail(409, "skill_edit_changed", `'${r.copy.path}' changed on disk since the editor loaded it — save refused so nothing is overwritten unseen. Reopen the editor to see the current words.`, `“${plainName}” changed on this computer since you opened it, so ${BRAND.proseName} will not save over words you have not seen. Close the editor and open it again to see the current words. Nothing was changed.`);
  }
  const prevText = `${r.description}\n${r.whenToUse ?? ""}\n${r.body}`;
  const nextText = `${description}\n${whenToUse}\n${instructions}`;
  if (!noNewSecrets(prevText, nextText)) {
    return fail(422, "skill_edit_secret_refused", `the edited text introduces a new secret-looking value (password, key, or token). Skill text is shown to the model when the skill is used, so ${BRAND.proseName} will not save a new secret into one. Existing secret-looking text may be preserved or removed in Advanced, never added.`, `The new words look like they contain a secret — a password, key, or token. Skills are shown to the AI when used, so ${BRAND.proseName} will not save secrets into one. Take the secret out and describe where ${BRAND.proseName} should find it instead. Nothing was changed.`);
  }
  const content = rebuildSkillMarkdown(r.raw, name, description, whenToUse, instructions);
  try {
    // Re-check the binding immediately before the rename window.
    // Bounded like the load read: a file grown huge since load fails
    // closed as "changed", never buffered whole (W1-m 2026-12-21).
    const recheck = readTextFileBounded(r.copy.path, SKILL_MD_MAX_BYTES);
    if (!recheck.ok || sha256Hex(recheck.text) !== baseSha256) {
      return fail(409, "skill_edit_changed", `'${r.copy.path}' changed on disk since the editor loaded it — save refused.`, `“${plainName}” changed on this computer since you opened it, so ${BRAND.proseName} will not save over words you have not seen. Nothing was changed.`);
    }
    atomicWrite(r.copy.path, content);
  } catch {
    return fail(500, "skill_edit_failed", `writing '${r.copy.path}' failed — the skill file was left as it was`, "Saving that skill failed on this computer, and the skill was left as it was. Try again, or edit the file by hand.");
  }
  // Imported: annotate user-modified; never refresh recorded hashes.
  let importedEdited = false;
  let annotateWarning = "";
  const skillDir = dirname(r.copy.path);
  const manifest = readImportManifest(skillDir);
  if (manifest) {
    try {
      const now = new Date(norm.now()).toISOString();
      atomicWrite(join(skillDir, IMPORT_MANIFEST), `${JSON.stringify({
        ...manifest,
        editedAt: now,
        editedBy: norm.editedBy,
        editCount: (manifest.editCount ?? 0) + 1,
      }, null, 2)}\n`);
      importedEdited = true;
    } catch {
      annotateWarning = " The provenance note could not be updated, but the changed-since-import flag still shows honestly.";
    }
  }
  const importedNote = manifest
    ? ` This skill was imported, so it is now marked as changed by you since import — ${BRAND.proseName} no longer presents it as the pristine imported copy.`
    : "";
  return {
    ok: true,
    value: {
      name,
      plainName,
      source: r.copy.source,
      path: r.copy.path,
      sha256: sha256Hex(content),
      ...(importedEdited ? { importedEdited: true } : {}),
      message: `Saved '${name}' (${r.copy.source}) at ${r.copy.path}.${importedNote}${annotateWarning} Editing counts as no use.`,
      plainMessage: `Saved “${plainName}”. ${BRAND.proseName} will follow the new words next time you use it.${importedNote}${annotateWarning} Saving ran nothing and counts as no use.`,
    },
  };
}
