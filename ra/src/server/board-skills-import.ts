// Board "Add a skill" (P9 queue, 2026-12-13) — starter-friendly skill
// import in the web UI, reusing the CLI contract exactly. Mirrors the
// workflow launcher / Board undo contract:
//
//   preview → paste a SKILL.md or give an https URL; RA validates the
//             full contract (skills-import.ts — no weaker second
//             validator), fetches+hashes URL bytes BEFORE install, and
//             describes in plain words what would be added: name, what
//             it does, where it came from, short sha256, collision /
//             shadowing and untrusted warnings named. Mutates nothing.
//   confirm → one-time token only (the client can never name a path,
//             cwd, or target directory). The token is bound to the
//             previewed content hash + target + force flag, and the
//             previewed bytes are cached server-side, so confirm
//             installs exactly what was previewed — URL confirm never
//             re-fetches. Deny / expiry / changed collision state /
//             replay install NOTHING, each named.
//   force   → a collision preview issues NO token. The page must show
//             a checkbox naming what would be replaced and re-preview
//             with force; only then is a token issued, bound to force.
//
// Target is the user skills dir by default (same as the CLI); the
// project target is derived from the daemon cwd only. Single-file
// only (paste/URL carry no scripts — multi-file skills stay terminal
// folder import). Secrets in pasted/fetched content are vibeguard-
// redacted before display and warned about; credential URLs are
// refused un-echoed. While a Board run/workflow is active both steps
// refuse 409. No model calls; network only to the URL the user gave,
// under the CLI's https/loopback/redirect/archive policy.

import { createHash, randomUUID } from "node:crypto";
import { BRAND } from "../brand.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { stripSecrets } from "../promptup-project.ts";
import { skillBody } from "../skills.ts";
import {
  fetchSkillFromUrl,
  IMPORT_CAPS,
  installSkillMdBytes,
  probeSkillCollision,
  SkillImportError,
  validateSkillMdBytes,
  type SkillFetcher,
} from "../skills-import.ts";
import { sha256Hex } from "../skills-provenance.ts";
import { streamFileIntoHash } from "./bounded-json.ts";
import { plainApprovalText, plainDisplayName, plainImportedSource, plainMessageText, plainQuotedSlugs, plainSkillDescription, plainSkillSource, plainSkillWhenToUse } from "./plain-words.ts";

export const SKILL_IMPORT_TOKEN_TTL_MS = 10 * 60_000;
/** Body text shown in a preview (redacted); the rest is counted. */
export const SKILL_IMPORT_BODY_PREVIEW_CHARS = 800;
const MAX_PENDING_TOKENS = 8;
/** Fields a client may never use to name a filesystem location. */
const PATH_FIELDS = ["path", "targetDir", "dir", "directory", "cwd", "home", "installedPath", "destination", "folder"];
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


export type SkillImportTarget = "user" | "project";

export interface SkillImportCollision {
  kind: "existing" | "refused" | "target";
  /** Source of the skill already claiming the name, when known. */
  source?: string;
  path: string;
  /** Plain words: what adding would do to the existing skill. */
  plain: string;
  /** Plain words naming exactly what the force checkbox replaces. */
  replacesPlain: string;
  /** Raw broken-copy problem (advanced detail; starter plain omits it). */
  problem?: string;
}

export interface SkillImportPreview {
  name: string;
  /** Starter name: plain words, never a raw slug. */
  plainName: string;
  /** What it does, secret-redacted before display. */
  description: string;
  /** Starter description: path tokens in plain words. */
  plainDescription: string;
  whenToUse?: string;
  /** Starter when-to-use: path tokens in plain words. */
  plainWhenToUse?: string;
  sourceKind: "paste" | "url";
  /** Plain words: where it came from (URL query/fragment redacted). */
  sourcePlain: string;
  sourceUrl?: string;
  finalUrl?: string;
  redirects?: number;
  bytes: number;
  sha256: string;
  sha256Short: string;
  target: SkillImportTarget;
  targetPlain: string;
  /** Raw target directory (advanced detail; never client-supplied). */
  targetDir: string;
  collision: SkillImportCollision | null;
  /** True when a collision needs the explicit replace confirmation. */
  requiresForce: boolean;
  force: boolean;
  /** Warnings (advanced; collision warning may carry raw problem). */
  warnings: string[];
  /** Starter warnings: no raw problem text, no raw address. */
  plainWarnings: string[];
  /** True when plain words replaced a secret-looking file name. */
  privateFile?: boolean;
  /** Secret-looking values hidden in this preview (vibeguard count). */
  secretCount: number;
  /** First body chars, redacted; `bodyTruncated` labels the cap. */
  bodyPreview: string;
  /** Starter body preview: path tokens in plain words. */
  plainBodyPreview: string;
  bodyTruncated: boolean;
  /** Single-file import carries no scripts, ever. */
  scripts: string[];
  summary: string;
  /** Starter preview sentence: skill name in plain words. */
  plainSummary: string;
}

export interface SkillImportBoardResult {
  name: string;
  installedPath: string;
  source: string;
  sourceKind: "paste" | "url";
  target: SkillImportTarget;
  warnings: string[];
  /** Starter warnings: paths/addresses in plain words. */
  plainWarnings: string[];
  /** True when plain words replaced a secret-looking file name. */
  privateFile?: boolean;
  message: string;
  /** Starter result sentence: skill name in plain words. */
  plainMessage: string;
}

export type SkillImportOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string; message: string; detail?: string };

function fail<T>(status: number, error: string, message: string, detail?: string): SkillImportOutcome<T> {
  return { ok: false, status, error, message, ...(detail ? { detail } : {}) };
}

/** CLI refusal → plain words for starter + raw detail for advanced. */
function plainRefusal(e: SkillImportError): { status: number; message: string; detail: string } {
  const detail = stripSecrets(e.message).text;
  let plain = detail
    .replace(/^ra skills import:\s*/, "")
    .replace(/\s*\(nothing installed\)\.?$/, "")
    .replace(/\s*— refusing$/, "");
  plain = plain
    .replace(/Re-run with --force if that is what you mean/, "Check it again and tick the replace box if that is what you mean")
    .replace(/\bra skills import <https-url> \[--yes\]/, "the link check above")
    .replace(/\bra skills import <folder>/, "the folder check in your terminal");
  plain = plainQuotedSlugs(plainMessageText(plain).text, "a saved skill");
  plain = plain.charAt(0).toUpperCase() + plain.slice(1);
  if (!/[.!?]$/.test(plain)) plain += ".";
  plain += " Nothing was added.";
  const status = e.kind === "usage" ? 400 : e.kind === "collision" ? 409 : e.kind === "declined" ? 409 : 422;
  return { status, message: plain, detail };
}

export interface BoardSkillImportOptions {
  cwd: string;
  /** Home dir for the user skills target (tests; default RA_PLUGIN_HOME seam). */
  home?: string;
  bundledDir?: string;
  /** True while a Board run/workflow owns the project. */
  busy?: () => boolean;
  now?: () => number;
  tokenTtlMs?: number;
  /** Injectable fetcher for URL preview; tests use recorded/loopback only. */
  fetcher?: SkillFetcher;
  timeoutMs?: number;
  /** Provenance label for paste imports (default Board; TUI passes its own). */
  pasteSource?: string;
}

interface PendingToken {
  name: string;
  data: Buffer;
  sha256: string;
  source: string;
  sourceKind: "paste" | "url";
  finalUrl?: string;
  redirects: number;
  target: SkillImportTarget;
  force: boolean;
  /** Collision state at preview; any change at confirm refuses. */
  collisionMark: string;
  expiresAt: number;
}

export class BoardSkillImportManager {
  private readonly cwd: string;
  private readonly home?: string;
  private readonly bundledDir?: string;
  private readonly busyFn: () => boolean;
  private readonly nowFn: () => number;
  private readonly ttlMs: number;
  private readonly fetcher?: SkillFetcher;
  private readonly timeoutMs?: number;
  private readonly pasteSource: string;
  private readonly tokens = new Map<string, PendingToken>();

  constructor(opts: BoardSkillImportOptions) {
    this.cwd = validDir(snapField(opts, "cwd")) ?? "";
    this.home = validDir(snapField(opts, "home"));
    this.bundledDir = validDir(snapField(opts, "bundledDir"));
    this.busyFn = busyFnOf(snapField(opts, "busy"));
    this.nowFn = nowFnOf(snapField(opts, "now"));
    this.ttlMs = ttlOf(snapField(opts, "tokenTtlMs"), SKILL_IMPORT_TOKEN_TTL_MS);
    // A present-but-unusable fetcher stays: the import core refuses
    // it by name — dropping it would silently enable real fetching.
    this.fetcher = snapField(opts, "fetcher") as SkillFetcher | undefined;
    const timeoutMs = snapField(opts, "timeoutMs");
    this.timeoutMs = typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(Math.floor(timeoutMs), 120_000) : undefined;
    const pasteSource = snapField(opts, "pasteSource");
    this.pasteSource = typeof pasteSource === "string" && pasteSource.trim()
      ? pasteSource.trim().slice(0, 80) : "pasted in the Board";
  }

  private importOpts(target: SkillImportTarget, force: boolean) {
    return {
      cwd: this.cwd,
      project: target === "project",
      force,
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

  /** Fingerprint of everything a confirm must still match. */
  private collisionMark(name: string, target: SkillImportTarget): string {
    const probe = probeSkillCollision(name, this.cwd, this.importOpts(target, false));
    let targetHash = "absent";
    const targetMd = join(probe.targetDir, "SKILL.md");
    if (probe.targetExists) {
      try {
        // W1-m residual (2026-12-21): stream the collision hash in
        // fixed chunks — digest identical to hashing the whole
        // buffer, but a hostile/huge existing SKILL.md no longer
        // buffers whole into the daemon on preview/confirm.
        if (existsSync(targetMd)) {
          const h = createHash("sha256");
          streamFileIntoHash(h, targetMd);
          targetHash = h.digest("hex");
        } else targetHash = "no-skill-md";
      } catch {
        targetHash = "unreadable";
      }
    }
    return JSON.stringify([
      probe.targetDir, probe.targetExists, targetHash,
      probe.existing?.source ?? null, probe.existing?.path ?? null,
      probe.refused?.source ?? null, probe.refused?.path ?? null, probe.refused?.problem ?? null,
    ]);
  }

  private collisionPlain(
    name: string,
    target: SkillImportTarget,
  ): { collision: SkillImportCollision | null; targetDir: string } {
    const probe = probeSkillCollision(name, this.cwd, this.importOpts(target, false));
    if (!probe.collision) return { collision: null, targetDir: probe.targetDir };
    const targetWord = target === "project" ? "this project" : "your personal skills";
    if (probe.existing) {
      const samePlace = probe.existing.path === join(probe.targetDir, "SKILL.md");
      return {
        targetDir: probe.targetDir,
        collision: {
          kind: "existing",
          source: probe.existing.source,
          path: probe.existing.path,
          plain: samePlace
            ? `You already have a skill called “${plainDisplayName(name, "a saved skill")}” in ${targetWord}. Adding this one would replace it.`
            : `A skill called “${plainDisplayName(name, "a saved skill")}” already exists — ${plainSkillSource(probe.existing.source, probe.existing.compat)}. Adding this one to ${targetWord} would ${target === "project" || probe.existing.source === "bundled" ? "hide the existing one behind the new one" : "be hidden behind the existing one"} — ${BRAND.proseName} never does that silently.`,
          replacesPlain: samePlace
            ? `replace the existing “${plainDisplayName(name, "a saved skill")}” skill in ${targetWord}`
            : `add “${plainDisplayName(name, "a saved skill")}” to ${targetWord} even though ${plainSkillSource(probe.existing.source, probe.existing.compat)} with that name exists`,
        },
      };
    }
    if (probe.refused) {
      return {
        targetDir: probe.targetDir,
        collision: {
          kind: "refused",
          source: probe.refused.source,
          path: probe.refused.path,
          problem: stripSecrets(probe.refused.problem).text,
          plain: `A broken skill folder already claims the name “${plainDisplayName(name, "a saved skill")}”. Adding this one may stay unreachable until that folder is fixed or removed.`,
          replacesPlain: `add “${plainDisplayName(name, "a saved skill")}” to ${targetWord} even though a broken folder claims that name`,
        },
      };
    }
    return {
      targetDir: probe.targetDir,
      collision: {
        kind: "target",
        path: probe.targetDir,
        plain: `A folder for “${plainDisplayName(name, "a saved skill")}” already exists in ${targetWord}. Adding this one would replace what is in it.`,
        replacesPlain: `replace the existing “${plainDisplayName(name, "a saved skill")}” folder in ${targetWord}`,
      },
    };
  }

  /**
   * Validate + describe what would be added; mutates nothing. Issues a
   * one-time confirm token unless a collision still needs the explicit
   * replace confirmation (then `token` is absent and the page must
   * re-preview with force after the checkbox).
   */
  async preview(input: unknown): Promise<
    SkillImportOutcome<{ preview: SkillImportPreview; token?: string; expiresAt?: number }>
  > {
    if (this.busyFn()) {
      return fail(409, "skill_import_busy", `${BRAND.proseName} is working on something you started here right now. Let it finish, or press Stop first, then add the skill. Nothing was added.`);
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return fail(400, "skill_import_input_required", "Paste the skill text, or give a link to a SKILL.md file, then press Check it first. Nothing was added.");
    }
    const snapped = snapshotInput(input, ["kind", "target", "force", "text", "url"]);
    if (!snapped) return fail(400, "skill_import_input_unreadable", "That request was not readable. Nothing was added.");
    if (snapped.pathField) {
      return fail(400, "skill_import_path_refused", `This page never takes a folder or file location from the browser — ${BRAND.proseName} chooses where skills live on this computer. Nothing was added.`, `client-supplied '${snapped.pathField}' refused`);
    }
    const body = snapped.body;
    const kind = body.kind;
    if (kind !== "paste" && kind !== "url") {
      return fail(400, "skill_import_kind_required", "Choose one: paste the skill text, or give a link to a SKILL.md file. Nothing was added.");
    }
    const target: SkillImportTarget = body.target === undefined ? "user" : (body.target as SkillImportTarget);
    if (target !== "user" && target !== "project") {
      return fail(400, "skill_import_target_invalid", "A skill can be added for you in every project, or only for this project — pick one of those. Nothing was added.");
    }
    if (body.force !== undefined && typeof body.force !== "boolean") {
      return fail(400, "skill_import_force_invalid", "That request was not readable. Nothing was added.");
    }
    const force = body.force === true;

    let data: Buffer;
    let source: string;
    let sourcePlain: string;
    let sourceUrl: string | undefined;
    let finalUrl: string | undefined;
    let redirects = 0;
    try {
      if (kind === "paste") {
        if (typeof body.text !== "string" || !body.text.trim()) {
          return fail(400, "skill_import_text_required", "Paste the whole SKILL.md text first — it starts with a small header naming the skill, then the instructions. Nothing was added.");
        }
        data = Buffer.from(body.text, "utf-8");
        if (data.length > IMPORT_CAPS.skillMdBytes) {
          return fail(422, "skill_import_too_large", `That pasted text is ${data.length.toLocaleString()} bytes; a skill file can be at most ${IMPORT_CAPS.skillMdBytes.toLocaleString()} bytes. Trim it down, or add the skill folder from your terminal instead. Nothing was added.`);
        }
        source = this.pasteSource;
        sourcePlain = "pasted by you just now";
      } else {
        if (typeof body.url !== "string" || !body.url.trim()) {
          return fail(400, "skill_import_url_required", "Paste a link to a SKILL.md file first. Nothing was added.");
        }
        const url = body.url.trim();
        if (url.length > 2048) {
          return fail(400, "skill_import_url_too_long", "That link is too long to be a skill link. Nothing was added.");
        }
        // Credential URLs are refused here too, un-echoed, before any
        // fetch or logging path could repeat them.
        if (/^[a-z][a-z0-9+.-]*:\/\/[^/\s@]+@/i.test(url)) {
          return fail(400, "skill_import_credential_url", `That link carries a password inside it, so ${BRAND.proseName} will not use it — secrets never get saved with a skill. Use a plain https link instead. Nothing was added.`);
        }
        const fetched = await fetchSkillFromUrl(url, {
          ...(this.fetcher ? { fetcher: this.fetcher } : {}),
          ...(this.timeoutMs ? { timeoutMs: this.timeoutMs } : {}),
        });
        data = fetched.data;
        source = fetched.sourceUrl;
        sourceUrl = fetched.sourceUrl;
        finalUrl = fetched.finalUrl;
        redirects = fetched.redirects;
        sourcePlain = redirects
          ? `fetched from ${plainImportedSource(fetched.finalUrl, this.home).text} (the link you gave redirected ${redirects} time${redirects === 1 ? "" : "s"}; advanced mode shows the exact address)`
          : `fetched from ${plainImportedSource(fetched.finalUrl, this.home).text} (advanced mode shows the exact address)`;
      }
    } catch (e) {
      if (e instanceof SkillImportError) {
        const r = plainRefusal(e);
        return fail(r.status, `skill_import_${e.kind}`, r.message, r.detail);
      }
      return fail(503, "skill_import_unavailable", `${BRAND.proseName} could not check that skill just now. Nothing was added — try again in a moment.`);
    }

    let validated;
    try {
      validated = validateSkillMdBytes(data!, kind === "url" ? finalUrl! : "the pasted text");
    } catch (e) {
      if (e instanceof SkillImportError) {
        const r = plainRefusal(e);
        return fail(r.status, `skill_import_${e.kind}`, r.message, r.detail);
      }
      throw e;
    }

    const rawText = data!.toString("utf-8");
    const secrets = stripSecrets(rawText);
    const description = stripSecrets(validated.description).text;
    const whenToUse = validated.whenToUse ? stripSecrets(validated.whenToUse).text : undefined;
    const bodyText = stripSecrets(skillBody(rawText)).text.trim();
    const { collision, targetDir } = this.collisionPlain(validated.name, target);
    const requiresForce = Boolean(collision) && !force;

    const warnings: string[] = [
      `${BRAND.proseName} did not write this skill and cannot vouch for it. Read it before you rely on it; ${BRAND.proseName} treats added skills as untrusted and never runs any scripts for them.`,
      "Only the instruction file comes with this — no scripts or extra files. Skills with extra files are added from the terminal folder import instead.",
    ];
    if (secrets.redactions > 0) {
      warnings.push(
        `This skill contains ${secrets.redactions} secret-looking value${secrets.redactions === 1 ? "" : "s"}. ${secrets.redactions === 1 ? "It was" : "They were"} hidden in this preview, but adding the skill saves the exact text ${kind === "paste" ? "you pasted" : "that was fetched"}, secrets included. Remove ${secrets.redactions === 1 ? "it" : "them"} first unless you truly mean to keep ${secrets.redactions === 1 ? "it" : "them"} there.`,
      );
    }
    if (collision) warnings.push(collision.problem ? `${collision.plain} (${collision.source}: ${collision.problem})` : collision.plain);
    if (redirects > 0) {
      warnings.push(`The link redirected ${redirects} time${redirects === 1 ? "" : "s"} before reaching the skill file. The final address above is where the words actually came from.`);
    }
    const plainWarnings = warnings.map((w) =>
      collision && w.startsWith(collision.plain) ? collision.plain : plainMessageText(w, this.home).text,
    );
    const descPlain = plainSkillDescription(validated.name, description, this.home);
    const whenPlain = whenToUse ? plainSkillWhenToUse(validated.name, whenToUse, this.home) : null;
    const bodyPreview = bodyText.slice(0, SKILL_IMPORT_BODY_PREVIEW_CHARS);
    const bodyPlain = plainApprovalText(bodyPreview, this.home);
    const privateFile = descPlain.privateFile || Boolean(whenPlain?.privateFile) || bodyPlain.privateFile;

    const preview: SkillImportPreview = {
      name: validated.name,
      plainName: plainDisplayName(validated.name, "A saved skill"),
      description,
      plainDescription: descPlain.text,
      ...(whenToUse ? { whenToUse, plainWhenToUse: whenPlain!.text } : {}),
      sourceKind: kind,
      sourcePlain,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(finalUrl ? { finalUrl } : {}),
      ...(kind === "url" ? { redirects } : {}),
      bytes: validated.bytes,
      sha256: validated.sha256,
      sha256Short: validated.sha256.slice(0, 12),
      target,
      targetPlain: target === "project" ? "only this project" : "your personal skills, for every project",
      targetDir,
      collision,
      requiresForce,
      force,
      warnings,
      plainWarnings,
      ...(privateFile ? { privateFile: true } : {}),
      secretCount: secrets.redactions,
      bodyPreview,
      plainBodyPreview: bodyPlain.text,
      bodyTruncated: bodyText.length > SKILL_IMPORT_BODY_PREVIEW_CHARS,
      scripts: [],
      ...(() => {
        const sentence = (shown: string) => requiresForce
          ? `\u201c${shown}\u201d is ready to check, but the name is already taken — read the warning below and tick the box only if replacing is what you mean. Nothing is added yet.`
          : `Adding \u201c${shown}\u201d to ${target === "project" ? "this project" : "your personal skills"} — nothing is added until you press the add button below.`;
        return { summary: sentence(validated.name), plainSummary: sentence(plainDisplayName(validated.name, "a saved skill")) };
      })(),
    };

    if (requiresForce) return { ok: true, value: { preview } };

    this.prune();
    const token = randomUUID();
    const expiresAt = this.nowFn() + this.ttlMs;
    this.tokens.set(token, {
      name: validated.name,
      data: data!,
      sha256: validated.sha256,
      source: source!,
      sourceKind: kind,
      ...(finalUrl ? { finalUrl } : {}),
      redirects,
      target,
      force,
      collisionMark: this.collisionMark(validated.name, target),
      expiresAt,
    });
    return { ok: true, value: { preview, token, expiresAt } };
  }

  /** Confirm with the preview token. Any mismatch installs nothing. */
  confirm(token: unknown): SkillImportOutcome<SkillImportBoardResult> {
    if (typeof token !== "string" || !token || token.length > 128) {
      return fail(400, "skill_import_token_required", "Adding a skill needs the check-first step above — press Check it first, read the preview, then add. Nothing was added.");
    }
    const pending = this.tokens.get(token);
    if (!pending) {
      return fail(404, "skill_import_unknown", "That add approval is not waiting — it may have been used, cancelled, or never issued. Nothing was added. Check the skill again to see a fresh preview.");
    }
    if (pending.expiresAt <= this.nowFn()) {
      this.tokens.delete(token);
      return fail(410, "skill_import_expired", `That preview expired (10 minutes), so ${BRAND.proseName} will not add from it. Nothing was added. Check the skill again to see a fresh preview.`);
    }
    if (this.busyFn()) {
      // Approval kept, mirroring workflow launch / undo: retry after Stop.
      return fail(409, "skill_import_busy", `${BRAND.proseName} is working on something you started here right now. Let it finish, or press Stop first — your add approval is kept until it expires. Nothing was added.`);
    }
    // One-time: consumed whatever happens next, so it cannot replay.
    this.tokens.delete(token);
    if (sha256Hex(pending.data) !== pending.sha256) {
      return fail(409, "skill_import_changed", `The checked skill text no longer matches what you approved, so ${BRAND.proseName} added nothing. Check it again to see a fresh preview.`);
    }
    if (this.collisionMark(pending.name, pending.target) !== pending.collisionMark) {
      return fail(409, "skill_import_changed", "What already exists under that skill name changed since the preview, so adding now would not match what you approved. Nothing was added. Check the skill again to see a fresh preview.");
    }
    try {
      const result = installSkillMdBytes({
        data: pending.data,
        source: pending.source,
        sourceKind: pending.sourceKind,
        ...(pending.finalUrl ? { finalUrl: pending.finalUrl } : {}),
        warnings: pending.redirects
          ? [`followed ${pending.redirects} redirect${pending.redirects === 1 ? "" : "s"}; final URL ${pending.finalUrl}`]
          : [],
        cwd: this.cwd,
        opts: this.importOpts(pending.target, pending.force),
      });
      return {
        ok: true,
        value: {
          name: result.name,
          installedPath: result.installedPath,
          source: result.source,
          sourceKind: pending.sourceKind,
          target: pending.target,
          warnings: result.warnings.map((w) => stripSecrets(w).text),
          plainWarnings: result.warnings.map((w) => plainMessageText(stripSecrets(w).text, this.home).text),
          ...(result.warnings.some((w) => plainMessageText(stripSecrets(w).text, this.home).privateFile)
            ? { privateFile: true }
            : {}),
          ...(() => {
            const sentence = (shown: string) => `Added \u201c${shown}\u201d to ${pending.target === "project" ? "this project" : "your personal skills"}. It is in the list ${pending.target === "project" ? "for this project" : "above"} now, labelled with where it came from. ${BRAND.proseName} treats it as untrusted and never runs scripts for it.`;
            return { message: sentence(result.name), plainMessage: sentence(plainDisplayName(result.name, "a saved skill")) };
          })(),
        },
      };
    } catch (e) {
      if (e instanceof SkillImportError) {
        const r = plainRefusal(e);
        return fail(r.status, `skill_import_${e.kind}`, r.message, r.detail);
      }
      return fail(500, "skill_import_failed", "Adding that skill failed on this computer, and nothing was half-added. Check the skill again, or add it from your terminal with ra skills import.");
    }
  }

  /** Invalidate a preview token ("Cancel — add nothing"). */
  deny(token: unknown): boolean {
    if (typeof token !== "string" || !token || token.length > 128) return false;
    return this.tokens.delete(token);
  }
}
