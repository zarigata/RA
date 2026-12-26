// skills-import.ts — `ra skills import` (P9 queue: skills marketplace/
// import). Local: import a skill directory or a lone SKILL.md file from
// disk. URL (same queue, next iteration): fetch ONE SKILL.md over https
// (plain http only to loopback) with hash-before-install — the plan
// (name, description, redacted source + final URL, bytes, sha256) is
// shown and confirmed before anything lands; redirects are followed
// manually (max 5, never downgrading https), the 256 KiB cap is enforced
// while streaming, archives are refused by extension and magic bytes,
// and query strings/fragments are redacted from plan + provenance so a
// signed URL's secret never persists. No silent update channel:
// re-import hits the same collision rule as local. A lone SKILL.md
// carries no scripts — nothing executable ever arrives via URL.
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
// guessing). URL PROVISIONAL: https-only except loopback http
// (127.0.0.1/localhost/[::1]); credential URLs refused; max 5 redirects;
// 15 s overall timeout; single-file only (archives refused, multi-file
// skills stay local-import); confirmation required (TTY prompt, or
// --yes; non-TTY without --yes installs nothing).

import {
  chmodSync, existsSync, lstatSync, mkdirSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import {
  discoverSkills, parseSkillFrontmatter, skillBody,
  type SkillDiscoveryOptions,
} from "./skills.ts";
import {
  droppedFieldsNote, portableImportSkillMd, type DroppedField,
} from "./skills-portable.ts";
import {
  IMPORT_MANIFEST, sha256Hex,
  type ImportedFileRecord, type SkillImportManifest,
} from "./skills-provenance.ts";
import { readDirEntriesOrRefuse } from "./server/bounded-dir.ts";
import { readFileBounded } from "./server/bounded-json.ts";

// ponytail: RA_PLUGIN_HOME seam shared with skills.ts — prod callers never set it.
const userHome = (): string => {
  const env = process.env.RA_PLUGIN_HOME;
  return typeof env === "string" && env.length > 0 && env.length <= 4096 && !env.includes("\0") ? env : homedir();
};

// W1-m delegate-core bounds (2026-12-23): exported cores read opts/
// args directly — null opts and throwing getters crashed raw, a
// traversal name escaped the skills dir via skillImportTargetDir,
// 100k source/labels echoed in errors and persisted in provenance,
// string warnings spread char-by-char, hostile fetcher responses
// (null/evil status/headers/body) crashed raw (all proven live).
// PROVISIONAL deny/default snapshots below; normal behaviour identical.
const PATH_MAX = 4096;
const URL_MAX = 8192;
function snapField(obj: unknown, key: string): unknown {
  try {
    return obj && (typeof obj === "object" || typeof obj === "function")
      ? (obj as Record<string, unknown>)[key] : undefined;
  } catch { return undefined; }
}
function plainPath(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 && v.length <= PATH_MAX && !v.includes("\0") ? v : undefined;
}
function echoCap(v: string, max = 256): string {
  return v.length > max ? `${v.slice(0, max)}…` : v;
}
/** Snapshot import opts once; hostile fields degrade to defaults. */
function plainImportOpts(opts: unknown): SkillImportOptions {
  const now = snapField(opts, "now");
  return {
    cwd: plainPath(snapField(opts, "cwd")),
    home: plainPath(snapField(opts, "home")),
    bundledDir: plainPath(snapField(opts, "bundledDir")),
    project: snapField(opts, "project") === true,
    force: snapField(opts, "force") === true,
    now: typeof now === "function" ? (now as () => Date) : undefined,
  };
}

export const IMPORT_CAPS = {
  skillMdBytes: 256 * 1024,
  fileBytes: 1024 * 1024,
  totalBytes: 8 * 1024 * 1024,
  fileCount: 64,
  depth: 4,
  // W1-m residual PROVISIONAL: one directory materialised whole
  // before fileCount fired; streaming refusal past this many entries.
  dirEntries: 512,
} as const;

const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;

export type SkillImportErrorKind = "invalid" | "collision" | "usage" | "declined";

export class SkillImportError extends Error {
  readonly kind: SkillImportErrorKind;
  constructor(kind: SkillImportErrorKind, message: string) {
    // Backstop: no refusal echoes an unbounded input whole.
    super(typeof message === "string" ? echoCap(message, 2048) : "ra skills import: refused (nothing installed)");
    this.kind = kind === "collision" || kind === "usage" || kind === "declined" ? kind : "invalid";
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
  sourceKind: "dir" | "file" | "url" | "paste";
  files: string[];
  scripts: string[];
  /** Foreign frontmatter fields dropped by name (portable-context). */
  droppedFields: DroppedField[];
  warnings: string[];
}

/** What a URL import would install — shown (hash first) before confirm. */
export interface SkillUrlImportPlan {
  name: string;
  description: string;
  /** Source URL as given, query string + fragment redacted. */
  sourceUrl: string;
  /** Final URL after redirects, query string + fragment redacted. */
  finalUrl: string;
  redirects: number;
  bytes: number;
  sha256: string;
  /** Directory the skill would land in. */
  targetDir: string;
}

export interface SkillUrlImportResult extends SkillImportResult {
  sourceKind: "url";
  plan: SkillUrlImportPlan;
}

/** Minimal fetch surface so tests inject a recorded/mocked lane. */
export interface SkillFetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  body: AsyncIterable<Uint8Array> | null;
}
export type SkillFetcher = (
  url: string,
  init: { signal: AbortSignal; redirect: "manual" },
) => Promise<SkillFetchResponse>;

export interface SkillUrlImportOptions extends SkillImportOptions {
  /** Skip the confirmation prompt (plan is still shown via onPlan). */
  yes?: boolean;
  /** Injectable fetcher; default is global fetch, redirects manual. */
  fetcher?: SkillFetcher;
  /** Called with the validated plan before any confirmation/install. */
  onPlan?: (plan: SkillUrlImportPlan) => void;
  /** Interactive confirmation; CLI wires a TTY prompt. */
  confirm?: (plan: SkillUrlImportPlan) => boolean | Promise<boolean>;
  /** TTY override for tests; default stdin+stdout isTTY. */
  isTTY?: boolean;
  /** Overall fetch+download timeout; default 15 s. */
  timeoutMs?: number;
}

export const URL_IMPORT_CAPS = {
  maxRedirects: 5,
  timeoutMs: 15_000,
  // PROVISIONAL ceiling: an injected timeout can never disable the
  // deadline guard (invalid values fall back to timeoutMs).
  timeoutCeilingMs: 60_000,
} as const;

function resolveUrlTimeoutMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return URL_IMPORT_CAPS.timeoutMs;
  return Math.min(Math.floor(value), URL_IMPORT_CAPS.timeoutCeilingMs);
}

/** Best-effort cancel of an unread response body; never awaited. */
function cancelBody(body: AsyncIterable<Uint8Array> | null): void {
  try {
    const it = body?.[Symbol.asyncIterator]?.();
    void it?.return?.()?.catch(() => {});
  } catch { /* already gone */ }
}

/**
 * Fetcher error text is untrusted: it may embed the full URL incl.
 * a signed query. Strip query/fragment runs and cap length before
 * the message reaches the user; plain reasons survive untouched.
 */
function sanitizeFetchError(e: unknown): string {
  let raw: string;
  try { raw = e instanceof Error ? e.message : String(e); }
  catch { raw = "fetch failed"; }
  if (typeof raw !== "string") raw = "fetch failed";
  return raw.replace(/[?#][^\s'"]*/g, "").slice(0, 200);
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
    const entries = readDirEntriesOrRefuse(dir, IMPORT_CAPS.dirEntries, () =>
      new SkillImportError("invalid", `ra skills import: '${relPrefix || "."}' has more than ${IMPORT_CAPS.dirEntries} entries in one directory — refusing (nothing installed)`));
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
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
      // fd-capped read (W1-m): stat-cap then readFileSync loaded a
      // file that grew / lied about size whole past the cap first.
      const read = readFileBounded(abs, cap);
      if (!read.ok)
        refuse("invalid", read.reason === "too_large"
          ? `ra skills import: '${rel}' is ${read.size} bytes, over the ${cap}-byte cap — refusing (nothing installed)`
          : `ra skills import: '${rel}' could not be read (${read.reason}) — refusing (nothing installed)`);
      total += read.bytes - st.size;
      if (total > IMPORT_CAPS.totalBytes) {
        refuse("invalid", `ra skills import: skill totals over the ${IMPORT_CAPS.totalBytes}-byte cap at '${rel}' — refusing (nothing installed)`);
      }
      files.push({ rel, data: read.buf });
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
  sourceLabel = echoCap(sourceLabel);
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
    refuse("invalid", `ra skills import: '${echoCap(name)}' is not a valid skill name (letters, digits, '-' and '_', starting with a letter or digit, max 64 chars) — refusing (nothing installed)`);
  }
}

/**
 * Import one skill. Throws SkillImportError (kind: invalid → the source
 * is malformed/hostile; collision → same-name skill exists, needs
 * --force; usage → bad source argument) with nothing written.
 */
export function importSkill(sourceArg: string, opts: SkillImportOptions = {}): SkillImportResult {
  opts = plainImportOpts(opts);
  if (typeof sourceArg !== "string" || !sourceArg || sourceArg.length > PATH_MAX || sourceArg.includes("\0")) {
    refuse("usage", `ra skills import: source is not a usable path — give a skill directory or a SKILL.md file`);
  }
  const cwd = opts.cwd ?? process.cwd();
  if (isSkillImportUrl(sourceArg)) {
    // Sync local path cannot fetch; the CLI routes URLs to
    // importSkillFromUrl (hash-before-install + confirmation).
    refuse("usage", `ra skills import: '${sourceArg}' is a URL — URL import runs through the CLI confirmation flow: ra skills import <https-url> [--yes]`);
  }
  sourceArg = echoCap(sourceArg, PATH_MAX);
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
    const read = readFileBounded(sourceAbs, IMPORT_CAPS.skillMdBytes);
    if (!read.ok)
      refuse("invalid", read.reason === "too_large"
        ? `ra skills import: '${sourceArg}' is ${read.size} bytes, over the ${IMPORT_CAPS.skillMdBytes}-byte SKILL.md cap — refusing (nothing installed)`
        : `ra skills import: '${sourceArg}' could not be read (${read.reason}) — refusing (nothing installed)`);
    const data = read.buf;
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

  return installValidated({
    name: name!, files: files!, source: sourceArg, sourceKind: sourceKind!,
    warnings, cwd, opts,
  });
}

interface InstallArgs {
  name: string;
  files: StagedFile[];
  /** Provenance source (path as typed, redacted URL, or paste label). */
  source: string;
  sourceKind: "dir" | "file" | "url" | "paste";
  finalUrl?: string;
  warnings: string[];
  cwd: string;
  opts: SkillImportOptions;
}

function targetParentFor(cwd: string, opts: SkillImportOptions): string {
  const o = plainImportOpts(opts);
  return o.project
    ? join(plainPath(cwd) ?? process.cwd(), ".ra", "skills")
    : join(o.home ?? userHome(), ".ra", "skills");
}

function validSkillName(name: unknown): name is string {
  return typeof name === "string" && name.length <= 64 && NAME_RE.test(name);
}

/** Directory a skill named `name` would land in (user or project target).
 * W1-m: an invalid/traversal name never escapes the skills dir — it
 * maps to a deny placeholder inside it (install refuses it earlier). */
export function skillImportTargetDir(name: string, cwd: string, opts: SkillImportOptions = {}): string {
  return join(targetParentFor(cwd, opts), validSkillName(name) ? name : ".invalid-skill-name");
}

/** What already claims a skill name — the collision rule, as data. */
export interface SkillCollisionProbe {
  name: string;
  targetDir: string;
  targetExists: boolean;
  existing?: { source: string; path: string; compat?: string };
  refused?: { source: string; path: string; problem: string; compat?: string };
  /** True when importing needs explicit force (never silent shadow). */
  collision: boolean;
}

/**
 * Probe the collision rule without writing anything (Board preview).
 * Same rule `checkCollision` enforces at install: any visible same-name
 * skill, a refused diagnostic claiming the name, or an existing target
 * directory counts.
 */
export function probeSkillCollision(name: string, cwd: string, opts: SkillImportOptions = {}): SkillCollisionProbe {
  opts = plainImportOpts(opts);
  cwd = plainPath(cwd) ?? process.cwd();
  const nameOk = validSkillName(name);
  const targetDir = skillImportTargetDir(name, cwd, opts);
  const { skills, diagnostics } = discoverSkills(cwd, opts);
  const existing = skills.find((s) => s.name === name);
  const refusedExisting = diagnostics.find((d) => d.name === name);
  const targetExists = existsSync(targetDir);
  return {
    name: typeof name === "string" ? echoCap(name) : "",
    targetDir,
    targetExists,
    ...(existing ? { existing: { source: existing.source, path: existing.path, ...(existing.compat ? { compat: existing.compat } : {}) } } : {}),
    ...(refusedExisting
      ? { refused: { source: refusedExisting.source, path: refusedExisting.path, problem: refusedExisting.problem, ...(refusedExisting.compat ? { compat: refusedExisting.compat } : {}) } }
      : {}),
    collision: Boolean(!nameOk || existing || refusedExisting || targetExists),
  };
}

/**
 * Collision rule shared by local + URL import: never silently shadow.
 * Any visible same-name skill (or a refused diagnostic claiming the
 * name) needs explicit --force. Returns warnings to surface.
 */
function checkCollision(name: string, cwd: string, opts: SkillImportOptions): string[] {
  opts = plainImportOpts(opts);
  cwd = plainPath(cwd) ?? process.cwd();
  const warnings: string[] = [];
  const probe = probeSkillCollision(name, cwd, opts);
  const targetDir = probe.targetDir;
  const existing = probe.existing;
  const refusedExisting = probe.refused;
  const targetExists = probe.targetExists;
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
  return warnings;
}

/** Atomic stage-then-rename install of already-validated files. */
function installValidated(args: InstallArgs): SkillImportResult {
  const opts = plainImportOpts(args.opts);
  const cwd = plainPath(args.cwd) ?? process.cwd();
  const name = args.name;
  args = {
    ...args, opts, cwd,
    source: echoCap(typeof args.source === "string" ? args.source : "paste", PATH_MAX),
    ...(typeof args.finalUrl === "string" ? { finalUrl: echoCap(args.finalUrl, URL_MAX) } : { finalUrl: undefined }),
    warnings: Array.isArray(args.warnings)
      ? args.warnings.filter((w): w is string => typeof w === "string").slice(0, 16).map((w) => echoCap(w, 512))
      : [],
  };
  // Portable-context conformance: foreign frontmatter fields RA does
  // not honour are dropped BY NAME from the installed SKILL.md (body
  // byte-preserved) and reported — never silently kept or vanished.
  let droppedFields: DroppedField[] = [];
  const files = args.files.map((f) => {
    if (f.rel !== "SKILL.md") return f;
    const portable = portableImportSkillMd(f.data.toString("utf-8"));
    droppedFields = portable.droppedFields;
    return { rel: f.rel, data: Buffer.from(portable.text, "utf-8") };
  });
  const warnings = [...args.warnings, ...checkCollision(name, cwd, opts)];
  const dropNote = droppedFieldsNote(droppedFields);
  if (dropNote) warnings.push(dropNote);
  if (files.some((f) => f.rel === "agents/openai.yaml")) {
    warnings.push("carries agents/openai.yaml (Codex interface/policy sidecar) — installed inert; RA does not honour its policy/interface settings");
  }
  const targetParent = targetParentFor(cwd, opts);
  const targetDir = join(targetParent, name);
  const targetExists = existsSync(targetDir);

  const scripts = files.filter((f) => f.rel.startsWith("scripts/")).map((f) => f.rel);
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
    for (const f of files) {
      const dest = join(stageDir, ...f.rel.split("/"));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, f.data);
      chmodSync(dest, 0o644); // inert: imported payloads never land executable
      records.push({ path: f.rel, sha256: sha256Hex(f.data), bytes: f.data.length });
    }
    const manifest: SkillImportManifest = {
      kind: "ra-skill-import",
      version: 1,
      name,
      source: args.source,
      sourceKind: args.sourceKind,
      ...(args.finalUrl ? { finalUrl: args.finalUrl } : {}),
      importedAt: (() => {
        try {
          const d = opts.now?.();
          if (d instanceof Date && Number.isFinite(d.getTime())) return d.toISOString();
        } catch { /* wall clock below */ }
        return new Date().toISOString();
      })(),
      untrusted: true,
      scripts,
      ...(droppedFields.length ? { droppedFields } : {}),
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
    refuse("invalid", `ra skills import: install of '${echoCap(name)}' failed (${sanitizeFetchError(e)}) — nothing half-installed`);
  }

  return {
    name,
    installedPath: join(targetDir, "SKILL.md"),
    source: args.source,
    sourceKind: args.sourceKind,
    files: files.map((f) => f.rel),
    scripts,
    droppedFields,
    warnings,
  };
}

/** A validated lone SKILL.md held in memory (paste / fetched bytes). */
export interface ValidatedSkillMd {
  name: string;
  description: string;
  whenToUse?: string;
  bytes: number;
  sha256: string;
}

/**
 * Validate lone SKILL.md bytes under the exact import contract (cap,
 * archive magic, UTF-8, NUL, frontmatter name/description/body, name
 * charset) without writing anything. `sourceLabel` names the source in
 * refusals and must already be safe to echo (redacted URL, paste label).
 * Board preview and URL fetch share this — no weaker second validator.
 */
export function validateSkillMdBytes(data: Buffer, sourceLabel: string): ValidatedSkillMd {
  sourceLabel = typeof sourceLabel === "string" && sourceLabel ? echoCap(sourceLabel) : "the source";
  if (!(data instanceof Uint8Array)) {
    refuse("invalid", `ra skills import: ${sourceLabel} sent malformed bytes, not a SKILL.md — refusing (nothing installed)`);
  }
  if (!Buffer.isBuffer(data)) data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data.length > IMPORT_CAPS.skillMdBytes) {
    refuse("invalid", `ra skills import: ${sourceLabel} is ${data.length} bytes, over the ${IMPORT_CAPS.skillMdBytes}-byte SKILL.md cap — refusing (nothing installed)`);
  }
  const magic = archiveMagic(data);
  if (magic) {
    refuse("invalid", `ra skills import: ${sourceLabel} sent ${magic} archive bytes, not a SKILL.md — a single SKILL.md only; download, review, then import the folder from disk (nothing installed)`);
  }
  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    refuse("invalid", `ra skills import: ${sourceLabel} is not valid UTF-8 text — binary junk, not a SKILL.md (nothing installed)`);
  }
  if (raw!.includes("\0")) {
    refuse("invalid", `ra skills import: ${sourceLabel} contains NUL bytes — binary junk, not a SKILL.md (nothing installed)`);
  }
  const fm = parseSkillFrontmatter(raw!);
  if (!fm.name) {
    refuse("invalid", `ra skills import: ${sourceLabel} has no frontmatter \`name:\` — a lone SKILL.md must name itself (nothing installed)`);
  }
  const name = fm.name!;
  validateName(name);
  validateSkillMd(name, raw!, sourceLabel);
  return {
    name,
    description: fm.description!,
    ...(fm.whenToUse ? { whenToUse: fm.whenToUse } : {}),
    bytes: data.length,
    sha256: sha256Hex(data),
  };
}

/**
 * Install already-held SKILL.md bytes (Board paste / previewed URL
 * bytes): re-validates, then the shared collision + atomic-install
 * core. Installing exactly the previewed bytes is the caller's
 * contract — this never re-fetches or re-reads a source.
 */
export function installSkillMdBytes(args: {
  data: Buffer;
  /** Provenance source, safe to persist (redacted URL or paste label). */
  source: string;
  sourceKind: "file" | "url" | "paste";
  finalUrl?: string;
  warnings?: string[];
  cwd?: string;
  opts?: SkillImportOptions;
}): SkillImportResult {
  const data = snapField(args, "data") as Buffer;
  const sourceKindRaw = snapField(args, "sourceKind");
  if (sourceKindRaw !== "file" && sourceKindRaw !== "url" && sourceKindRaw !== "paste") {
    refuse("usage", `ra skills import: source kind is not recognised — nothing installed`);
  }
  const sourceKind = sourceKindRaw as "file" | "url" | "paste";
  const sourceRaw = snapField(args, "source");
  const source = typeof sourceRaw === "string" && sourceRaw ? echoCap(sourceRaw, PATH_MAX) : "paste";
  const finalRaw = snapField(args, "finalUrl");
  const finalUrl = typeof finalRaw === "string" && finalRaw ? echoCap(finalRaw, URL_MAX) : undefined;
  const warningsRaw = snapField(args, "warnings");
  const cwd = plainPath(snapField(args, "cwd")) ?? process.cwd();
  const opts = plainImportOpts(snapField(args, "opts"));
  const validated = validateSkillMdBytes(data, sourceKind === "url" && finalUrl ? finalUrl : source);
  return installValidated({
    name: validated.name,
    files: [{ rel: "SKILL.md", data: Buffer.isBuffer(data) ? data : Buffer.from(data as Uint8Array) }],
    source,
    sourceKind,
    ...(finalUrl ? { finalUrl } : {}),
    warnings: Array.isArray(warningsRaw) ? warningsRaw : [],
    cwd,
    opts,
  });
}

// ---------------------------------------------------------------------------
// URL import: fetch ONE SKILL.md, hash-before-install, same contract.

const ARCHIVE_EXTS = [".zip", ".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tar.xz", ".7z", ".rar"];

/** True when the argument looks like scheme://… (vs a disk path). */
export function isSkillImportUrl(arg: string): boolean {
  return typeof arg === "string" && arg.length <= URL_MAX && /^[a-z][a-z0-9+.-]*:\/\//i.test(arg);
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

/** URL with query + fragment redacted — safe for plan/provenance/logs. */
export function redactSkillUrl(url: URL): string {
  const href = snapField(url, "href");
  if (typeof href !== "string" || !href || href.length > URL_MAX) return "(redacted url)";
  let u: URL;
  try { u = new URL(href); } catch { return "(redacted url)"; }
  const hadQuery = u.search.length > 0;
  const hadHash = u.hash.length > 0;
  u.search = "";
  u.hash = "";
  u.username = "";
  u.password = "";
  return `${u.href}${hadQuery ? "?redacted" : ""}${hadHash ? "#redacted" : ""}`;
}

/**
 * Static URL policy, checked before any fetch and again on every
 * redirect hop. `from` is the previous hop (downgrade naming).
 */
function checkUrlPolicy(url: URL, from?: URL): void {
  if (url.username || url.password) {
    // Never echo the URL here: it carries the credential.
    refuse("usage", `ra skills import: URL carries embedded credentials (user:pass@) — refused; secrets never enter provenance. Use a plain https URL (a signed query string is fine, it is redacted)`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    refuse("usage", `ra skills import: '${url.protocol}//' URLs are refused — only https (or http to loopback) skill URLs can be imported`);
  }
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    if (from?.protocol === "https:") {
      refuse("invalid", `ra skills import: redirect downgrades https to plain http (${redactSkillUrl(url)}) — refusing (nothing installed)`);
    }
    refuse("usage", `ra skills import: plain http URL refused (${redactSkillUrl(url)}) — use https (http is allowed only to loopback: 127.0.0.1, localhost, [::1])`);
  }
  const path = url.pathname.toLowerCase();
  const archive = ARCHIVE_EXTS.find((ext) => path.endsWith(ext));
  if (archive) {
    refuse("usage", `ra skills import: '${redactSkillUrl(url)}' is an archive (${archive}) — URL import fetches a single SKILL.md only. Download it, review it, then import the folder from disk: ra skills import <folder>`);
  }
}

/** Archive magic bytes, whatever the URL claimed. */
function archiveMagic(data: Buffer): string | null {
  if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b &&
    ((data[2] === 0x03 && data[3] === 0x04) || (data[2] === 0x05 && data[3] === 0x06) || (data[2] === 0x07 && data[3] === 0x08))) {
    return "zip";
  }
  if (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b) return "gzip";
  if (data.length >= 6 && data.subarray(0, 6).equals(Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]))) return "xz";
  if (data.length >= 4 && data.subarray(0, 4).toString("latin1") === "Rar!") return "rar";
  if (data.length >= 3 && data.subarray(0, 3).toString("latin1") === "BZh") return "bzip2";
  if (data.length >= 262 && data.subarray(257, 262).toString("latin1") === "ustar") return "tar";
  return null;
}

const defaultFetcher: SkillFetcher = async (url, init) => {
  const res = await fetch(url, { signal: init.signal, redirect: init.redirect });
  return { status: res.status, headers: res.headers, body: res.body as AsyncIterable<Uint8Array> | null };
};

/** One fetched + validated SKILL.md, bytes held for exact install. */
export interface FetchedSkill extends ValidatedSkillMd {
  data: Buffer;
  /** Source URL as given, query string + fragment redacted. */
  sourceUrl: string;
  /** Final URL after redirects, query string + fragment redacted. */
  finalUrl: string;
  redirects: number;
}

/**
 * Fetch ONE SKILL.md from an https URL (http only to loopback) and
 * validate the full contract — writes nothing. Manual redirects with
 * policy re-checked per hop, streaming cap, archive/binary refusals;
 * query/fragment redacted from every message. Board preview caches
 * these exact bytes so confirm installs what was previewed, never a
 * re-fetch; the CLI import below is fetch + plan + confirm + install.
 */
export async function fetchSkillFromUrl(
  urlArg: string,
  opts: Pick<SkillUrlImportOptions, "fetcher" | "timeoutMs"> = {},
): Promise<FetchedSkill> {
  if (typeof urlArg !== "string" || !urlArg || urlArg.length > URL_MAX || urlArg.includes("\0")) {
    refuse("usage", `ra skills import: URL is not usable — give an https URL to a SKILL.md, or a skill directory / SKILL.md path on disk`);
  }
  let start: URL;
  try {
    start = new URL(urlArg);
  } catch {
    refuse("usage", `ra skills import: '${echoCap(urlArg)}' is not a valid URL — give an https URL to a SKILL.md, or a skill directory / SKILL.md path on disk`);
  }
  checkUrlPolicy(start!);

  const fetcherRaw = snapField(opts, "fetcher");
  if (fetcherRaw !== undefined && typeof fetcherRaw !== "function") {
    // Never silently fall back to the real network on a bad injection.
    refuse("usage", `ra skills import: fetcher is not usable — nothing installed`);
  }
  const fetcher = (fetcherRaw as SkillFetcher | undefined) ?? defaultFetcher;
  const timeoutMs = resolveUrlTimeoutMs(snapField(opts, "timeoutMs") as number | undefined);
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error("ra-skill-url-timeout"));
    }, timeoutMs);
  });
  // The deadline may fire after we finish; never leave it unhandled.
  deadline.catch(() => {});

  const race = async <T>(p: Promise<T>, what: string): Promise<T> => {
    try {
      return await Promise.race([p, deadline]);
    } catch (e) {
      if (timedOut || (e instanceof Error && e.message === "ra-skill-url-timeout")) {
        refuse("invalid", `ra skills import: fetching ${redactSkillUrl(start!)} timed out after ${timeoutMs} ms while ${what} — nothing installed`);
      }
      throw e;
    }
  };

  try {
    // Manual redirects: every hop re-checked against policy.
    let current = start!;
    const visited = new Set<string>([current.href]);
    let redirects = 0;
    let response: SkillFetchResponse;
    for (;;) {
      try {
        response = await race(
          fetcher(current.href, { signal: controller.signal, redirect: "manual" }),
          "waiting for the server",
        );
      } catch (e) {
        if (e instanceof SkillImportError) throw e;
        refuse("invalid", `ra skills import: fetching ${redactSkillUrl(current)} failed (${sanitizeFetchError(e)}) — nothing installed`);
      }
      const statusRaw = snapField(response, "status");
      if (typeof statusRaw !== "number" || !Number.isFinite(statusRaw)) {
        refuse("invalid", `ra skills import: ${redactSkillUrl(current)} sent a malformed response — nothing installed`);
      }
      const status = statusRaw;
      const headerGet = (name: string): string | null => {
        try {
          const headers = snapField(response, "headers");
          const get = snapField(headers, "get");
          if (typeof get !== "function") return null;
          const v = (get as (n: string) => unknown).call(headers, name);
          return typeof v === "string" && v.length <= URL_MAX ? v : null;
        } catch { return null; }
      };
      if (status >= 300 && status < 400) {
        cancelBody(snapField(response, "body") as AsyncIterable<Uint8Array> | null);
        const location = headerGet("location");
        if (!location) {
          refuse("invalid", `ra skills import: ${redactSkillUrl(current)} answered HTTP ${status} with no Location to follow — nothing installed`);
        }
        if (redirects >= URL_IMPORT_CAPS.maxRedirects) {
          refuse("invalid", `ra skills import: more than ${URL_IMPORT_CAPS.maxRedirects} redirects from ${redactSkillUrl(start!)} — refusing (nothing installed)`);
        }
        let next: URL;
        try {
          next = new URL(location!, current);
        } catch {
          refuse("invalid", `ra skills import: redirect from ${redactSkillUrl(current)} points at an invalid URL — refusing (nothing installed)`);
        }
        checkUrlPolicy(next!, current);
        if (visited.has(next!.href)) {
          refuse("invalid", `ra skills import: redirect loop (${redactSkillUrl(next!)} already visited) — refusing (nothing installed)`);
        }
        visited.add(next!.href);
        current = next!;
        redirects++;
        continue;
      }
      if (status !== 200) {
        cancelBody(snapField(response, "body") as AsyncIterable<Uint8Array> | null);
        refuse("invalid", `ra skills import: ${redactSkillUrl(current)} answered HTTP ${status} — only a 200 SKILL.md can be imported (nothing installed)`);
      }
      break;
    }

    const declaredRaw = (() => {
      try {
        const headers = snapField(response, "headers");
        const get = snapField(headers, "get");
        if (typeof get !== "function") return null;
        const v = (get as (n: string) => unknown).call(headers, "content-length");
        return typeof v === "string" && v.length <= 64 ? v : null;
      } catch { return null; }
    })();
    const declared = Number(declaredRaw);
    if (Number.isFinite(declared) && declared > IMPORT_CAPS.skillMdBytes) {
      refuse("invalid", `ra skills import: ${redactSkillUrl(current)} declares ${declared} bytes, over the ${IMPORT_CAPS.skillMdBytes}-byte SKILL.md cap — refusing (nothing installed)`);
    }
    const bodyRaw = snapField(response, "body");
    if (!bodyRaw || typeof snapField(bodyRaw, Symbol.asyncIterator as never) !== "function") {
      refuse("invalid", `ra skills import: ${redactSkillUrl(current)} sent no usable body — nothing installed`);
    }

    // Stream with the cap enforced during download; abort over cap.
    const chunks: Buffer[] = [];
    let total = 0;
    let iterator: AsyncIterator<Uint8Array>;
    try {
      iterator = (bodyRaw as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
    } catch (e) {
      refuse("invalid", `ra skills import: ${redactSkillUrl(current)} sent a malformed body (${sanitizeFetchError(e)}) — nothing installed`);
    }
    if (!iterator! || typeof snapField(iterator, "next") !== "function") {
      refuse("invalid", `ra skills import: ${redactSkillUrl(current)} sent a malformed body — nothing installed`);
    }
    try {
      for (;;) {
        let step: IteratorResult<Uint8Array>;
        try {
          step = await race(iterator!.next(), "downloading");
        } catch (e) {
          if (e instanceof SkillImportError) throw e;
          refuse("invalid", `ra skills import: downloading ${redactSkillUrl(current)} failed (${sanitizeFetchError(e)}) — nothing installed`);
        }
        if (!step! || typeof step !== "object") {
          refuse("invalid", `ra skills import: ${redactSkillUrl(current)} sent a malformed body chunk — nothing installed`);
        }
        let done: unknown;
        try { done = step!.done; } catch { done = undefined; }
        if (done) break;
        // Hostile chunk shapes refuse by name, never crash; the cap
        // is checked on byteLength BEFORE copying the chunk.
        let chunk: unknown;
        try { chunk = step!.value; } catch { chunk = undefined; }
        if (!(chunk instanceof Uint8Array)) {
          refuse("invalid", `ra skills import: ${redactSkillUrl(current)} sent a malformed body chunk — nothing installed`);
        }
        total += chunk.byteLength;
        if (total > IMPORT_CAPS.skillMdBytes) {
          controller.abort();
          refuse("invalid", `ra skills import: ${redactSkillUrl(current)} exceeds the ${IMPORT_CAPS.skillMdBytes}-byte SKILL.md cap while downloading — aborted, nothing installed`);
        }
        chunks.push(Buffer.from(chunk));
      }
    } catch (e) {
      // Timeout / over-cap / malformed: release the body iterator
      // instead of leaving a dangling download behind.
      try { void iterator!.return?.()?.catch(() => {}); } catch { /* already gone */ }
      throw e;
    }
    const data = Buffer.concat(chunks);
    // Content-Type is never trusted; the body must pass the contract.
    const validated = validateSkillMdBytes(data, redactSkillUrl(current));
    return {
      ...validated,
      data,
      sourceUrl: redactSkillUrl(start!),
      finalUrl: redactSkillUrl(current),
      redirects,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Import one SKILL.md from an https URL (http only to loopback).
 * Fetch → validate full contract → plan via onPlan (hash before
 * install) → collision rule → confirmation (TTY prompt via confirm,
 * or --yes; non-TTY without --yes installs nothing) → atomic install
 * of exactly the fetched bytes, provenance (source + final URL,
 * query redacted).
 */
export async function importSkillFromUrl(
  urlArg: string,
  opts: SkillUrlImportOptions = {},
): Promise<SkillUrlImportResult> {
  const base = plainImportOpts(opts);
  const onPlanRaw = snapField(opts, "onPlan");
  const confirmRaw = snapField(opts, "confirm");
  if ((onPlanRaw !== undefined && typeof onPlanRaw !== "function") ||
      (confirmRaw !== undefined && typeof confirmRaw !== "function")) {
    refuse("usage", `ra skills import: confirmation callbacks are not usable — nothing installed`);
  }
  const urlOpts: SkillUrlImportOptions = {
    ...base,
    yes: snapField(opts, "yes") === true,
    isTTY: typeof snapField(opts, "isTTY") === "boolean" ? (snapField(opts, "isTTY") as boolean) : undefined,
    fetcher: snapField(opts, "fetcher") as SkillFetcher | undefined,
    timeoutMs: snapField(opts, "timeoutMs") as number | undefined,
    onPlan: onPlanRaw as SkillUrlImportOptions["onPlan"],
    confirm: confirmRaw as SkillUrlImportOptions["confirm"],
  };
  opts = urlOpts;
  const cwd = base.cwd ?? process.cwd();
  const fetched = await fetchSkillFromUrl(urlArg, opts);
  const { name } = fetched;
  const plan: SkillUrlImportPlan = {
    name,
    description: fetched.description,
    sourceUrl: fetched.sourceUrl,
    finalUrl: fetched.finalUrl,
    redirects: fetched.redirects,
    bytes: fetched.bytes,
    sha256: fetched.sha256,
    targetDir: skillImportTargetDir(name, cwd, opts),
  };
  try {
    opts.onPlan?.(plan);
  } catch (e) {
    if (e instanceof SkillImportError) throw e;
    refuse("invalid", `ra skills import: showing the import plan failed (${sanitizeFetchError(e)}) — nothing installed`);
  }

  // Collision before confirmation: never ask, then refuse.
  checkCollision(name, cwd, opts);

  if (!opts.yes) {
    const isTTY = opts.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
    if (!isTTY) {
      refuse("declined", `ra skills import: not a terminal, so RA will not install '${name}' from ${plan.finalUrl} without explicit consent — re-run with --yes after checking the plan and sha256 above (nothing installed)`);
    }
    let ok = false;
    if (opts.confirm) {
      try { ok = Boolean(await opts.confirm(plan)); }
      catch (e) {
        if (e instanceof SkillImportError) throw e;
        refuse("declined", `ra skills import: confirmation failed (${sanitizeFetchError(e)}) — '${name}' was not installed`);
      }
    }
    if (!ok) {
      refuse("declined", `ra skills import: declined — '${name}' from ${plan.finalUrl} was not installed`);
    }
  }

  const result = installValidated({
    name,
    files: [{ rel: "SKILL.md", data: fetched.data }],
    source: plan.sourceUrl,
    sourceKind: "url",
    finalUrl: plan.finalUrl,
    warnings: fetched.redirects
      ? [`followed ${fetched.redirects} redirect${fetched.redirects === 1 ? "" : "s"}; final URL ${plan.finalUrl}`]
      : [],
    cwd,
    opts,
  });
  return { ...result, sourceKind: "url" as const, plan };
}
