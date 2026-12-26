// Board "Make your own skill" (P9 queue, 2026-12-15) — starter-friendly
// skill creation in the web UI. The Board could already use, import and
// remove skills; creating one was CLI-only (`ra skills new` scaffold +
// hand-editing SKILL.md). This closes the loop without a weaker second
// path — same preview → one-time-token → confirm contract as import /
// remove / undo:
//
//   preview → the client sends plain words only (a name in plain words,
//             what it does, when to use it, the instructions — never a
//             path). RA derives the kebab-case skill name, builds the
//             exact SKILL.md, and describes in plain words where it
//             would live and what it would cover up or hide behind
//             (project copy still wins; bundled/compat copy is
//             shadowed). Secret-looking text is refused by name: a
//             skill body is sent to models when used, so secrets must
//             never be saved into one. Mutates nothing.
//   confirm → one-time token only, bound to name + content hash +
//             shadow state. Deny / expiry / changed state / replay
//             create NOTHING, each named. Never overwrites: an
//             existing personal folder of that name refuses at both
//             steps. While a Board run/workflow is active both steps
//             refuse 409 (confirm keeps the approval, like import).
//   result  → states honestly whether RA will use the new skill now
//             or a project copy still covers it. Creating a skill is
//             not a use; usage counts stay real.
//
// Personal skills only (`~/.ra/skills/<name>/SKILL.md`) for now
// (PROVISIONAL): project-target creation stays import/CLI. No model
// calls, no network, no scripts — the file is exactly the previewed
// words.

import { randomUUID } from "node:crypto";
import { BRAND } from "../brand.ts";
import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { stripSecrets } from "../promptup-project.ts";
import { discoverSkills, type SkillSource } from "../skills.ts";
import { sha256Hex } from "../skills-provenance.ts";
import { plainDisplayName, plainSkillDescription, plainSkillSource } from "./plain-words.ts";

export const SKILL_NEW_TOKEN_TTL_MS = 10 * 60_000;
const MAX_PENDING_TOKENS = 8;
/** Fields a client may never use to name a filesystem location. */
const PATH_FIELDS = ["path", "targetDir", "dir", "directory", "cwd", "home", "destination", "folder", "target"];
// W1-m (2026-12-23): delegate cores read opts/input directly — null
// opts, throwing getters, non-function/throwing busy and hostile
// input getters crashed raw; Infinity ttl never expired (proven
// live). PROVISIONAL deny/default: snapshot once, unusable dirs
// drop, throwing busy fails closed, unusable clock -> wall time,
// ttl defaults + 1h cap, unreadable input refuses by name. Normal
// behaviour identical.
const snapField = (o: unknown, k: string): unknown => {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined; }
  catch { return undefined; }
};
const validDir = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= 4096 && !v.includes("\0") ? v : undefined;
const busyFnOf = (v: unknown): (() => boolean) =>
  typeof v === "function"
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
const ttlOf = (v: unknown, def: number): number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), 60 * 60_000) : def;
const snapshotInput = (
  input: unknown,
  fields: string[],
): { body: Record<string, unknown>; pathField?: string } | null => {
  try {
    const body: Record<string, unknown> = {};
    for (const field of PATH_FIELDS) if (field in (input as object)) return { body, pathField: field };
    for (const field of fields) body[field] = (input as Record<string, unknown>)[field];
    return { body };
  } catch { return null; }
};

export const SKILL_NEW_TITLE_CAP = 120;
export const SKILL_NEW_LINE_CAP = 240;
/** Matches the skill-body injection cap (`loadSkillBody` 8,000). */
export const SKILL_NEW_INSTRUCTIONS_CAP = 8_000;
const BODY_PREVIEW_CAP = 2_000;

/**
 * Plain-words title → kebab-case skill name ("Check my Spelling!" →
 * "check-my-spelling"). Diacritics fold, everything else becomes a
 * dash, capped at the 64-char skill-name limit. Empty when the title
 * carries no letters or digits RA can name a skill with.
 */
export function skillSlugFromTitle(title: string): string {
  // W1-m: null/hostile titles crashed raw; cap before normalizing.
  if (typeof title !== "string" || !title) return "";
  const folded = title.slice(0, 4096).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  let slug = folded.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (slug.length > 64) {
    const cut = slug.slice(0, 64);
    const dash = cut.lastIndexOf("-");
    slug = (dash >= 16 ? cut.slice(0, dash) : cut).replace(/-+$/, "");
  }
  return slug;
}

export interface SkillNewPreview {
  /** Derived kebab-case skill name (advanced detail; starter shows plainName). */
  name: string;
  /** The name as the user wrote it, in plain words. */
  plainName: string;
  description: string;
  whenToUse?: string;
  /** First words of the instructions, capped; the whole file was checked. */
  bodyPreview: string;
  bodyTruncated: boolean;
  sha256: string;
  sha256Short: string;
  bytes: number;
  /** Raw folder/file (advanced detail; never client-supplied). */
  targetDir: string;
  targetPath: string;
  /** Plain words: where the new skill would live. */
  livesPlain: string;
  /** True when RA will use this copy as soon as it is created. */
  visibleAfter: boolean;
  /** Plain-words shadow/hidden statement, always present. */
  shadowPlain: string;
  /** Raw warnings (advanced). */
  warnings: string[];
  /** Starter warnings, plain words. */
  plainWarnings: string[];
  /** True when a secret-looking file is named — UI warns both modes. */
  privateFile?: boolean;
  summary: string;
  plainSummary: string;
}

export interface SkillNewBoardResult {
  name: string;
  plainName: string;
  path: string;
  /** True when this copy is the one RA uses now. */
  visible: boolean;
  message: string;
  plainMessage: string;
}

export type SkillNewOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; message: string; detail?: string };

function fail<T>(status: number, error: string, message: string, detail?: string): SkillNewOutcome<T> {
  return { ok: false, status, error, message, ...(detail ? { detail } : {}) };
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

export interface BoardSkillNewOptions {
  cwd: string;
  home?: string;
  bundledDir?: string;
  busy?: () => boolean;
  now?: () => number;
  tokenTtlMs?: number;
}

interface PendingToken {
  name: string;
  plainName: string;
  content: string;
  sha256: string;
  /** Shadow state signature the preview showed; confirm re-checks it. */
  shadowSig: string;
  expiresAt: number;
}

interface ShadowState {
  sig: string;
  visibleAfter: boolean;
  shadowPlain: string;
}

export class BoardSkillNewManager {
  private readonly cwd: string;
  private readonly home: string;
  private readonly bundledDir?: string;
  private readonly busyFn: () => boolean;
  private readonly nowFn: () => number;
  private readonly ttlMs: number;
  private readonly tokens = new Map<string, PendingToken>();

  constructor(opts: BoardSkillNewOptions) {
    this.cwd = validDir(snapField(opts, "cwd")) ?? "";
    this.home = validDir(snapField(opts, "home")) ?? validDir(process.env.RA_PLUGIN_HOME) ?? homedir();
    this.bundledDir = validDir(snapField(opts, "bundledDir"));
    this.busyFn = busyFnOf(snapField(opts, "busy"));
    this.nowFn = nowFnOf(snapField(opts, "now"));
    this.ttlMs = ttlOf(snapField(opts, "tokenTtlMs"), SKILL_NEW_TOKEN_TTL_MS);
  }

  private targetDir(name: string): string {
    return join(this.home, ".ra", "skills", name);
  }

  private prune(): void {
    const now = this.nowFn();
    for (const [token, pending] of this.tokens) {
      if (pending.expiresAt <= now) this.tokens.delete(token);
    }
    while (this.tokens.size >= MAX_PENDING_TOKENS) {
      const oldest = this.tokens.keys().next().value;
      if (oldest === undefined) break;
      this.tokens.delete(oldest);
    }
  }

  /**
   * What the new personal copy would cover up or hide behind.
   * Precedence: project > personal (~/.ra first) > compat > bundled,
   * and a broken folder still claims its name — so only a project
   * copy (valid or broken) can hide the new skill.
   */
  private shadowState(name: string, plainName: string): ShadowState {
    const { skills, diagnostics } = discoverSkills(this.cwd, {
      home: this.home,
      ...(this.bundledDir ? { bundledDir: this.bundledDir } : {}),
    });
    const visible = skills.find((s) => s.name === name);
    const broken = diagnostics.find((d) => d.name === name);
    const shown = `\u201c${plainName}\u201d`;
    if (visible?.source === "project" || broken?.source === "project") {
      const what = visible ? plainSkillSource("project") : "a broken copy that lives in this project";
      return {
        sig: `hidden:${visible?.path ?? broken!.path}`,
        visibleAfter: false,
        shadowPlain: `Heads up: this project already has ${what} called ${shown}, and project skills win. Your new personal copy would be saved, but ${BRAND.proseName} would keep using the project one here — your copy would only take over in other projects, or if the project copy is removed.`,
      };
    }
    const covered = visible ?? broken;
    if (covered) {
      const source: SkillSource = covered.source;
      return {
        sig: `shadows:${covered.path}`,
        visibleAfter: true,
        shadowPlain: `There is already ${broken && !visible ? "a broken copy" : plainSkillSource(source, covered.compat)} called ${shown}. Your new personal copy would cover it up: ${BRAND.proseName} would use yours instead, everywhere. The old copy is not deleted — remove yours later and it comes back.`,
      };
    }
    return {
      sig: "clear",
      visibleAfter: true,
      shadowPlain: `No skill called ${shown} exists yet, so ${BRAND.proseName} would start using yours as soon as you create it.`,
    };
  }

  /** Personal folder already there (any shape) → never overwrite. */
  private existingRefusal(name: string, plainName: string): SkillNewOutcome<never> | null {
    const dir = this.targetDir(name);
    let present = false;
    try {
      present = lstatSync(dir) !== undefined;
    } catch {
      present = existsSync(dir);
    }
    if (!present) return null;
    return fail(
      409,
      "skill_new_exists",
      `You already have a personal skill called \u201c${plainName}\u201d, and ${BRAND.proseName} never overwrites one. Pick a different name, or remove the old skill first. Nothing was created.`,
      `personal skill folder already exists: ${dir}`,
    );
  }

  /** Describe what would be created; mutates nothing. */
  preview(input: unknown): SkillNewOutcome<{ preview: SkillNewPreview; token: string; expiresAt: number }> {
    if (this.busyFn()) {
      return fail(409, "skill_new_busy", `${BRAND.proseName} is working on something you started here right now. Let it finish, or press Stop first, then make the skill. Nothing was created.`);
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return fail(400, "skill_new_input_required", `Give the skill a name, say what it does, and write the instructions ${BRAND.proseName} should follow. Nothing was created.`);
    }
    const snapped = snapshotInput(input, ["title", "description", "whenToUse", "instructions"]);
    if (!snapped) return fail(400, "skill_new_input_unreadable", "That request was not readable. Nothing was created.");
    if (snapped.pathField) {
      return fail(400, "skill_new_path_refused", "This page never takes a folder or file location from the browser — new skills always live in your personal skills on this computer. Nothing was created.", `client-supplied '${snapped.pathField}' refused`);
    }
    const body = snapped.body;
    const title = typeof body.title === "string" ? oneLine(body.title) : "";
    const description = typeof body.description === "string" ? oneLine(body.description) : "";
    const whenToUse = typeof body.whenToUse === "string" ? oneLine(body.whenToUse) : "";
    const instructions = typeof body.instructions === "string" ? body.instructions.trim() : "";
    if (!title) return fail(400, "skill_new_title_required", "Give the skill a name first — a few plain words, like \u201cCheck my spelling\u201d. Nothing was created.");
    if (title.length > SKILL_NEW_TITLE_CAP) return fail(400, "skill_new_title_too_long", `That name is too long (${title.length} characters; ${SKILL_NEW_TITLE_CAP} is the most). A short name is easier to pick from the list. Nothing was created.`);
    if (!description) return fail(400, "skill_new_description_required", "Say what the skill does in one line — that line is what you will see on its card. Nothing was created.");
    if (description.length > SKILL_NEW_LINE_CAP) return fail(400, "skill_new_description_too_long", `That one line is too long (${description.length} characters; ${SKILL_NEW_LINE_CAP} is the most). Keep it to the job it does. Nothing was created.`);
    if (whenToUse.length > SKILL_NEW_LINE_CAP) return fail(400, "skill_new_when_too_long", `The \u201cwhen to use it\u201d line is too long (${whenToUse.length} characters; ${SKILL_NEW_LINE_CAP} is the most). Nothing was created.`);
    if (!instructions) return fail(400, "skill_new_instructions_required", `Write the instructions ${BRAND.proseName} should follow when it uses this skill — the steps, in your own words. Nothing was created.`);
    if (instructions.length > SKILL_NEW_INSTRUCTIONS_CAP) return fail(400, "skill_new_instructions_too_long", `Those instructions are too long (${instructions.length} characters; ${SKILL_NEW_INSTRUCTIONS_CAP} is the most ${BRAND.proseName} will read from one skill). Split the job into two skills, or trim the detail. Nothing was created.`);
    // A skill body is sent to a model whenever the skill is used, so
    // secret-looking text must never be saved into one (P7).
    for (const [label, text] of [["name", title], ["what-it-does line", description], ["when-to-use line", whenToUse], ["instructions", instructions]] as const) {
      if (text && stripSecrets(text).redactions > 0) {
        return fail(422, "skill_new_secret_refused", `The ${label} looks like it contains a secret — a password, key, or token. Skills are shown to the AI when used, so ${BRAND.proseName} will not save secrets into one. Take the secret out and describe where ${BRAND.proseName} should find it instead. Nothing was created.`);
      }
    }
    const name = skillSlugFromTitle(title);
    if (!name) return fail(400, "skill_new_title_invalid", `${BRAND.proseName} could not make a skill name out of those words — try a name with ordinary letters, like \u201cCheck my spelling\u201d. Nothing was created.`);
    const plainName = plainDisplayName(title, "Your new skill");
    const exists = this.existingRefusal(name, plainName);
    if (exists) return exists;
    const content = [
      "---",
      `name: ${name}`,
      `description: ${description}`,
      ...(whenToUse ? [`when-to-use: ${whenToUse}`] : []),
      "---",
      "",
      `# ${title}`,
      "",
      instructions,
      "",
    ].join("\n");
    const shadow = this.shadowState(name, plainName);
    const descPlain = plainSkillDescription(name, description, this.home);
    const warnings: string[] = [];
    const plainWarnings: string[] = [];
    if (!instructions.includes("$ARGUMENTS")) {
      warnings.push("No $ARGUMENTS placeholder: when the skill is used with a task, the task is appended under an \"Arguments:\" label instead of landing inside the instructions.");
      plainWarnings.push("When you use this skill, whatever job you type is added at the end of these instructions. That is fine for most recipes.");
    }
    warnings.push("The skill is one SKILL.md file in your personal skills. Creating it runs nothing and counts as no use; approvals still gate every change when it is used.");
    plainWarnings.push(`Creating the skill runs nothing. When you use it later, ${BRAND.proseName} still asks before it changes anything.`);
    const sha256 = sha256Hex(content);
    const preview: SkillNewPreview = {
      name,
      plainName,
      description,
      ...(whenToUse ? { whenToUse } : {}),
      bodyPreview: instructions.slice(0, BODY_PREVIEW_CAP),
      bodyTruncated: instructions.length > BODY_PREVIEW_CAP,
      sha256,
      sha256Short: sha256.slice(0, 12),
      bytes: Buffer.byteLength(content, "utf-8"),
      targetDir: this.targetDir(name),
      targetPath: join(this.targetDir(name), "SKILL.md"),
      livesPlain: "in your personal skills, for every project",
      visibleAfter: shadow.visibleAfter,
      shadowPlain: shadow.shadowPlain,
      warnings,
      plainWarnings,
      ...(descPlain.privateFile ? { privateFile: true } : {}),
      summary: `Create skill '${name}' at ${join(this.targetDir(name), "SKILL.md")}? Nothing is created until you confirm.`,
      plainSummary: `Make the \u201c${plainName}\u201d skill? It will live in your personal skills, for every project. Nothing is created until you press the button below.`,
    };
    this.prune();
    const token = randomUUID();
    const expiresAt = this.nowFn() + this.ttlMs;
    this.tokens.set(token, { name, plainName, content, sha256, shadowSig: shadow.sig, expiresAt });
    return { ok: true, value: { preview, token, expiresAt } };
  }

  /** Confirm with the preview token. Any mismatch creates nothing. */
  confirm(token: unknown): SkillNewOutcome<SkillNewBoardResult> {
    if (typeof token !== "string" || !token || token.length > 128) {
      return fail(400, "skill_new_token_required", "Making a skill needs the check-first step above — fill in the form, press Check it first, read the preview, then confirm. Nothing was created.");
    }
    const pending = this.tokens.get(token);
    if (!pending) {
      return fail(404, "skill_new_unknown", "That create approval is not waiting — it may have been used, cancelled, or never issued. Nothing was created. Check the form again to see a fresh preview.");
    }
    if (pending.expiresAt <= this.nowFn()) {
      this.tokens.delete(token);
      return fail(410, "skill_new_expired", `That preview expired (10 minutes), so ${BRAND.proseName} will not create from it. Nothing was created. Check the form again to see a fresh preview.`);
    }
    if (this.busyFn()) {
      // Approval kept, mirroring import/remove: retry after Stop.
      return fail(409, "skill_new_busy", `${BRAND.proseName} is working on something you started here right now. Let it finish, or press Stop first — your create approval is kept until it expires. Nothing was created.`);
    }
    // One-time: consumed whatever happens next, so it cannot replay.
    this.tokens.delete(token);
    const exists = this.existingRefusal(pending.name, pending.plainName);
    if (exists) return exists;
    const shadow = this.shadowState(pending.name, pending.plainName);
    if (shadow.sig !== pending.shadowSig) {
      return fail(409, "skill_new_changed", `Another skill called \u201c${pending.plainName}\u201d appeared or changed since the preview, so creating now would not match what you approved. Nothing was created. Check the form again to see a fresh preview.`);
    }
    const dir = this.targetDir(pending.name);
    const path = join(dir, "SKILL.md");
    try {
      mkdirSync(dir, { recursive: true });
      // "wx": refuse rather than overwrite if anything raced us here.
      writeFileSync(path, pending.content, { encoding: "utf-8", flag: "wx" });
    } catch (e) {
      const code = (e as { code?: string })?.code;
      // EEXIST: the file is someone else's — never delete it.
      if (code === "EEXIST") return this.existingRefusal(pending.name, pending.plainName) ?? fail(409, "skill_new_exists", `You already have a personal skill called \u201c${pending.plainName}\u201d, and ${BRAND.proseName} never overwrites one. Nothing was created.`);
      // Any other failure may have left our partial file: remove it.
      try { rmSync(path, { force: true }); } catch { /* best effort */ }
      return fail(500, "skill_new_failed", "Creating that skill failed on this computer, and nothing was half-created. Check the form again, or make it from your terminal with ra skills new.");
    }
    // Honest result: re-discover and say whether this copy is the one
    // RA uses now (a project copy may still cover it).
    const { skills } = discoverSkills(this.cwd, {
      home: this.home,
      ...(this.bundledDir ? { bundledDir: this.bundledDir } : {}),
    });
    const visible = skills.find((s) => s.name === pending.name)?.path === path;
    const sentence = (shown: string) => visible
      ? `Made the \u201c${shown}\u201d skill. It lives in your personal skills, for every project — press Use this skill on its card whenever you want ${BRAND.proseName} to follow it.`
      : `Made the \u201c${shown}\u201d skill in your personal skills. This project has its own copy with that name, so ${BRAND.proseName} keeps using the project one here; yours takes over in other projects, or if the project copy is removed.`;
    return {
      ok: true,
      value: {
        name: pending.name,
        plainName: pending.plainName,
        path,
        visible,
        message: sentence(pending.name),
        plainMessage: sentence(pending.plainName),
      },
    };
  }

  /** Invalidate a preview token ("Cancel — create nothing"). */
  deny(token: unknown): boolean {
    if (typeof token !== "string" || !token || token.length > 128) return false;
    return this.tokens.delete(token);
  }
}
