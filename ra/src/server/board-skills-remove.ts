// Board "Remove a skill" (P9 queue, 2026-12-13) — starter-friendly
// skill removal in the web UI, reusing the CLI contract exactly
// (skills-remove.ts — no weaker second path). Mirrors the Board
// import / undo contract:
//
//   preview → the client names a skill (and optionally its origin:
//             user/project — never a path). RA enumerates every copy,
//             refuses bundled/compat/symlink copies by name, and
//             describes in plain words what would be removed: what it
//             does, where it lives, where it came from (provenance +
//             tamper flags), real usage counts, and — stated before
//             confirm — what is underneath: removing the visible copy
//             reveals the next one, and RA will use that instead.
//             Mutates nothing.
//   confirm → one-time token only, bound to name + origin + folder +
//             content identity. Deny / expiry / changed content /
//             replay remove NOTHING, each named. While a Board
//             run/workflow is active both steps refuse 409 (confirm
//             keeps the approval, like import/undo).
//   usage   → telemetry history is kept and labelled, never deleted
//             with the skill: real counts stay real.
//
// Starter copy is plain words; advanced adds raw path/origin/sha.
// Secrets in skill descriptions/provenance are vibeguard-redacted
// before display. No model calls, no network.

import { randomUUID } from "node:crypto";
import { BRAND } from "../brand.ts";
import { stripSecrets } from "../promptup-project.ts";
import {
  executeSkillRemoval,
  planSkillRemoval,
  SkillRemoveError,
  type SkillCopy,
  type SkillRemovalPlan,
  type SkillRemoveOrigin,
} from "../skills-remove.ts";
import type { SkillSource } from "../skills.ts";
import { plainDisplayName, plainFileList, plainFileName, plainImportedSource, plainSkillDescription, plainSkillSource, plainTampered, plainWhen } from "./plain-words.ts";

export const SKILL_REMOVE_TOKEN_TTL_MS = 10 * 60_000;
const MAX_PENDING_TOKENS = 8;
/** Fields a client may never use to name a filesystem location. */
const PATH_FIELDS = ["path", "targetDir", "dir", "directory", "cwd", "home", "removedDir", "destination", "folder"];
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


export interface SkillRemoveCopyView {
  source: SkillSource;
  dir: string;
  path: string;
  description?: string;
  problem?: string;
  /** Plain words for starter (path-safe; never raw problem/description). */
  plain: string;
  /** True when the plain words replaced a secret-looking file name. */
  plainPrivateFile?: boolean;
}

export interface SkillRemovePreview {
  name: string;
  /** Starter name: plain words, never a raw slug. */
  plainName: string;
  origin: SkillRemoveOrigin;
  /** What it does, secret-redacted; absent when the copy is broken. */
  description?: string;
  /** Starter description: path tokens in plain words, secret-looking
   *  names replaced (see privateFile). Advanced keeps `description`. */
  plainDescription?: string;
  /** Why discovery refuses this copy, when it does (broken skill). */
  problem?: string;
  /** Plain words: where this copy lives. */
  livesPlain: string;
  /** Raw folder (advanced detail; never client-supplied). */
  dir: string;
  path: string;
  sha256: string;
  sha256Short: string;
  fileCount: number;
  totalBytes: number;
  /** True when this is the copy RA currently uses. */
  visible: boolean;
  /** Copies hiding this one (removing it changes nothing visible). */
  hiddenBy: SkillRemoveCopyView[];
  /** Copies underneath; the first becomes visible on removal. */
  underneath: SkillRemoveCopyView[];
  /** Plain-words shadow/reveal statement, always present. */
  shadowPlain: string;
  /** Provenance in plain words, when imported. */
  provenancePlain?: string;
  imported?: { source: string; finalUrl?: string; importedAt: string; scripts: string[]; tampered: string[] };
  /** Real usage counts, kept after removal; null = never used. */
  usage: { total: number; lastAt: string } | null;
  usagePlain: string;
  /** Raw warnings (advanced). */
  warnings: string[];
  /** Starter warnings: plain file names, no raw problem text. */
  plainWarnings: string[];
  /** True when a secret-looking file is named — UI warns both modes. */
  privateFile?: boolean;
  summary: string;
}

export interface SkillRemoveBoardResult {
  name: string;
  origin: SkillRemoveOrigin;
  removedDir: string;
  wasVisible: boolean;
  revealed: { source: SkillSource; dir: string; description?: string } | null;
  usageKept: { total: number; lastAt: string } | null;
  message: string;
  /** Starter result sentence: skill name in plain words. */
  plainMessage: string;
}

export type SkillRemoveOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; message: string; detail?: string };

function fail<T>(status: number, error: string, message: string, detail?: string): SkillRemoveOutcome<T> {
  return { ok: false, status, error, message, ...(detail ? { detail } : {}) };
}

const clean = (s: string): string => stripSecrets(s).text;

/** Where a copy lives, in starter words (shared with import collisions). */
const sourcePlain = plainSkillSource;

/** CLI refusal → plain words for starter + raw detail for advanced. */
function plainRefusal(e: SkillRemoveError, name: string): { status: number; message: string; detail: string } {
  const detail = clean(typeof e.message === "string" ? e.message.slice(0, 1000) : "");
  const shown = name && name.length <= 80 ? `\u201c${plainDisplayName(clean(name), "that skill")}\u201d` : "that skill";
  let plain: string;
  switch (e.kind) {
    case "bundled":
      plain = `${shown} is built into ${BRAND.proseName}, so it cannot be removed. You can add your own skill with the same name to cover it up instead. Nothing was removed.`;
      break;
    case "compat":
      plain = `${shown} lives in a folder ${BRAND.proseName} reads but does not look after, so ${BRAND.proseName} will not delete from there. The advanced view shows the exact folder if you want to remove it by hand. Nothing was removed.`;
      break;
    case "symlink":
      plain = `${shown} is a shortcut (a link) to a folder somewhere else, and ${BRAND.proseName} never deletes through shortcuts. Remove the link by hand if you mean it. Nothing was removed.`;
      break;
    case "not-found":
      plain = `${BRAND.proseName} cannot find a skill called ${shown} to remove. Names must match the list exactly — ${BRAND.proseName} never treats a name as a folder location. Nothing was removed.`;
      break;
    case "too-large":
      plain = `That skill folder is too large for ${BRAND.proseName} to remove safely here. The advanced view shows the exact folder to delete by hand. Nothing was removed.`;
      break;
    case "changed":
      plain = `${shown} changed since the preview, so removing now would not match what you approved. Nothing was removed. Preview again to see a fresh check.`;
      break;
    default:
      plain = `That is not a skill name ${BRAND.proseName} can match — pick a skill from the list. Nothing was removed.`;
  }
  const status = e.kind === "not-found" ? 404 : e.kind === "changed" ? 409 : e.kind === "usage" ? 400 : 422;
  return { status, message: plain, detail };
}

export interface BoardSkillRemoveOptions {
  cwd: string;
  home?: string;
  bundledDir?: string;
  busy?: () => boolean;
  now?: () => number;
  tokenTtlMs?: number;
}

interface PendingToken {
  name: string;
  origin: SkillRemoveOrigin;
  dir: string;
  identity: string;
  expiresAt: number;
}

export class BoardSkillRemoveManager {
  private readonly cwd: string;
  private readonly home?: string;
  private readonly bundledDir?: string;
  private readonly busyFn: () => boolean;
  private readonly nowFn: () => number;
  private readonly ttlMs: number;
  private readonly tokens = new Map<string, PendingToken>();

  constructor(opts: BoardSkillRemoveOptions) {
    this.cwd = validDir(snapField(opts, "cwd")) ?? "";
    this.home = validDir(snapField(opts, "home"));
    this.bundledDir = validDir(snapField(opts, "bundledDir"));
    this.busyFn = busyFnOf(snapField(opts, "busy"));
    this.nowFn = nowFnOf(snapField(opts, "now"));
    this.ttlMs = ttlOf(snapField(opts, "tokenTtlMs"), SKILL_REMOVE_TOKEN_TTL_MS);
  }

  private removeOpts(origin?: SkillRemoveOrigin) {
    return {
      cwd: this.cwd,
      ...(origin ? { origin } : {}),
      ...(this.home ? { home: this.home } : {}),
      ...(this.bundledDir ? { bundledDir: this.bundledDir } : {}),
    };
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

  private copyView(copy: SkillCopy, name: string): SkillRemoveCopyView {
    // Starter plain never carries raw problem text (it can embed a
    // filesystem path) or raw description paths — advanced keeps both.
    const desc = copy.description ? plainSkillDescription(name, clean(copy.description), this.home) : null;
    return {
      source: copy.source,
      dir: copy.dir,
      path: copy.path,
      ...(copy.description ? { description: clean(copy.description) } : {}),
      ...(copy.problem ? { problem: clean(copy.problem) } : {}),
      plain: copy.problem
        ? `${sourcePlain(copy.source, copy.compat)} that is currently broken and ${BRAND.proseName} cannot use it right now`
        : `${sourcePlain(copy.source, copy.compat)}${desc?.text ? ` — ${desc.text.replace(/\.+$/, "")}` : ""}`,
      ...(desc?.privateFile ? { plainPrivateFile: true } : {}),
    };
  }

  private previewOf(plan: SkillRemovalPlan): SkillRemovePreview {
    const target = plan.target;
    const hiddenBy = plan.hiddenBy.map((c) => this.copyView(c, plan.name));
    const underneath = plan.underneath.map((c) => this.copyView(c, plan.name));
    let shadowPlain: string;
    if (!plan.visible && hiddenBy.length) {
      shadowPlain = `This copy is currently hidden behind ${hiddenBy[0]!.plain}. Removing it will not change which “${plainDisplayName(plan.name, "a saved skill")}” ${BRAND.proseName} uses — that stays the hidden-behind copy.`;
    } else if (underneath.length) {
      shadowPlain = `Underneath this copy is ${underneath[0]!.plain}. Removing this one reveals it: ${BRAND.proseName} will start using that copy of “${plainDisplayName(plan.name, "a saved skill")}” instead${underneath.length > 1 ? `, and ${underneath.length - 1} more cop${underneath.length === 2 ? "y sits" : "ies sit"} below that` : ""}.`;
    } else {
      shadowPlain = `There is no other copy underneath. Removing this one means ${BRAND.proseName} forgets “${plainDisplayName(plan.name, "a saved skill")}” entirely until you add it again.`;
    }
    const warnings: string[] = [];
    const plainWarnings: string[] = [];
    let privateFile = false;
    const descPlain = target.description ? plainSkillDescription(plan.name, clean(target.description), this.home) : null;
    if (descPlain?.privateFile) privateFile = true;
    const shadowCopy = !plan.visible && hiddenBy.length ? hiddenBy[0] : underneath[0];
    if (shadowCopy?.plainPrivateFile) privateFile = true;
    if (target.problem) {
      warnings.push(`This copy is currently broken and ${BRAND.proseName} refuses to use it: ${clean(target.problem)}. Removing it clears the name${underneath.length ? " and reveals the copy underneath" : ""}.`);
      plainWarnings.push(`This copy is currently broken and ${BRAND.proseName} cannot use it right now. Removing it clears the name${underneath.length ? " and reveals the copy underneath" : ""}.`);
    }
    if (target.imported) {
      for (const t of target.imported.tampered) {
        warnings.push(`Heads up: ${clean(t)}.`);
        const plain = plainTampered(clean(t), this.home);
        if (plain.privateFile) privateFile = true;
        plainWarnings.push(`Heads up: ${plain.text}.`);
      }
      if (target.imported.scripts.length) {
        warnings.push(`It carries script files (${target.imported.scripts.join(", ")}). ${BRAND.proseName} never ran them; removing the skill deletes them with the folder.`);
        if (target.imported.scripts.some((f) => plainFileName(f) === "a private file")) privateFile = true;
        plainWarnings.push(`It carries script files (${plainFileList(target.imported.scripts)}). ${BRAND.proseName} never ran them; removing the skill deletes them with the folder.`);
      }
    }
    warnings.push("Only this one skill folder is deleted. Nothing else on this computer is touched, and you can add the skill again later.");
    plainWarnings.push("Only this one skill folder is deleted. Nothing else on this computer is touched, and you can add the skill again later.");
    const sourcePlainWords = target.imported ? plainImportedSource(clean(target.imported.source), this.home) : null;
    if (sourcePlainWords?.privateFile) privateFile = true;
    const importedWhen = target.imported ? plainWhen(Date.parse(target.imported.importedAt), this.nowFn()) : "";
    const usageWhen = plan.usage ? plainWhen(Date.parse(plan.usage.lastAt), this.nowFn()) : "";
    const usage = plan.usage ? { total: plan.usage.total, lastAt: plan.usage.lastAt } : null;
    return {
      name: plan.name,
      plainName: plainDisplayName(plan.name, "A saved skill"),
      origin: plan.origin,
      ...(target.description ? { description: clean(target.description), plainDescription: descPlain!.text } : {}),
      ...(target.problem ? { problem: clean(target.problem) } : {}),
      livesPlain: plan.origin === "project" ? "in this project only" : "in your personal skills, for every project",
      dir: target.dir,
      path: target.path,
      sha256: plan.skillMdSha256,
      sha256Short: plan.skillMdSha256.slice(0, 12),
      fileCount: plan.fileCount,
      totalBytes: plan.totalBytes,
      visible: plan.visible,
      hiddenBy,
      underneath,
      shadowPlain,
      ...(target.imported
        ? {
            provenancePlain: `You added this skill — ${sourcePlainWords!.text}${importedWhen === "no date saved" ? "" : `, ${importedWhen}`}. ${BRAND.proseName} treats added skills as untrusted and never ran any scripts for it.`,
            imported: {
              source: clean(target.imported.source),
              ...(target.imported.finalUrl ? { finalUrl: clean(target.imported.finalUrl) } : {}),
              importedAt: target.imported.importedAt,
              scripts: target.imported.scripts,
              tampered: target.imported.tampered.map(clean),
            },
          }
        : {}),
      usage,
      usagePlain: usage
        ? `Used ${usage.total} time${usage.total === 1 ? "" : "s"} so far${usageWhen === "no date saved" ? "" : ` (last used ${usageWhen})`}. That history is kept, labelled with this skill's name, even after removal — real counts stay real.`
        : "Never used yet, so there is no usage history to keep.",
      warnings,
      plainWarnings,
      ...(privateFile ? { privateFile: true } : {}),
      summary: `Remove this skill? ${BRAND.proseName} will forget how to do this${plan.visible && underneath.length ? " — and start using the copy underneath instead" : ""}. You can add it again later. Nothing is removed until you press the remove button below.`,
    };
  }

  /** Describe what would be removed; mutates nothing. */
  preview(input: unknown): SkillRemoveOutcome<{ preview: SkillRemovePreview; token: string; expiresAt: number }> {
    if (this.busyFn()) {
      return fail(409, "skill_remove_busy", `${BRAND.proseName} is working on something you started here right now. Let it finish, or press Stop first, then remove the skill. Nothing was removed.`);
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return fail(400, "skill_remove_input_required", "Pick a skill from the list to remove. Nothing was removed.");
    }
    const snapped = snapshotInput(input, ["name", "origin"]);
    if (!snapped) return fail(400, "skill_remove_input_unreadable", "That request was not readable. Nothing was removed.");
    if (snapped.pathField) {
      return fail(400, "skill_remove_path_refused", `This page never takes a folder or file location from the browser — ${BRAND.proseName} finds the skill by name on this computer. Nothing was removed.`, `client-supplied '${snapped.pathField}' refused`);
    }
    const body = snapped.body;
    const name = typeof body.name === "string" ? body.name : "";
    if (body.origin !== undefined && body.origin !== "user" && body.origin !== "project") {
      return fail(400, "skill_remove_origin_invalid", "A skill copy lives either in this project or in your personal skills — pick one of those. Nothing was removed.");
    }
    const origin = body.origin as SkillRemoveOrigin | undefined;
    let plan: SkillRemovalPlan;
    try {
      plan = planSkillRemoval(name, this.removeOpts(origin));
    } catch (e) {
      if (e instanceof SkillRemoveError) {
        const r = plainRefusal(e, name);
        return fail(r.status, `skill_remove_${e.kind}`, r.message, r.detail);
      }
      return fail(503, "skill_remove_unavailable", `${BRAND.proseName} could not check that skill just now. Nothing was removed — try again in a moment.`);
    }
    this.prune();
    const token = randomUUID();
    const expiresAt = this.nowFn() + this.ttlMs;
    this.tokens.set(token, { name: plan.name, origin: plan.origin, dir: plan.target.dir, identity: plan.identity, expiresAt });
    return { ok: true, value: { preview: this.previewOf(plan), token, expiresAt } };
  }

  /** Confirm with the preview token. Any mismatch removes nothing. */
  confirm(token: unknown): SkillRemoveOutcome<SkillRemoveBoardResult> {
    if (typeof token !== "string" || !token || token.length > 128) {
      return fail(400, "skill_remove_token_required", "Removing a skill needs the check-first step above — press Remove on the skill, read the preview, then confirm. Nothing was removed.");
    }
    const pending = this.tokens.get(token);
    if (!pending) {
      return fail(404, "skill_remove_unknown", "That remove approval is not waiting — it may have been used, cancelled, or never issued. Nothing was removed. Preview the removal again to see a fresh check.");
    }
    if (pending.expiresAt <= this.nowFn()) {
      this.tokens.delete(token);
      return fail(410, "skill_remove_expired", `That preview expired (10 minutes), so ${BRAND.proseName} will not remove from it. Nothing was removed. Preview the removal again to see a fresh check.`);
    }
    if (this.busyFn()) {
      // Approval kept, mirroring import/undo: retry after Stop.
      return fail(409, "skill_remove_busy", `${BRAND.proseName} is working on something you started here right now. Let it finish, or press Stop first — your remove approval is kept until it expires. Nothing was removed.`);
    }
    // One-time: consumed whatever happens next, so it cannot replay.
    this.tokens.delete(token);
    let plan: SkillRemovalPlan;
    try {
      plan = planSkillRemoval(pending.name, this.removeOpts(pending.origin));
    } catch (e) {
      if (e instanceof SkillRemoveError) {
        const r = plainRefusal(e, pending.name);
        return fail(r.status === 404 ? 409 : r.status, "skill_remove_changed", `\u201c${plainDisplayName(pending.name, "that skill")}\u201d is no longer there as previewed, so ${BRAND.proseName} removed nothing. Preview again to see what exists now.`, r.detail);
      }
      return fail(500, "skill_remove_failed", "Removing that skill failed on this computer. Preview again to see what exists now.");
    }
    if (plan.target.dir !== pending.dir || plan.identity !== pending.identity) {
      return fail(409, "skill_remove_changed", `\u201c${plainDisplayName(pending.name, "that skill")}\u201d changed since the preview, so removing now would not match what you approved. Nothing was removed. Preview again to see a fresh check.`);
    }
    try {
      const result = executeSkillRemoval(plan, this.removeOpts(pending.origin));
      const revealed = result.revealed
        ? { source: result.revealed.source, dir: result.revealed.dir, ...(result.revealed.description ? { description: clean(result.revealed.description) } : {}), ...(result.revealed.compat ? { compat: result.revealed.compat } : {}) }
        : null;
      const usageKept = result.usageKept ? { total: result.usageKept.total, lastAt: result.usageKept.lastAt } : null;
      const sentence = (shown: string) => !result.wasVisible
        ? `Removed the hidden ${result.origin === "project" ? "project" : "personal"} copy of \u201c${shown}\u201d. The copy ${BRAND.proseName} uses is unchanged.${usageKept ? ` Its usage history (${usageKept.total} past use${usageKept.total === 1 ? "" : "s"}) is kept, labelled with the skill's name.` : ""}`
        : revealed
          ? `Removed \u201c${shown}\u201d from ${result.origin === "project" ? "this project" : "your personal skills"}. The copy underneath — ${sourcePlain(revealed.source, revealed.compat)} — is now the one ${BRAND.proseName} uses.${usageKept ? ` Usage history (${usageKept.total} past use${usageKept.total === 1 ? "" : "s"}) is kept, labelled with the skill's name.` : ""}`
          : `Removed \u201c${shown}\u201d. ${BRAND.proseName} has forgotten how to do this; you can add the skill again any time.${usageKept ? ` Its usage history (${usageKept.total} past use${usageKept.total === 1 ? "" : "s"}) is kept, labelled with the skill's name.` : ""}`;
      const message = sentence(result.name);
      const plainMessage = sentence(plainDisplayName(result.name, "a saved skill"));
      return { ok: true, value: { name: result.name, origin: result.origin, removedDir: result.removedDir, wasVisible: result.wasVisible, revealed, usageKept, message, plainMessage } };
    } catch (e) {
      if (e instanceof SkillRemoveError) {
        const r = plainRefusal(e, pending.name);
        return fail(r.status, `skill_remove_${e.kind}`, r.message, r.detail);
      }
      return fail(500, "skill_remove_failed", "Removing that skill failed on this computer, and nothing was half-removed. Preview again, or remove it from your terminal with ra skills remove.");
    }
  }

  /** Invalidate a preview token ("Cancel — keep this skill"). */
  deny(token: unknown): boolean {
    if (typeof token !== "string" || !token || token.length > 128) return false;
    return this.tokens.delete(token);
  }
}
