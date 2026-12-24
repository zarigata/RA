import { runCommand, commandTruncationNotes, assertFileAccess, isControlRelPath, type SandboxConfig } from "../sandbox.ts";
import { assertTool, type AgentCapabilities } from "../permission.ts";
import { writeFileSync, existsSync, statSync, mkdirSync, realpathSync, lstatSync, renameSync } from "node:fs";
import { join, relative, resolve, dirname, sep } from "node:path";
import { redact } from "../../../anubis/src/redact.ts";
import { snapshotFile } from "../server/checkpoint.ts";
import { readFileBounded, readJsonFileBounded } from "../server/bounded-json.ts";
import { readDirNamesBounded, scanDirBounded } from "../server/bounded-dir.ts";
import { outlineSymbols, formatOutline } from "../symbols.ts";
import { diagnoseFile, formatDiagnostics, findLspServer, hasLspServer, LspClient } from "../diagnostics.ts";
import { isLocalUrl } from "../airgap.ts";
import { applyProfileEdit } from "../harness/wiring.ts";
import type { HarnessProfile } from "../harness/matrix.ts";
import {
  recordFingerprint, recordFingerprintIfAbsent, recordFingerprintValue, fingerprintFile,
  recordWrittenFingerprint, staleReadRefusal, forgetFingerprint,
  type ReadFingerprints,
} from "../write-guard.ts";

export { withPathWriteLock, withPathWriteLocks } from "../write-guard.ts";


/** W1-m file-tool core bounds (PROVISIONAL deny/default): hostile
 *  null/non-string shapes threw raw across the file tools, and some
 *  granted — empty cwd resolved into the process cwd, edit new:null
 *  wrote the literal "null", destinationApproved:1 moved, NaN
 *  alreadyAttached defeated the image cap. Unreadable now = named
 *  refusal / empty / deny; only exact values grant; normal
 *  behaviour byte-identical. */
const isStr = (v: unknown): v is string => typeof v === "string";
function safeGet(o: unknown, k: string): unknown {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined; }
  catch { return undefined; }
}
function ctxCwd(ctx: unknown): string | null {
  const c = safeGet(ctx, "cwd");
  return isStr(c) && c.trim() ? c : null;
}
const UNREADABLE_CTX = "Error: unreadable tool context (missing project directory); no change made";
function allowCred(ctx: unknown): string[] | undefined {
  const a = safeGet(safeGet(ctx, "sandbox"), "allow_credential_paths");
  return Array.isArray(a) ? a.filter(isStr) : undefined;
}
function capsOf(ctx: ToolContext): AgentCapabilities | undefined {
  try { return ctx.capabilities; }
  catch { return { tools: new Set<string>() } as AgentCapabilities; }
}
function guardHostile(ctx: unknown): boolean {
  try {
    const rf = (ctx as ToolContext).readFingerprints;
    return rf !== undefined && !(rf instanceof Map);
  } catch { return true; }
}
const UNREADABLE_GUARD = "Error: unreadable read-fingerprint state; refusing to mutate without the stale-read guard — re-READ and retry";
function accountMutation(ctx: ToolContext, abs: string): void {
  try {
    const m = safeGet(ctx, "mutations") as { count?: unknown } | undefined;
    if (m && typeof m === "object" && typeof m.count === "number" && Number.isFinite(m.count)) m.count++;
    const fw = safeGet(ctx, "filesWritten");
    if (Array.isArray(fw) && !fw.includes(abs)) fw.push(abs);
  } catch { /* accounting is observability, never a post-write throw */ }
}
function validOps(ops: unknown): ops is EditOp[] {
  return Array.isArray(ops) && ops.every((op) =>
    !!op && typeof op === "object" && isStr(safeGet(op, "old")) && isStr(safeGet(op, "new")));
}
/** W1-m bash/test/web core bounds (PROVISIONAL deny/default):
 *  hostile shapes raw-threw (null ctx/command/query/url/id/env,
 *  throwing env getters), background bash with a null ctx STARTED
 *  a job in the process cwd, a numeric TEST target was coerced
 *  into the shell command, poll echoed a 100k-char id whole, and
 *  NaN/negative web timeouts collapsed setTimeout to 1 ms.
 *  Unreadable = named refusal / no fetch / no job; only exact
 *  strings run; normal behaviour byte-identical. */
function boundWebTimeoutMs(v: unknown, fallback = 15000): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0
    ? Math.min(Math.floor(v), 300_000) : fallback;
}
function safeSignal(ctx: unknown): AbortSignal | undefined {
  const sig = safeGet(ctx, "signal") as AbortSignal | undefined;
  return sig && typeof sig.throwIfAborted === "function" ? sig : undefined;
}

export interface ToolContext {
  cwd: string;
  filesWritten?: string[];
  mutations?: { count: number };
  /**
   * P7 M5 tribunal baseline: pre-write content per absolute path
   * (null = file did not exist), captured on first mutation so the
   * quality tribunal can diff the run's changes independently.
   */
  baseline?: Map<string, string | null>;
  signal?: AbortSignal;
  capabilities?: AgentCapabilities;
  sandbox?: SandboxConfig;
  history?: Array<{ role: "user" | "assistant" | "system"; content: string }>;
  /**
   * Optimistic-concurrency read fingerprints (write-guard.ts): what
   * this session last read per absolute path. Per agent run — the
   * runner resets it per run so parallel agents never share a baseline.
   */
  readFingerprints?: ReadFingerprints;
  /** P6.4: session-side full tool outputs for OUTPUT retrieval. */
  toolOutputs?: import("../tool-output.ts").ToolOutputStore;
}

/** Agent file-read caps (W1-m residual, 2026-12-20; PROVISIONAL,
 *  director may retune): READ/OUTLINE/LSPDEFS/LSPREFS loaded the
 *  whole file unbounded (a fifo blocked on open, a multi-GB file
 *  OOM'd the agent before the 200-line slice ever applied), and
 *  @mention text inlined unbounded into the prompt. Oversize /
 *  non-file targets are now refused BY NAME with size + cap +
 *  next step; normal sizes are byte-identical to before. */
export const AGENT_FILE_READ_MAX_BYTES = 8 * 1024 * 1024;
export const MENTION_TEXT_MAX_BYTES = 1024 * 1024;
export const MENTION_TEXT_TOTAL_MAX_BYTES = 2 * 1024 * 1024;
export const TOOL_READ_MAX_LINES = 2000;
/** Edit/write-path cap (W1-m residual, 2026-12-20; PROVISIONAL):
 *  EDIT/APPLYEDIT/MULTIEDIT + previews + tribunal baseline loaded
 *  the whole target unbounded before replacing (fifo blocked, huge
 *  file OOM'd). Same 8 MiB as the read cap: a file the agent cannot
 *  READ whole it cannot EDIT whole either — refused BY NAME, no
 *  mutation. WRITE-overwrite and MOVE stay allowed above the cap
 *  (new content already in memory / rename is O(1)); only their
 *  baseline/fingerprint capture is bounded (named placeholder /
 *  stat marker), and the checkpoint snapshot is a kernel copy. */
export const AGENT_FILE_EDIT_MAX_BYTES = 8 * 1024 * 1024;
/** TEST/TODO whole-file caps (W1-m residual, 2026-12-20; PROVISIONAL). */
export const PACKAGE_JSON_MAX_BYTES = 1024 * 1024;
export const TODO_FILE_MAX_BYTES = 4 * 1024 * 1024;

function agentEditRefusal(path: string, r: { reason: string; size?: number }): string {
  if (r.reason === "too_large") {
    return `Error: ${path} is too large to edit whole (${r.size} bytes exceeds the ${AGENT_FILE_EDIT_MAX_BYTES}-byte agent edit cap); no change made — use BASH with a bounded slice tool (sed/perl) for a targeted change, or split the file`;
  }
  return `Error: ${path} is not a readable regular file; EDIT needs a regular file (directories: use LIST)`;
}

/** Bounded whole-file text for the edit paths; refusal string on cap. */
function readForEdit(abs: string, path: string): { content: string } | { error: string } {
  const bounded = readFileBounded(abs, AGENT_FILE_EDIT_MAX_BYTES);
  if (!bounded.ok) return { error: agentEditRefusal(path, bounded) };
  return { content: bounded.buf.toString("utf-8") };
}

function agentReadRefusal(path: string, r: { reason: string; size?: number }): string {
  if (r.reason === "too_large") {
    return `Error: ${path} is too large to read whole (${r.size} bytes exceeds the ${AGENT_FILE_READ_MAX_BYTES}-byte agent read cap); use GREP to locate the part you need, or BASH with head/tail/sed for a bounded slice`;
  }
  return `Error: ${path} is not a readable regular file; READ/OUTLINE/LSP need a regular file (directories: use LIST)`;
}

export function safePath(cwd: string, p: string): string {
  if (!isStr(cwd) || !cwd.trim() || !isStr(p)) throw new Error("unreadable project path");
  // Accept containment under both the lexical root and its realpath (macOS
  // /var → /private/var): callers may pass a lexical cwd while artifact
  // paths arrive fully resolved, or vice versa. Symlink validation below
  // still guards against real escapes.
  const lexicalRoot = resolve(cwd);
  const root = realpathSync(lexicalRoot);
  const abs = resolve(root, p);
  const inside = (r: string) => abs === r || abs.startsWith(r + sep);
  if (!inside(root) && !inside(lexicalRoot)) {
    throw new Error(`path escapes project: ${p}`);
  }
  // Validate existing ancestors too: lexical containment does not stop symlinks.
  const realRoot = realpathSync(root);
  let ancestor = abs;
  while (!existsSync(ancestor)) {
    try { if (lstatSync(ancestor).isSymbolicLink()) throw new Error(`broken symlink: ${p}`); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    ancestor = dirname(ancestor);
  }
  const realAncestor = realpathSync(ancestor);
  if (realAncestor !== realRoot && !realAncestor.startsWith(realRoot + sep)) throw new Error(`symlink escapes project: ${p}`);
  return resolve(realAncestor, relative(ancestor, abs));
}

/** Run diagnostics (compiler/linter) on a file and return errors/warnings. */
export async function toolDiagnose(ctx: ToolContext, path: string): Promise<string> {
  if (!ctxCwd(ctx) || !isStr(path)) return UNREADABLE_CTX;
  safePath(ctx.cwd, path);
  assertFileAccess(resolve(ctx.cwd, path), false, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  const diags = await diagnoseFile(ctx.cwd, path, ctx);
  return `Diagnostics for ${path}:\n${formatDiagnostics(diags)}`;
}

/** Symbol outline of a file (functions/classes/imports) for code navigation. */
/**
 * LSP navigation (P8 W1-M10): LSPDEFS/LSPREFS <file> <symbol>.
 * Uses a real language server when one is installed for the file;
 * otherwise falls back to the symbol outline + grep, labelled as
 * the fallback so the model knows the evidence class.
 */
export async function toolLspNav(ctx: ToolContext, kind: "definition" | "references", path: string, symbol: string): Promise<string> {
  if (!ctxCwd(ctx) || !isStr(path) || !isStr(symbol) || !symbol || (kind !== "definition" && kind !== "references")) return UNREADABLE_CTX;
  const abs = safePath(ctx.cwd, path);
  assertFileAccess(abs, false, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  if (!existsSync(abs)) return `Error: file not found: ${path}`;
  const bounded = readFileBounded(abs, AGENT_FILE_READ_MAX_BYTES);
  if (!bounded.ok) return agentReadRefusal(path, bounded);
  const src = bounded.buf.toString("utf-8");
  const lines = src.split("\n");
  const symIdx = lines.findIndex((l) => new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(l));
  const server = findLspServer(path);
  if (server && hasLspServer(path) && symIdx >= 0) {
    const client = new LspClient(server, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
    try {
      await client.start();
      await client.openDocument(path, src);
      const col = lines[symIdx]!.indexOf(symbol);
      const locs = kind === "definition"
        ? await client.definition(path, symIdx + 1, col)
        : await client.references(path, symIdx + 1, col);
      await client.close();
      if (locs.length) {
        return [`${kind === "definition" ? "Definitions" : "References"} of ${symbol} (LSP ${server.command}):`, ...locs.map((l) => `  ${l.file}:${l.line}:${l.character + 1}`)].join("\n");
      }
    } catch {
      await client.close().catch(() => {});
      // fall through to the labelled fallback
    }
  }
  if (kind === "definition") {
    const symbols = outlineSymbols(src).filter((s) => s.name === symbol);
    if (!symbols.length) return `No definition of ${symbol} found in ${path} (outline fallback — no LSP server for this file type; try GREP).`;
    return [`Definitions of ${symbol} (outline fallback, no LSP server):`, ...symbols.map((s) => `  ${path}:${s.line} ${s.kind} ${s.name}`)].join("\n");
  }
  const hits = await toolGrep(ctx, symbol);
  return `References of ${symbol} (grep fallback, no LSP server):\n${hits}`;
}

export function toolOutline(ctx: ToolContext, path: string): string {
  if (!ctxCwd(ctx) || !isStr(path)) return UNREADABLE_CTX;
  const abs = safePath(ctx.cwd, path);
  assertFileAccess(abs, false, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  if (!existsSync(abs)) return `Error: file not found: ${path}`;
  if (statSync(abs).isDirectory()) return `Error: ${path} is a directory; use LIST on it or READ a file inside it`;
  const bounded = readFileBounded(abs, AGENT_FILE_READ_MAX_BYTES);
  if (!bounded.ok) return agentReadRefusal(path, bounded);
  const src = bounded.buf.toString("utf-8");
  return `Outline of ${path}:\n${formatOutline(outlineSymbols(src))}`;
}

export function toolRead(ctx: ToolContext, path: string, offset = 1, limit = 200): string {
  if (!ctxCwd(ctx) || !isStr(path)) return UNREADABLE_CTX;
  const abs = safePath(ctx.cwd, path);
  assertTool(capsOf(ctx), "read");
  assertFileAccess(abs, false, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  if (!existsSync(abs)) {
    try { recordFingerprint(ctx, abs, null); } catch { /* unreadable store: read still served */ }
    return `Error: file not found: ${path}`;
  }
  const st = statSync(abs);
  if (st.isDirectory()) return listDir(ctx, path);
  const bounded = readFileBounded(abs, AGENT_FILE_READ_MAX_BYTES);
  if (!bounded.ok) return agentReadRefusal(path, bounded);
  const raw = bounded.buf;
  try { recordFingerprint(ctx, abs, raw); } catch { /* unreadable store: read still served */ }
  const start = Number.isFinite(offset) ? Math.max(1, Math.floor(offset)) : 1;
  const count = Number.isFinite(limit) ? Math.min(TOOL_READ_MAX_LINES, Math.max(1, Math.floor(limit))) : 200;
  const lines = raw.toString("utf-8").split("\n");
  const slice = lines.slice(start - 1, start - 1 + count);
  return redact(slice.map((l, i) => `${start + i}|${l}`).join("\n")).text;
}


/** P7 M5: capture pre-write content once per file for the tribunal diff. */
function captureBaseline(ctx: ToolContext, abs: string): void {
  const baseline = safeGet(ctx, "baseline");
  if (!(baseline instanceof Map) || baseline.has(abs)) return;
  ctx = { ...ctx, baseline };
  if (!existsSync(abs)) { ctx.baseline.set(abs, null); return; }
  const bounded = readFileBounded(abs, AGENT_FILE_EDIT_MAX_BYTES);
  // Oversize/non-file: named placeholder, never the whole file and
  // never null (null would claim the file did not exist). The
  // checkpoint snapshot still holds the real bytes for undo.
  ctx.baseline.set(abs, bounded.ok
    ? bounded.buf.toString("utf-8")
    : `[baseline not captured: ${bounded.reason === "too_large" ? `${bounded.size} bytes exceeds the ${AGENT_FILE_EDIT_MAX_BYTES}-byte edit cap` : "not a regular file"}; checkpoint snapshot holds the original]`);
}

export function toolWrite(ctx: ToolContext, path: string, content: string): string {
  if (!ctxCwd(ctx) || !isStr(path) || !isStr(content)) return "Error: unreadable WRITE arguments; no change made";
  if (guardHostile(ctx)) return UNREADABLE_GUARD;
  const abs = safePath(ctx.cwd, path);
  assertTool(capsOf(ctx), "write");
  assertFileAccess(abs, true, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  // Empty content is almost always a truncated or malformed tool call, not
  // intent. Fail loudly so the model retries with the actual content.
  if (!content.trim()) return `Error: WRITE to ${path} had empty content; emit the full file body inside the tool call`;
  const stale = staleReadRefusal(ctx, abs, path);
  if (stale) return stale;
  mkdirSync(dirname(abs), { recursive: true });
  // Snapshot before overwrite so the change is undoable.
  captureBaseline(ctx, abs);
  snapshotFile(ctx.cwd, path);
  // vibeguard: never write raw secrets into the project tree
  const safe = redact(content).text;
  writeFileSync(abs, safe, "utf-8");
  recordWrittenFingerprint(ctx, abs, safe);
  accountMutation(ctx, abs);
  return `Wrote ${relative(ctx.cwd, abs)} (${safe.length} bytes)`;
}

export function toolEdit(ctx: ToolContext, path: string, oldStr: string, newStr: string): string {
  if (!ctxCwd(ctx) || !isStr(path) || !isStr(oldStr) || !isStr(newStr)) return "Error: unreadable EDIT arguments; no change made";
  if (guardHostile(ctx)) return UNREADABLE_GUARD;
  const abs = safePath(ctx.cwd, path);
  assertTool(capsOf(ctx), "edit");
  assertFileAccess(abs, true, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  const stale = staleReadRefusal(ctx, abs, path);
  if (stale) return stale;
  if (!existsSync(abs)) return `Error: file not found: ${path}`;
  if (statSync(abs).isDirectory()) return `Error: ${path} is a directory; use LIST on it or READ a file inside it`;
  const read = readForEdit(abs, path);
  if ("error" in read) return read.error;
  const content = read.content;
  if (!content.includes(oldStr)) return `Error: old_string not found in ${path}`;
  if (!oldStr || content.split(oldStr).length !== 2) return `Error: old_string must match exactly once in ${path}`;
  captureBaseline(ctx, abs);
  snapshotFile(ctx.cwd, path);
  const edited = redact(content.replace(oldStr, newStr)).text;
  writeFileSync(abs, edited, "utf-8");
  recordWrittenFingerprint(ctx, abs, edited);
  accountMutation(ctx, abs);
  return `Edited ${relative(ctx.cwd, abs)}`;
}

export interface EditOp {
  old: string;
  new: string;
}

/**
 * Apply an edit payload in a harness profile's edit format (P4.4 — the
 * diff path; search-replace keeps toolEdit/toolMultiEdit). Same safety
 * envelope as toolEdit: permission + path checks, snapshot, redaction,
 * mutation accounting.
 */
export function toolApplyEdit(ctx: ToolContext, path: string, editText: string, profile: HarnessProfile): string {
  if (!ctxCwd(ctx) || !isStr(path) || !isStr(editText) || !isStr(safeGet(profile, "editFormat"))) return "Error: unreadable APPLYEDIT arguments; no change made";
  if (guardHostile(ctx)) return UNREADABLE_GUARD;
  const abs = safePath(ctx.cwd, path);
  assertTool(capsOf(ctx), "edit");
  assertFileAccess(abs, true, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  const stale = staleReadRefusal(ctx, abs, path);
  if (stale) return stale;
  if (!existsSync(abs)) return `Error: file not found: ${path}`;
  if (statSync(abs).isDirectory()) return `Error: ${path} is a directory; use LIST on it or READ a file inside it`;
  const read = readForEdit(abs, path);
  if ("error" in read) return read.error;
  const content = read.content;
  const applied = applyProfileEdit(content, editText, profile);
  if (!applied.ok || applied.content === undefined) {
    return `Error: ${profile.editFormat} edit rejected for ${path}: ${applied.error ?? "could not apply"}`;
  }
  captureBaseline(ctx, abs);
  snapshotFile(ctx.cwd, path);
  const edited = redact(applied.content).text;
  writeFileSync(abs, edited, "utf-8");
  recordWrittenFingerprint(ctx, abs, edited);
  accountMutation(ctx, abs);
  return `Edited ${relative(ctx.cwd, abs)}`;
}

/**
 * Apply multiple edits to a single file atomically. Each `old` must be found
 * exactly once (or be unique); all edits are applied to the original content
 * in order. Snapshot is taken once before any change.
 */
export function toolMultiEdit(ctx: ToolContext, path: string, ops: EditOp[]): string {
  if (!ctxCwd(ctx) || !isStr(path) || !validOps(ops)) return "Error: unreadable MULTIEDIT arguments; no change made";
  if (guardHostile(ctx)) return UNREADABLE_GUARD;
  const abs = safePath(ctx.cwd, path);
  assertTool(capsOf(ctx), "multiedit");
  assertFileAccess(abs, true, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  const stale = staleReadRefusal(ctx, abs, path);
  if (stale) return stale;
  if (!existsSync(abs)) return `Error: file not found: ${path}`;
  if (statSync(abs).isDirectory()) return `Error: ${path} is a directory; use LIST on it or READ a file inside it`;
  const read = readForEdit(abs, path);
  if ("error" in read) return read.error;
  let content = read.content;
  for (const op of ops) {
    if (!content.includes(op.old)) return `Error: old_string not found: ${op.old.slice(0, 40)}`;
    if (!op.old || content.split(op.old).length !== 2) return `Error: old_string must match exactly once in ${path}`;
    content = content.replace(op.old, op.new);
  }
  captureBaseline(ctx, abs);
  snapshotFile(ctx.cwd, path);
  const edited = redact(content).text;
  writeFileSync(abs, edited, "utf-8");
  recordWrittenFingerprint(ctx, abs, edited);
  accountMutation(ctx, abs);
  return `Edited ${relative(ctx.cwd, abs)} (${ops.length} edits)`;
}


/**
 * MOVE (patch-move guard, 2026-12-06 meta-watch): rename a file.
 * The destination is the dangerous half, so it is guarded by name:
 * destination approval is required (dispatch routes it through the
 * ApprovalBroker; direct callers must pass destinationApproved),
 * moves onto agent state (.ra/.git/.agents/.codex, AGENTS.md/RA.md,
 * credential files, the installed runtime) are refused, an existing
 * destination is never clobbered, and a source changed since this
 * session read it is a stale-read refusal like any other edit.
 * Capability verb is "edit" (PROVISIONAL: no separate move verb, so
 * whitelists/subsets that allow editing keep working).
 */
export function toolMove(
  ctx: ToolContext,
  src: string,
  dest: string,
  opts: { destinationApproved?: boolean } = {},
): string {
  if (!ctxCwd(ctx) || !isStr(src) || !isStr(dest)) return "Error: unreadable MOVE arguments; no change made";
  if (guardHostile(ctx)) return UNREADABLE_GUARD;
  const srcAbs = safePath(ctx.cwd, src);
  const destAbs = safePath(ctx.cwd, dest);
  assertTool(capsOf(ctx), "edit");
  const rel = (abs: string) => relative(realpathSync(ctx.cwd), abs);
  if (isControlRelPath(rel(destAbs))) {
    return `Error: move refused (agent-state destination): ${dest} is agent state/control territory — moves onto it are never allowed. Pick a destination inside the project tree.`;
  }
  if (isControlRelPath(rel(srcAbs))) {
    return `Error: move refused (agent-state source): ${src} is agent state/control territory — it cannot be moved by the agent.`;
  }
  try {
    assertFileAccess(srcAbs, true, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
    assertFileAccess(destAbs, true, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  } catch (e) {
    return `Error: move refused (protected path): ${e instanceof Error ? e.message : String(e)}`;
  }
  if (safeGet(opts, "destinationApproved") !== true) {
    return `Error: move refused (destination approval required): MOVE ${src} -> ${dest} needs destination approval before it applies.`;
  }
  if (!existsSync(srcAbs)) return `Error: file not found: ${src}`;
  if (statSync(srcAbs).isDirectory()) return `Error: ${src} is a directory; MOVE renames files only`;
  if (!statSync(srcAbs).isFile()) return `Error: ${src} is not a regular file; MOVE renames regular files only`;
  if (existsSync(destAbs)) return `Error: move refused (destination exists): ${dest} already exists — refusing to clobber it. Move it aside or pick another destination.`;
  const stale = staleReadRefusal(ctx, srcAbs, src) ?? staleReadRefusal(ctx, destAbs, dest);
  if (stale) return stale;
  const movedFingerprint = fingerprintFile(srcAbs);
  captureBaseline(ctx, srcAbs);
  captureBaseline(ctx, destAbs);
  snapshotFile(ctx.cwd, src);
  mkdirSync(dirname(destAbs), { recursive: true });
  renameSync(srcAbs, destAbs);
  forgetFingerprint(ctx, srcAbs);
  recordFingerprintValue(ctx, destAbs, movedFingerprint);
  accountMutation(ctx, destAbs);
  return `Moved ${relative(ctx.cwd, srcAbs)} -> ${relative(ctx.cwd, destAbs)}`;
}

// ------------------------------------------------------------------
// Edit previews (P8 W1-B3): compute the post-edit content WITHOUT
// touching disk, so the approval/review gate can show a diff and a
// rejection provably never writes. Errors mirror the apply tools'
// named failures so the model hears the same message either way.

export type EditPreview = { ok: true; oldText: string; newText: string } | { ok: false; error: string };

function readForPreview(ctx: ToolContext, path: string): { abs: string; content: string } | { error: string } {
  if (!ctxCwd(ctx) || !isStr(path)) return { error: UNREADABLE_CTX };
  let abs: string;
  try {
    abs = safePath(ctx.cwd, path);
    assertFileAccess(abs, true, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  } catch (e) {
    return { error: `Error: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!existsSync(abs)) {
    try { recordFingerprintIfAbsent(ctx, abs, null); } catch { /* unreadable store */ }
    return { error: `Error: file not found: ${path}` };
  }
  if (statSync(abs).isDirectory()) return { error: `Error: ${path} is a directory; use LIST on it or READ a file inside it` };
  const bounded = readFileBounded(abs, AGENT_FILE_EDIT_MAX_BYTES);
  if (!bounded.ok) return { error: agentEditRefusal(path, bounded) };
  try { recordFingerprintIfAbsent(ctx, abs, bounded.buf); } catch { /* unreadable store */ }
  return { abs, content: bounded.buf.toString("utf-8") };
}

export function previewWrite(ctx: ToolContext, path: string, content: string): EditPreview {
  if (!ctxCwd(ctx) || !isStr(path) || !isStr(content)) return { ok: false, error: "Error: unreadable WRITE arguments; no change made" };
  let abs: string;
  try {
    abs = safePath(ctx.cwd, path);
    assertFileAccess(abs, true, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
  } catch (e) {
    return { ok: false, error: `Error: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!content.trim()) return { ok: false, error: `Error: WRITE to ${path} had empty content; emit the full file body inside the tool call` };
  if (!existsSync(abs)) {
    try { recordFingerprintIfAbsent(ctx, abs, null); } catch { /* unreadable store */ }
    return { ok: true, oldText: "", newText: redact(content).text };
  }
  if (statSync(abs).isDirectory()) return { ok: false, error: `Error: ${path} is a directory; use LIST on it or READ a file inside it` };
  const bounded = readFileBounded(abs, AGENT_FILE_EDIT_MAX_BYTES);
  if (!bounded.ok) return { ok: false, error: agentEditRefusal(path, bounded) };
  try { recordFingerprintIfAbsent(ctx, abs, bounded.buf); } catch { /* unreadable store */ }
  return { ok: true, oldText: bounded.buf.toString("utf-8"), newText: redact(content).text };
}

export function previewEdit(ctx: ToolContext, path: string, oldStr: string, newStr: string): EditPreview {
  if (!isStr(oldStr) || !isStr(newStr)) return { ok: false, error: "Error: unreadable EDIT arguments; no change made" };
  const r = readForPreview(ctx, path);
  if ("error" in r) return { ok: false, error: r.error };
  if (!r.content.includes(oldStr)) return { ok: false, error: `Error: old_string not found in ${path}` };
  if (!oldStr || r.content.split(oldStr).length !== 2) return { ok: false, error: `Error: old_string must match exactly once in ${path}` };
  return { ok: true, oldText: r.content, newText: redact(r.content.replace(oldStr, newStr)).text };
}

export function previewMultiEdit(ctx: ToolContext, path: string, ops: EditOp[]): EditPreview {
  if (!validOps(ops)) return { ok: false, error: "Error: unreadable MULTIEDIT arguments; no change made" };
  const r = readForPreview(ctx, path);
  if ("error" in r) return { ok: false, error: r.error };
  let content = r.content;
  for (const op of ops) {
    if (!content.includes(op.old)) return { ok: false, error: `Error: old_string not found: ${op.old.slice(0, 40)}` };
    if (!op.old || content.split(op.old).length !== 2) return { ok: false, error: `Error: old_string must match exactly once in ${path}` };
    content = content.replace(op.old, op.new);
  }
  return { ok: true, oldText: r.content, newText: redact(content).text };
}

export function previewApplyEdit(ctx: ToolContext, path: string, editText: string, profile: HarnessProfile): EditPreview {
  if (!isStr(editText) || !isStr(safeGet(profile, "editFormat"))) return { ok: false, error: "Error: unreadable APPLYEDIT arguments; no change made" };
  const r = readForPreview(ctx, path);
  if ("error" in r) return { ok: false, error: r.error };
  const applied = applyProfileEdit(r.content, editText, profile);
  if (!applied.ok || applied.content === undefined) {
    return { ok: false, error: `Error: ${profile.editFormat} edit rejected for ${path}: ${applied.error ?? "could not apply"}` };
  }
  return { ok: true, oldText: r.content, newText: redact(applied.content).text };
}

/** Glob/grep walk caps (W1-m residual, 2026-12-20; PROVISIONAL,
 *  director may retune): `Bun.Glob.scan()` traversed the whole tree
 *  internally — non-matching entries never yielded, so no counter
 *  could bound a huge/hostile cwd, and the 100-match / 50-hit caps
 *  presented a subset as complete. Now a streaming bounded walk
 *  (per-dir + total-scanned + depth caps) feeds `Bun.Glob.match`;
 *  truncation is named in the result, never silent. Normal trees
 *  are identical, incl. Bun scan semantics: dot-entries and
 *  symlinks are skipped unless the pattern segment at that depth
 *  names them literally / starts with a dot. */
export const TOOL_GLOB_MATCH_MAX = 100;
export const TOOL_GLOB_SCAN_MAX = 8192;
export const TOOL_GREP_HIT_MAX = 50;
export const TOOL_GREP_SCAN_MAX = 4096;
export const TOOL_GLOB_DIR_SCAN_MAX = 4096;
export const TOOL_GLOB_MAX_DEPTH = 64;

export interface GlobWalkResult {
  /** Matching files, capped at matchMax. */
  files: string[];
  /** Entries visited across the whole walk. */
  scanned: number;
  /** Walk stopped early (scan/dir/depth cap, unreadable subdir). */
  truncated: boolean;
  /** At least one more match existed past matchMax. */
  moreMatches: boolean;
}

function clampWalkCap(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0;
}

export function walkGlobFiles(
  cwd: string,
  pattern: string,
  opts: { scanMax?: number; dirScanMax?: number; maxDepth?: number; matchMax?: number } = {},
): GlobWalkResult {
  if (!isStr(cwd) || !cwd.trim() || !isStr(pattern)) return { files: [], scanned: 0, truncated: true, moreMatches: false };
  const opt = (k: string) => safeGet(opts, k) as number | undefined;
  const scanMax = clampWalkCap(opt("scanMax") ?? TOOL_GLOB_SCAN_MAX);
  const dirScanMax = clampWalkCap(opt("dirScanMax") ?? TOOL_GLOB_DIR_SCAN_MAX);
  const maxDepth = clampWalkCap(opt("maxDepth") ?? TOOL_GLOB_MAX_DEPTH);
  const matchMax = opt("matchMax") === undefined ? Number.MAX_SAFE_INTEGER : clampWalkCap(opt("matchMax")!);
  const prefix = pattern.startsWith("./") ? "./" : "";
  const pat = prefix ? pattern.slice(2) : pattern;
  const segments = pat.split("/");
  const glob = new Bun.Glob(pat);
  const files: string[] = [];
  let scanned = 0;
  let truncated = false;
  let moreMatches = false;
  let stopped = false;
  const walk = (dir: string, depth: number): void => {
    if (stopped) return;
    if (depth > maxDepth) { truncated = true; return; }
    let result;
    try {
      result = scanDirBounded(dir ? join(cwd, dir) : cwd, dirScanMax, (name, entry) => {
        if (stopped) return false;
        if (scanned >= scanMax) { truncated = true; stopped = true; return false; }
        scanned++;
        const rel = dir ? `${dir}/${name}` : name;
        const seg = segments[depth] ?? "";
        const isSymlink = entry.isSymbolicLink();
        if (name.startsWith(".") && !seg.startsWith(".")) return;
        if (isSymlink && seg !== name) return;
        let isDir = entry.isDirectory();
        let isFile = entry.isFile();
        if (isSymlink) {
          try {
            const st = statSync(join(cwd, rel));
            isDir = st.isDirectory(); isFile = st.isFile();
          } catch { return; }
        }
        if (isDir) { walk(rel, depth + 1); return !stopped; }
        if (!isFile) return;
        if (glob.match(rel)) {
          if (files.length >= matchMax) { moreMatches = true; stopped = true; return false; }
          files.push(prefix + rel);
        }
      });
    } catch (e) {
      if (depth === 0) throw e; // missing cwd: same throw as Bun scan
      truncated = true; // unreadable subdir: partial, named
      return;
    }
    if (result.truncated) truncated = true;
  };
  walk("", 0);
  return { files, scanned, truncated, moreMatches };
}

function globPatternRefusal(pattern: string): string | null {
  if (!isStr(pattern)) return "Error: unreadable glob pattern";
  if (!pattern.trim()) return "Error: glob pattern is empty";
  if (pattern.startsWith("/") || pattern.split("/").includes("..")) {
    return `Error: glob pattern must be relative and stay inside the project: ${pattern}`;
  }
  return null;
}

export async function toolGlob(ctx: ToolContext, pattern: string): Promise<string> {
  if (!ctxCwd(ctx)) return UNREADABLE_CTX;
  const refusal = globPatternRefusal(pattern);
  if (refusal) return refusal;
  safeSignal(ctx)?.throwIfAborted();
  const r = walkGlobFiles(ctx.cwd, pattern, { matchMax: TOOL_GLOB_MATCH_MAX });
  const lines = [...r.files];
  if (r.moreMatches) lines.push(`[glob truncated: more than ${TOOL_GLOB_MATCH_MAX} matches — narrow the pattern; results partial]`);
  if (r.truncated) lines.push(`[glob truncated: walk scanned ${r.scanned} entries (cap ${TOOL_GLOB_SCAN_MAX}) — results partial]`);
  return lines.join("\n") || "(no matches)";
}

/** rg-path grep honesty (W1-m residual, 2026-12-20; PROVISIONAL):
 *  the rg path never searched the tree at all — no path argument
 *  plus runCommand's piped stdin made rg search the empty pipe,
 *  exit 1 was trusted as "(no matches)", and the fallback never
 *  ran. It also had none of the fallback's bounds: no 50-hit cap,
 *  runCommand's 100k tail-slice dropped head hits (possibly
 *  mid-line) silently, a 10s timeout silently re-ran the bounded
 *  fallback with different semantics, and absolute/`..`/empty
 *  globs + empty patterns were not refused (empty pattern matches
 *  every file). Now rg gets an explicit "." path, both paths
 *  share the hit cap and refusals, and every partial result
 *  names why it is partial. A timeout returns the partial hits
 *  named as such instead of silently switching engines
 *  (PROVISIONAL). */
export function formatRgGrepResult(
  stdout: string,
  opts: { stdoutTruncated?: boolean; timedOut?: boolean } = {},
): string {
  if (!isStr(stdout)) return "(no matches)";
  const stdoutTruncated = safeGet(opts, "stdoutTruncated") === true;
  const timedOut = safeGet(opts, "timedOut") === true;
  let lines = stdout.split("\n").map((l) => l.trimEnd()).filter((l) => l.length > 0)
    .map((l) => (l.startsWith("./") ? l.slice(2) : l));
  // Tail-sliced stdout: the first line may be a mid-path fragment.
  if (stdoutTruncated && lines.length > 0) lines = lines.slice(1);
  const moreHits = lines.length > TOOL_GREP_HIT_MAX;
  const out = lines.slice(0, TOOL_GREP_HIT_MAX);
  if (moreHits) out.push(`[grep truncated: more than ${TOOL_GREP_HIT_MAX} hits — narrow the pattern; results partial]`);
  if (stdoutTruncated) out.push("[grep truncated: rg output exceeded the command output cap, earliest hits dropped — narrow the pattern; results partial]");
  if (timedOut) {
    if (out.length === 0) return "(no matches before rg timed out after 10s — results partial)";
    out.push("[grep truncated: rg timed out after 10s — results partial]");
  }
  return out.join("\n") || "(no matches)";
}

export async function toolGrep(ctx: ToolContext, pattern: string, globPat = "**/*"): Promise<string> {
  if (!ctxCwd(ctx)) return UNREADABLE_CTX;
  if (!isStr(pattern)) return "Error: unreadable grep pattern";
  if (!pattern) return "Error: grep pattern is empty";
  const refusal = globPatternRefusal(globPat);
  if (refusal) return refusal;
  try {
    // Explicit "." path: without it rg searches the piped stdin
    // (empty) instead of the tree and exits 1 — trusted above as
    // no-matches, so GREP silently never found anything.
    const result = await runCommand(ctx, ["rg", "-l", "--glob", globPat, "--", pattern, "."], { tool: "grep", timeoutMs: 10000 });
    if (result.timedOut) return formatRgGrepResult(result.stdout, { stdoutTruncated: result.stdoutTruncated, timedOut: true });
    if (result.code !== 0 && result.code !== 1) throw new Error(result.stderr || "rg failed");
    return formatRgGrepResult(result.stdout, { stdoutTruncated: result.stdoutTruncated });
  } catch {
    safeSignal(ctx)?.throwIfAborted();
    const walk = walkGlobFiles(ctx.cwd, globPat, { scanMax: TOOL_GREP_SCAN_MAX });
    const hits: string[] = [];
    let moreHits = false;
    for (const m of walk.files) {
      try {
        const path = safePath(ctx.cwd, m); assertFileAccess(path, false, ctx.cwd, { allowCredentialPaths: allowCred(ctx) });
        const bounded = readFileBounded(path, AGENT_FILE_READ_MAX_BYTES);
        if (bounded.ok && bounded.buf.toString("utf-8").includes(pattern)) {
          if (hits.length >= TOOL_GREP_HIT_MAX) { moreHits = true; break; }
          hits.push(m);
        }
      } catch {
        /* skip */
      }
    }
    const lines = [...hits];
    if (moreHits) lines.push(`[grep truncated: more than ${TOOL_GREP_HIT_MAX} hits — narrow the pattern; results partial]`);
    if (walk.truncated) lines.push(`[grep truncated: fallback walk scanned ${walk.scanned} entries (cap ${TOOL_GREP_SCAN_MAX}) — results partial]`);
    return lines.join("\n") || "(no matches)";
  }
}

// Windows has no /bin/bash — PATH lookup finds Git-Bash's bash.exe (git
// ships with it on every CI runner and dev box).
const BASH = process.platform === "win32" ? "bash" : "/bin/bash";

export async function toolBash(ctx: ToolContext, command: string, timeoutMs = 60000): Promise<string> {
  if (!ctxCwd(ctx)) return UNREADABLE_CTX;
  if (!isStr(command)) return "Error: unreadable BASH command (expected text); no command run";
  const safe = redact(command).text;
  const result = await runCommand(ctx, [BASH, "-c", safe], { timeoutMs });
  const notes = commandTruncationNotes(result);
  return redact(`$ ${safe}\n[${result.sandbox}]\nexit ${result.code ?? "signal"}${result.timedOut ? " (timeout)" : ""}\n${result.stdout}${result.stderr ? `\nstderr:\n${result.stderr}` : ""}${notes.length ? `\n${notes.join("\n")}` : ""}`.trim()).text;
}

// ------------------------------------------------------------------
// Background bash (P8 W1-M9): long builds/servers run detached; the
// model polls output by job id and gets a completion notice on the
// next poll. Jobs are process-scoped, capped, and killable by name.

export interface BgJob {
  id: string;
  command: string;
  startedAt: number;
  done: boolean;
  exitCode: number | null;
  output: string;
  /** Capture/bg-cap truncation notes, shown on every poll. */
  truncationNotes?: string[];
  noticeDelivered: boolean;
}

const bgJobs = new Map<string, BgJob>();
let bgSeq = 0;
export const BG_MAX_JOBS = 16;
const BG_OUTPUT_CAP = 64_000;
/** W1-m residual (2026-12-21): the running cap never bounded RETAINED
 *  finished jobs — each kept up to BG_OUTPUT_CAP chars forever, so a
 *  model loop starting batches of trivial jobs grew this Map (and the
 *  unknown-id poll's known-list) without limit (~1 MB retained per
 *  16-job batch of 60k-output jobs, proven live). Finished jobs are
 *  now retained newest-first up to this cap (PROVISIONAL, mirrors the
 *  running cap); eviction prefers jobs whose completion notice was
 *  already delivered, so an unpolled finish survives longest. The
 *  stored command is likewise capped (execution still uses the full
 *  command) so one job's retained footprint is bounded whole. */
export const BG_MAX_DONE_JOBS = 16;
export const BG_COMMAND_CAP = 2_000;

function pruneBgJobs(): void {
  const done = [...bgJobs.values()].filter((j) => j.done);
  let excess = done.length - BG_MAX_DONE_JOBS;
  if (excess <= 0) return;
  const evictOrder = [
    ...done.filter((j) => j.noticeDelivered),
    ...done.filter((j) => !j.noticeDelivered),
  ];
  for (const job of evictOrder) {
    if (excess-- <= 0) break;
    bgJobs.delete(job.id);
  }
}

export function listBgJobs(): BgJob[] {
  return [...bgJobs.values()];
}

export async function toolBashBackground(ctx: ToolContext, command: string): Promise<string> {
  if (!ctxCwd(ctx)) return UNREADABLE_CTX;
  if (!isStr(command)) return "Error: unreadable BASH_BG command (expected text); no job started";
  if ([...bgJobs.values()].filter((j) => !j.done).length >= BG_MAX_JOBS) {
    return `Error: too many background jobs running (${BG_MAX_JOBS}); poll or kill one with BASH_POLL <id> kill`;
  }
  const safe = redact(command).text;
  const id = `bg-${++bgSeq}`;
  const storedCommand = safe.length > BG_COMMAND_CAP
    ? `${safe.slice(0, BG_COMMAND_CAP)}… [command truncated for display at ${BG_COMMAND_CAP} chars; full command ran]`
    : safe;
  const job: BgJob = { id, command: storedCommand, startedAt: Date.now(), done: false, exitCode: null, output: "", noticeDelivered: false };
  bgJobs.set(id, job);
  // Detached: runCommand resolves at exit; we accumulate into the job.
  void runCommand(ctx, [BASH, "-c", safe], { timeoutMs: 30 * 60_000 })
    .then((r) => {
      job.done = true;
      job.exitCode = r.code;
      const full = `${r.stdout}${r.stderr ? `\nstderr:\n${r.stderr}` : ""}${r.timedOut ? "\n(timed out after 30m)" : ""}`;
      job.truncationNotes = commandTruncationNotes(r);
      if (full.length > BG_OUTPUT_CAP) job.truncationNotes.push(`[background output truncated: stored output capped at the last ${BG_OUTPUT_CAP} chars, earliest output dropped]`);
      job.output = full.slice(-BG_OUTPUT_CAP);
      pruneBgJobs();
    })
    .catch((e) => {
      job.done = true;
      job.exitCode = null;
      job.output = `Error: background job failed to run: ${String(e).slice(0, BG_OUTPUT_CAP)}`;
      pruneBgJobs();
    });
  return `Started background job ${id}: ${storedCommand}\nPoll with BASH_POLL ${id}; kill with BASH_POLL ${id} kill.`;
}

export function toolBashPoll(id: string, action?: string): string {
  if (!isStr(id)) return "Error: unreadable background job id (expected text like bg-1). Start one with BASH_BG <command>.";
  const job = bgJobs.get(id.trim());
  if (!job) {
    const known = [...bgJobs.keys()];
    const shown = known.slice(-BG_MAX_DONE_JOBS);
    const more = known.length > shown.length ? `, +${known.length - shown.length} more` : "";
    return `Error: unknown background job '${id.length > 512 ? `${id.slice(0, 512)}… [id truncated at 512 chars]` : id}' (known: ${shown.join(", ") || "none"}${more}; only the newest ${BG_MAX_DONE_JOBS} finished jobs are retained — older results are evicted). Start one with BASH_BG <command>.`;
  }
  if (action === "kill") {
    // runCommand owns the child; marking done + dropping is the
    // process-scoped kill (the sandbox wrapper reaps on timeout).
    job.done = true;
    job.output += "\n[killed by BASH_POLL kill]";
    bgJobs.delete(job.id);
    return `Killed background job ${job.id}: ${job.command}`;
  }
  const elapsed = ((Date.now() - job.startedAt) / 1000).toFixed(1);
  if (!job.done) return `Job ${job.id} running (${elapsed}s): ${job.command}\n(no output yet — poll again)`;
  const notice = job.noticeDelivered ? "" : `\n[notice: background job ${job.id} finished]`;
  job.noticeDelivered = true;
  const shown = job.output.slice(-4000);
  const notes = [...(job.truncationNotes ?? [])];
  if (job.output.length > shown.length) notes.push(`[poll truncated: showing last ${shown.length} of ${job.output.length} stored chars]`);
  return redact(`Job ${job.id} finished in ${elapsed}s, exit ${job.exitCode ?? "signal"}: ${job.command}\n${shown}${notes.length ? `\n${notes.join("\n")}` : ""}${notice}`.trim()).text;
}

/** Test seam: reset the background registry. */
export function resetBgJobs(): void {
  bgJobs.clear();
  bgSeq = 0;
}

/**
 * TEST tool (ra.76) — run the project's test suite inside the sandbox.
 * Detects the runner from package.json scripts / repo shape. `target`
 * optionally narrows the run (a file or filter the runner understands).
 */
export async function toolTest(ctx: ToolContext, target?: string, timeoutMs = 180000): Promise<string> {
  if (!ctxCwd(ctx)) return UNREADABLE_CTX;
  if (target !== undefined && !isStr(target)) return "Error: unreadable TEST target (expected text); no test run";
  let cmd = "";
  const pkgPath = safePathOrNull(ctx.cwd, "package.json");
  if (pkgPath) {
    let testScript = "";
    // W1-m residual (2026-12-20): package.json was read whole
    // unbounded (fifo blocked, huge file OOM'd before runner
    // detection). Missing/invalid keep the old fall-through;
    // oversize/non-file refuse BY NAME instead of silently
    // guessing a runner. Cap PROVISIONAL.
    const pkgRead = readJsonFileBounded(pkgPath, PACKAGE_JSON_MAX_BYTES);
    if (!pkgRead.ok && (pkgRead.reason === "too_large" || pkgRead.reason === "unreadable")) {
      return pkgRead.reason === "too_large"
        ? `Error: package.json is too large to read whole (${pkgRead.size} bytes exceeds the ${PACKAGE_JSON_MAX_BYTES}-byte cap); TEST cannot detect the runner — run BASH directly with your command`
        : "Error: package.json is not a readable regular file; TEST cannot detect the runner — run BASH directly with your command";
    }
    if (pkgRead.ok) {
      const pkg = pkgRead.value as { scripts?: Record<string, string> };
      const t = pkg?.scripts?.test;
      if (typeof t === "string" && t !== "echo \"Error: no test specified\" && exit 1") testScript = t;
    }
    // Directly invocable runners (bun/pytest/vitest/jest) skip `npm test` —
    // the sandbox often blocks node's npm bootstrap outside the workspace.
    if (/^(bun|pytest|vitest|jest|tsx|deno)(\s|$)/.test(testScript)) {
      cmd = [testScript, target].filter(Boolean).join(" ");
    } else if (testScript) {
      cmd = ["npm", "test", "--", target].filter(Boolean).join(" ");
    } else {
      cmd = ["bun", "test", target].filter(Boolean).join(" ");
    }
  } else if (existsSync(join(ctx.cwd, "pytest.ini")) || existsSync(join(ctx.cwd, "tests"))) {
    cmd = ["pytest", target].filter(Boolean).join(" ");
  }
  if (!cmd) return "Error: no test runner detected (package.json scripts.test or pytest). Run BASH directly with your command.";
  const result = await runCommand(ctx, [BASH, "-c", cmd], { timeoutMs });
  const allLines = (result.stdout + (result.stderr ? `\n${result.stderr}` : "")).trim().split("\n");
  const tail = allLines.slice(-15).join("\n");
  const summary = tail.match(/(\d+\s+(?:pass|passed|passing)|\d+\s+(?:fail|failed|failing)|(\d+)\s+skipped|exit\s+\d+|\d+\/\d+)/gi)?.slice(0, 6).join(" · ") ?? "";
  const notes = commandTruncationNotes(result);
  if (allLines.length > 15) notes.push(`[test output truncated: showing last 15 of ${allLines.length} captured lines${result.stdoutTruncated || result.stderrTruncated ? "; summary computed from the captured tail only" : ""}]`);
  return `TEST ${cmd}\n[${result.sandbox}] exit ${result.code ?? "signal"}${result.timedOut ? " (timeout)" : ""}${summary ? ` · ${summary}` : ""}\n${tail.slice(-2000)}${notes.length ? `\n${notes.join("\n")}` : ""}`;
}

function safePathOrNull(cwd: string, p: string): string | null {
  try { return safePath(cwd, p); } catch { return null; }
}

/**
 * WEBSEARCH tool (ra.76) — optional key-based web search (Brave or Tavily),
 * airgap-aware, zero hard dependencies. Returns top results with snippets.
 */
/** PROVISIONAL query cap: bounds URL/body size on hostile input. */
export const WEBSEARCH_QUERY_CAP = 500;
/** PROVISIONAL body cap: 5-result search payloads are small; a hostile/
 *  wedged endpoint must not stream unbounded into res.json()/res.text(). */
export const WEBSEARCH_BODY_CAP = 1048576;
export const WEBSEARCH_HIT_CAP = 5;
const WEBSEARCH_TITLE_CAP = 200;
const WEBSEARCH_URL_CAP = 2048;

async function cancelUnread(res: Response): Promise<void> {
  try { await res.body?.cancel(); } catch { /* already closed */ }
}

/** Capped body read for search providers; null = exceeded cap (named
 *  by caller, partial payloads are never parsed as if whole). */
async function readSearchBody(res: Response, signal: AbortSignal): Promise<string | null> {
  const { text, truncated } = await readBodyCapped(res, WEBSEARCH_BODY_CAP, signal);
  return truncated ? null : text;
}

type SearchHit = { title: string; url: string; snippet: string };
/** Shape-check provider JSON: non-object/non-array/garbage entries are
 *  dropped or named malformed, fields capped before echo to the model. */
function parseSearchHits(json: unknown, key: "web" | "results", snippetKey: "description" | "content"): SearchHit[] | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const arr = (json as Record<string, unknown>)[key];
  if (arr === undefined) return [];
  if (!Array.isArray(arr)) return null;
  const hits: SearchHit[] = [];
  for (const e of arr) {
    if (hits.length >= WEBSEARCH_HIT_CAP) break;
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    const r = e as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const url = str(r.url).slice(0, WEBSEARCH_URL_CAP);
    const title = str(r.title).replace(/<[^>]+>/g, "").slice(0, WEBSEARCH_TITLE_CAP) || url;
    if (!title && !url) continue;
    hits.push({ title, url, snippet: str(r[snippetKey]).replace(/<[^>]+>/g, "").slice(0, 200) });
  }
  return hits;
}
export type WebSearchFetch = (input: string, init?: RequestInit) => Promise<Response>;

export async function toolWebSearch(query: string, env: Record<string, string | undefined> = process.env, airgap = false, timeoutMs = 15000, fetchImpl: WebSearchFetch = fetch): Promise<string> {
  if (!isStr(query)) return "Error: WEBSEARCH needs a query";
  const raw = query.trim();
  if (!raw) return "Error: WEBSEARCH needs a query";
  const q = raw.slice(0, WEBSEARCH_QUERY_CAP);
  if (airgap) return "Error: websearch blocked in air-gapped mode";
  if (!env || typeof env !== "object" || typeof fetchImpl !== "function") return "Error: unreadable websearch configuration; no search run";
  timeoutMs = boundWebTimeoutMs(timeoutMs);
  const braveRaw = safeGet(env, "BRAVE_SEARCH_API_KEY");
  const tavilyRaw = safeGet(env, "TAVILY_API_KEY");
  const brave = isStr(braveRaw) && braveRaw ? braveRaw : undefined;
  const tavily = isStr(tavilyRaw) && tavilyRaw ? tavilyRaw : undefined;
  if (!brave && !tavily) {
    // P8 W1-M10: keyless path (DuckDuckGo lite) so search works with
    // no key; keyed providers above stay the quality path. A keyless
    // failure names the exact keys that would fix it.
    return keylessWebSearch(q, timeoutMs, fetchImpl);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    if (brave) {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=5`;
      const res = await fetchImpl(url, { headers: { Accept: "application/json", "X-Subscription-Token": brave }, signal: ctrl.signal });
      if (!res.ok) { await cancelUnread(res); return `Error: Brave search HTTP ${res.status}. Next: check BRAVE_SEARCH_API_KEY, or unset it to use the keyless path, or WEBFETCH a known URL.`; }
      const body = await readSearchBody(res, ctrl.signal);
      if (body === null) return `Error: Brave search response exceeded ${WEBSEARCH_BODY_CAP} bytes and was discarded. Next: retry, unset BRAVE_SEARCH_API_KEY to use the keyless path, or WEBFETCH a known URL.`;
      let parsed: unknown;
      try { parsed = JSON.parse(body); } catch { return `Error: Brave search returned malformed JSON. Next: retry, or unset BRAVE_SEARCH_API_KEY to use the keyless path.`; }
      const hits = parseSearchHits(parsed, "web", "description");
      if (hits === null) return `Error: Brave search returned an unexpected response shape. Next: retry, or unset BRAVE_SEARCH_API_KEY to use the keyless path.`;
      if (!hits.length) return `(no results for: ${q})`;
      return [`websearch (brave): ${q}`, ...hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet}`)].join("\n");
    }
    const res = await fetchImpl("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: tavily, query: q, max_results: 5 }),
      signal: ctrl.signal,
    });
    if (!res.ok) { await cancelUnread(res); return `Error: Tavily search HTTP ${res.status}. Next: check TAVILY_API_KEY, or unset it to use the keyless path, or WEBFETCH a known URL.`; }
    const body = await readSearchBody(res, ctrl.signal);
    if (body === null) return `Error: Tavily search response exceeded ${WEBSEARCH_BODY_CAP} bytes and was discarded. Next: retry, unset TAVILY_API_KEY to use the keyless path, or WEBFETCH a known URL.`;
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { return `Error: Tavily search returned malformed JSON. Next: retry, or unset TAVILY_API_KEY to use the keyless path.`; }
    const hits = parseSearchHits(parsed, "results", "content");
    if (hits === null) return `Error: Tavily search returned an unexpected response shape. Next: retry, or unset TAVILY_API_KEY to use the keyless path.`;
    if (!hits.length) return `(no results for: ${q})`;
    return [`websearch (tavily): ${q}`, ...hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet}`)].join("\n");
  } catch (e) {
    if (ctrl.signal.aborted) return `Error: websearch timed out after ${timeoutMs}ms. Next: retry, unset the search key to use the keyless path, or WEBFETCH a known URL.`;
    return `Error: websearch failed: ${redact(String(e)).text.slice(0, 200)}. Next: check the search key/network, or WEBFETCH a known URL.`;
  } finally {
    clearTimeout(timer);
  }
}

/** Parse DuckDuckGo-lite result HTML into title/url/snippet rows (pure, test-pinned). */
export function parseDuckDuckGoLite(html: string): Array<{ title: string; url: string; snippet: string }> {
  if (!isStr(html)) return [];
  const out: Array<{ title: string; url: string; snippet: string }> = [];
  const strip = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
  const linkRe = /<a[^>]*href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>|<a[^>]*class=['"]result-link['"][^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetRe = /<td class='result-snippet'>([\s\S]*?)<\/td>/g;
  const snippets = [...html.matchAll(snippetRe)].map((m) => strip(m[1]!));
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = linkRe.exec(html)) !== null && out.length < 5) {
    let url = (m[1] ?? m[3])!;
    const uddg = url.match(/[?&]uddg=([^&]+)/);
    if (uddg) { try { url = decodeURIComponent(uddg[1]!); } catch { /* keep raw */ } }
    out.push({ title: strip((m[2] ?? m[4])!).slice(0, WEBSEARCH_TITLE_CAP), url: url.slice(0, WEBSEARCH_URL_CAP), snippet: (snippets[i] ?? "").slice(0, 200) });
    i++;
  }
  return out;
}

async function keylessWebSearch(q: string, timeoutMs: number, fetchImpl: WebSearchFetch): Promise<string> {
  timeoutMs = boundWebTimeoutMs(timeoutMs);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; RA/1.0)" },
      signal: ctrl.signal,
    });
    if (!res.ok) { await cancelUnread(res); return `Error: keyless websearch HTTP ${res.status}. Next: set BRAVE_SEARCH_API_KEY or TAVILY_API_KEY for the keyed search path.`; }
    const body = await readSearchBody(res, ctrl.signal);
    if (body === null) return `Error: keyless websearch response exceeded ${WEBSEARCH_BODY_CAP} bytes and was discarded. Next: set BRAVE_SEARCH_API_KEY or TAVILY_API_KEY for the keyed search path, or use WEBFETCH on a known URL.`;
    const hits = parseDuckDuckGoLite(body);
    if (!hits.length) return `(no keyless results for: ${q} — set BRAVE_SEARCH_API_KEY or TAVILY_API_KEY for the keyed path)`;
    return [`websearch (keyless duckduckgo): ${q}`, ...hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet}`)].join("\n");
  } catch (e) {
    if (ctrl.signal.aborted) return `Error: keyless websearch timed out after ${timeoutMs}ms. Next: retry, set BRAVE_SEARCH_API_KEY or TAVILY_API_KEY for the keyed path, or use WEBFETCH on a known URL.`;
    return `Error: keyless websearch failed: ${redact(String(e)).text.slice(0, 200)}. Next: set BRAVE_SEARCH_API_KEY or TAVILY_API_KEY, or use WEBFETCH on a known URL.`;
  } finally {
    clearTimeout(timer);
  }
}

/** PROVISIONAL caps: bound hostile URL echo + response-body memory. */
export const WEBFETCH_URL_CAP = 2048;
export const WEBFETCH_BODY_CAP = 262144;
export const WEBFETCH_TEXT_CAP = 4000;
/** PROVISIONAL redirect cap: hops are followed manually so every
 *  Location is re-checked (protocol + airgap locality) BEFORE it is
 *  fetched — redirect:"follow" checked only the first host, so a
 *  local URL could 302 an air-gapped fetch to the cloud. */
export const WEBFETCH_REDIRECT_CAP = 5;

export async function toolWebFetch(url: string, timeoutMs = 15000, airgap = false, signal?: AbortSignal, fetchImpl: WebSearchFetch = fetch): Promise<string> {
  if (!isStr(url)) return "Error: invalid URL: (unreadable). Next: pass a full http(s) URL, or WEBSEARCH the topic.";
  if (typeof fetchImpl !== "function") return "Error: unreadable webfetch configuration; no fetch run";
  if (signal !== undefined && !(signal instanceof AbortSignal)) return "Error: unreadable webfetch cancellation signal; no fetch run";
  timeoutMs = boundWebTimeoutMs(timeoutMs);
  const raw = url.trim();
  if (raw.length > WEBFETCH_URL_CAP) {
    return `Error: URL too long (${raw.length} chars, cap ${WEBFETCH_URL_CAP}): ${raw.slice(0, 80)}… Next: shorten the URL or WEBSEARCH the topic.`;
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return `Error: invalid URL: ${raw.slice(0, 80)}${raw.length > 80 ? "…" : ""}. Next: pass a full http(s) URL, or WEBSEARCH the topic.`;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return `Error: unsupported protocol: ${u.protocol}. Next: use an http(s) URL.`;
  }
  if (airgap && !isLocalUrl(u.host)) {
    return `Error: webfetch blocked in air-gapped mode (${u.host}). Next: fetch a local URL, or leave air-gapped mode.`;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let hops = 0;
  try {
    let res: Response;
    for (;;) {
      res = await fetchImpl(u.toString(), { signal: signal ? AbortSignal.any([ctrl.signal, signal]) : ctrl.signal, redirect: "manual" });
      const location = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
      if (!location) break;
      await cancelUnread(res);
      if (hops >= WEBFETCH_REDIRECT_CAP) {
        return `Error: webfetch stopped after ${WEBFETCH_REDIRECT_CAP} redirects (${u.host}). Next: fetch the final URL directly, or WEBSEARCH the topic.`;
      }
      if (location.length > WEBFETCH_URL_CAP) {
        return `Error: webfetch redirect target too long (${location.length} chars, cap ${WEBFETCH_URL_CAP}) from ${u.host}; not followed. Next: fetch a shorter URL directly.`;
      }
      let next: URL;
      try { next = new URL(location, u); } catch {
        return `Error: webfetch redirect from ${u.host} has an invalid Location; not followed. Next: fetch the target URL directly.`;
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") {
        return `Error: webfetch redirect to unsupported protocol: ${next.protocol} (from ${u.host}); not followed. Next: use an http(s) URL.`;
      }
      if (airgap && !isLocalUrl(next.host)) {
        return `Error: webfetch blocked in air-gapped mode: redirect from ${u.host} to non-local ${next.host}; not followed. Next: fetch a local URL, or leave air-gapped mode.`;
      }
      u = next;
      hops++;
    }
    const { text, truncated } = await readBodyCapped(res, WEBFETCH_BODY_CAP, signal ? AbortSignal.any([ctrl.signal, signal]) : ctrl.signal);
    // Strip <script>/<style> to keep the payload lean for the model.
    const stripped = text
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const notes: string[] = [];
    if (hops) notes.push(`followed ${hops} redirect(s)`);
    if (truncated) notes.push(`body truncated at ${WEBFETCH_BODY_CAP} bytes`);
    if (stripped.length > WEBFETCH_TEXT_CAP) notes.push(`text truncated at ${WEBFETCH_TEXT_CAP} chars of ${stripped.length}`);
    return `HTTP ${res.status} ${u.host}\n${stripped.slice(0, WEBFETCH_TEXT_CAP)}${notes.length ? `\n[${notes.join("; ")}]` : ""}`;
  } catch (e) {
    if (signal?.aborted) return `Error: webfetch cancelled (${u.host})`;
    if (ctrl.signal.aborted) return `Error: webfetch timed out after ${timeoutMs}ms (${u.host}). Next: retry, or WEBSEARCH for an alternate source.`;
    return `Error: webfetch failed (${u.host}): ${String(e).slice(0, 200)}. Next: check the URL/network, or WEBSEARCH the topic.`;
  } finally {
    clearTimeout(timer);
  }
}

/** Read a response body up to `cap` bytes; never buffers unbounded,
 *  and a stalled body cannot hang past the abort signal even if the
 *  fetch implementation does not interrupt the read itself. */
async function readBodyCapped(res: Response, cap: number, signal: AbortSignal): Promise<{ text: string; truncated: boolean }> {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const text = await res.text();
    return text.length > cap ? { text: text.slice(0, cap), truncated: true } : { text, truncated: false };
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await Promise.race([
      reader.read(),
      new Promise<never>((_resolve, reject) => {
        if (signal.aborted) reject(new Error("aborted"));
        else signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
    ]).catch((e) => {
      reader.cancel().catch(() => {});
      throw e;
    });
    if (done) break;
    if (!value) continue;
    if (total + value.length > cap) {
      chunks.push(value.slice(0, cap - total));
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), truncated };
}

export interface TodoItem {
  id: number;
  text: string;
  done: boolean;
}

const TODO_FILE = ".ra/todos.json";

type TodosLoad = { todos: TodoItem[] } | { error: string };

function loadTodos(ctx: ToolContext): TodosLoad {
  if (!ctxCwd(ctx)) return { error: UNREADABLE_CTX };
  const abs = safePath(ctx.cwd, TODO_FILE);
  // W1-m residual (2026-12-20): todos.json was read whole unbounded,
  // and any failure read as [] — so the next TODO add silently
  // overwrote a huge/unreadable list it never parsed. Oversize /
  // non-file now refuse BY NAME with no mutation; missing and
  // small-corrupt keep the old empty/recovery behaviour.
  const r = readJsonFileBounded(abs, TODO_FILE_MAX_BYTES);
  if (!r.ok) {
    if (r.reason === "too_large") {
      return { error: `Error: ${TODO_FILE} is too large to read whole (${r.size} bytes exceeds the ${TODO_FILE_MAX_BYTES}-byte cap); no change made — trim or move the file, then retry` };
    }
    if (r.reason === "unreadable") {
      return { error: `Error: ${TODO_FILE} is not a readable regular file; no change made — fix or move it, then retry` };
    }
    return { todos: [] };
  }
  return { todos: Array.isArray(r.value) ? (r.value as unknown[]).filter((t): t is TodoItem => !!t && typeof t === "object") : [] };
}

function saveTodos(ctx: ToolContext, todos: TodoItem[]): void {
  const abs = safePath(ctx.cwd, TODO_FILE);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, JSON.stringify(todos, null, 2), "utf-8");
}

/**
 * TODO tool — track a task list. Syntax:
 *   TODO add <text>          add an item
 *   TODO done <id>           mark an item complete
 *   TODO list                show the list
 */
/** W1-m echo bounds (PROVISIONAL, 2026-12-21): toolTodo echoed
 *  todo text / caller arg / op whole — list of 100 x 30K-char items
 *  rendered 3,000,891 chars, add echoed a 1M-char arg whole, done/rm
 *  echoed 30K stored text, no-such/unknown-op echoed a 100K arg/op.
 *  Text reuses the formatTodos prose cap (2,048) and row cap
 *  (1,000); arg/op/id echoes use the 512 identifier cap. Stored
 *  data untouched, truncation/omission named, normal output
 *  byte-identical. */
export const TODO_ECHO_ID_MAX_CHARS = 512;
function boundTodoEchoId(value: unknown): string {
  let text: string;
  try { text = String(value ?? ""); } catch { text = ""; }
  if (text.length <= TODO_ECHO_ID_MAX_CHARS) return text;
  return `${text.slice(0, TODO_ECHO_ID_MAX_CHARS)}… [value truncated in todo echo: ${text.length} chars exceeds the ${TODO_ECHO_ID_MAX_CHARS}-char cap]`;
}

export function toolTodo(ctx: ToolContext, command: string): string {
  if (!isStr(command)) return "Error: unreadable TODO command; no change made";
  const loaded = loadTodos(ctx);
  if ("error" in loaded) return loaded.error;
  const todos = loaded.todos;
  const [op, ...rest] = command.trim().split(/\s+/);
  const arg = rest.join(" ").trim();

  if (op === "add") {
    if (!arg) return "Error: TODO add requires text";
    const id = todos.reduce((m, t) => Math.max(m, Number(t?.id) || 0), 0) + 1;
    todos.push({ id, text: arg, done: false });
    saveTodos(ctx, todos);
    return `Added todo #${id}: ${boundTodosRenderText(arg)}`;
  }
  if (op === "done") {
    const id = Number(arg);
    const item = todos.find((t) => t.id === id);
    if (!item) return `Error: no todo #${boundTodoEchoId(arg)}`;
    item.done = true;
    saveTodos(ctx, todos);
    return `Completed todo #${id}: ${boundTodosRenderText(item.text)}`;
  }
  if (op === "rm") {
    const id = Number(arg);
    const idx = todos.findIndex((t) => t.id === id);
    if (idx === -1) return `Error: no todo #${boundTodoEchoId(arg)}`;
    const [removed] = todos.splice(idx, 1);
    saveTodos(ctx, todos);
    return `Removed todo #${id}: ${boundTodosRenderText(removed.text)}`;
  }
  if (op === "list" || op === "") {
    if (!todos.length) return "(no todos)";
    const shown = todos.slice(0, TODOS_RENDER_ROWS_MAX);
    const lines = shown.map((t) => `${safeGet(t, "done") === true ? "[x]" : "[ ]"} #${boundTodoEchoId(safeGet(t, "id"))} ${boundTodosRenderText(safeGet(t, "text") as string)}`);
    if (todos.length > shown.length) lines.push(`  Showing ${shown.length} of ${todos.length} todos (${todos.length - shown.length} more omitted in todo list: exceeds the ${TODOS_RENDER_ROWS_MAX}-row cap; trim the todo file).`);
    return lines.join("\n");
  }
  return `Error: unknown TODO op '${boundTodoEchoId(op)}' (use add/done/rm/list)`;
}

/** Read the project todo list (for the /todos TUI command). */
export function listTodos(ctx: ToolContext): TodoItem[] {
  const loaded = loadTodos(ctx);
  return "error" in loaded ? [] : loaded.todos;
}

/** W1-m render bounds (PROVISIONAL, 2026-12-21): todo text is
 * rendered whole from a 4 MiB-capped file — 100 items x 100K-char
 * text rendered 10,000,689 chars. Prose cap 2,048 / row cap 1,000
 * mirror prior render caps; truncation/omission named, normal
 * lists byte-identical, already-marked cells un-re-truncated. */
export const TODOS_RENDER_TEXT_MAX_CHARS = 2_048;
export const TODOS_RENDER_ROWS_MAX = 1_000;
const TODOS_RENDER_TRUNCATED_RE = /… \[text truncated in todos render: \d+ chars exceeds the \d+-char cap\]$/;
function boundTodosRenderText(text: string): string {
  if (typeof text !== "string") { try { return String(text ?? ""); } catch { return ""; } }
  if (text.length <= TODOS_RENDER_TEXT_MAX_CHARS || TODOS_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, TODOS_RENDER_TEXT_MAX_CHARS)}… [text truncated in todos render: ${text.length} chars exceeds the ${TODOS_RENDER_TEXT_MAX_CHARS}-char cap]`;
}

/** Render the todo list as a user-facing checklist. */
export function formatTodos(todos: TodoItem[]): string {
  const valid = Array.isArray(todos) ? todos.filter((t) => !!t && typeof t === "object") : [];
  if (!valid.length) return "(no todos — the agent adds them via TODO add)";
  const shown = valid.slice(0, TODOS_RENDER_ROWS_MAX);
  const lines = shown.map((t) => `${safeGet(t, "done") === true ? "\u2611" : "\u2610"} #${boundTodoEchoId(safeGet(t, "id"))} ${boundTodosRenderText(safeGet(t, "text") as string)}`);
  if (valid.length > shown.length) lines.push(`  Showing ${shown.length} of ${valid.length} todos (${valid.length - shown.length} more omitted in todos render: exceeds the ${TODOS_RENDER_ROWS_MAX}-row cap; trim the todo file).`);
  return lines.join("\n");
}

/** Sniff an image media type from magic bytes — never trust the filename
 *  (a renamed binary must not ride to the provider as a fake image, and a
 *  real PNG with a wrong extension still attaches honestly). */
export function sniffImageMime(buf: Uint8Array): string | null {
  if (!(buf instanceof Uint8Array)) return null;
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return "image/gif";
  if (buf.length >= 12
    && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
    && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return "image/webp";
  return null;
}

/** Attachment caps (PROVISIONAL, director may retune): vision payloads are
 *  the fattest thing a turn can carry — bound count and bytes, placeholder
 *  the rest honestly instead of silently dropping or blowing the window. */
export const MAX_ATTACHED_IMAGES = 4;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;

export interface ExpandedMentions {
  text: string;
  images: import("../../../anubis/src/ollama.ts").ChatImage[];
  /** Paths actually attached, in mention order (for the transcript note). */
  attached: string[];
  /** Honest refusal notes ("path — reason") for image/binary mentions
   *  that were NOT attached, in mention order. Surfaces name these to
   *  the user; the placeholder in `text` names them to the model. */
  refused: string[];
}

/**
 * Expand `@path` mentions in a prompt (W1-M4 image attach): text files
 * inline as fenced blocks (`@file#L37-42` attaches only those lines),
 * image files attach as provider payload images with a text placeholder
 * in the prompt (the placeholder is what history/transcripts keep — the
 * base64 never persists). Oversize / over-count / unsupported-format /
 * fake-image / missing / project-escaping image mentions become honest
 * "not attached" placeholders (recorded in `refused`); binary files are
 * never inlined as utf-8 garbage. Unresolvable non-image mentions are
 * left as-is (so the model can still see the token). Sentence
 * punctuation after a mention ("@shot.png?") is not part of the path.
 */
export function expandMentionsWithImages(input: string, cwd: string): ExpandedMentions {
  if (!isStr(input)) return { text: "", images: [], attached: [], refused: [] };
  if (!isStr(cwd) || !cwd.trim()) return { text: input, images: [], attached: [], refused: [] };
  const images: ExpandedMentions["images"] = [];
  const attached: string[] = [];
  const refused: string[] = [];
  const refuse = (path: string, reason: string, suffix: string) => {
    refused.push(`${path} — ${reason}`);
    return `[image not attached: ${path} — ${reason}]${suffix}`;
  };
  const refuseFile = (path: string, reason: string, suffix: string) => {
    refused.push(`${path} — ${reason}`);
    return `[file not inlined: ${path} — ${reason}]${suffix}`;
  };
  let inlinedTextBytes = 0;
  const text = input.replace(/@([^\s@]+)/g, (full, rawToken: string) => {
    // Skip email-like tokens and bare @.
    if (!rawToken || rawToken.includes("@")) return full;
    // Trailing sentence punctuation is prose, not path ("@shot.png?").
    const punctM = rawToken.match(/^(.*?)([.,;:!?)\]]+)$/);
    const rawPath = punctM ? punctM[1]! : rawToken;
    const suffix = punctM ? punctM[2]! : "";
    if (!rawPath) return full;
    const rangeM = rawPath.match(/^(.+?)#L(\d+)(?:-(\d+))?$/);
    const path = rangeM ? rangeM[1]! : rawPath;
    const imageish = IMAGE_EXT.test(path);
    try {
      const abs = safePath(cwd, path);
      if (existsSync(abs) && !statSync(abs).isFile()) {
        // Fifo/device/socket: opening would block; name it, never open.
        if (statSync(abs).isDirectory()) return full;
        return imageish
          ? refuse(path, "not a regular file", suffix)
          : refuseFile(path, "not a regular file", suffix);
      }
      if (!existsSync(abs)) {
        // A missing image mention is named honestly (the user asked for
        // a picture; silence would let the model hallucinate one).
        // Missing non-image mentions stay literal (@scope/pkg, typos).
        if (imageish && !existsSync(abs)) return refuse(path, "file not found in this project", suffix);
        return full;
      }
      const size = statSync(abs).size;
      const attach = (mime: string, buf: Buffer) => {
        if (size > MAX_IMAGE_BYTES) return refuse(path, `${(size / 1048576).toFixed(1)} MB exceeds the ${MAX_IMAGE_BYTES / 1048576} MB attachment cap`, suffix);
        if (images.length >= MAX_ATTACHED_IMAGES) return refuse(path, `at most ${MAX_ATTACHED_IMAGES} images per turn`, suffix);
        images.push({ mime, dataBase64: buf.toString("base64") });
        attached.push(path);
        return `[image attached: ${path} (${mime}, ${size < 1024 ? `${size} B` : `${(size / 1024).toFixed(1)} KB`})]${suffix}`;
      };
      if (imageish) {
        if (rangeM) return refuse(path, "line ranges don't apply to images; mention it without #L", suffix);
        if (/\.(svg|bmp)$/i.test(path)) return refuse(path, "svg/bmp aren't sent to vision models; convert to png/jpeg/webp", suffix);
        if (size > MAX_IMAGE_BYTES) return refuse(path, `${(size / 1048576).toFixed(1)} MB exceeds the ${MAX_IMAGE_BYTES / 1048576} MB attachment cap`, suffix);
        const boundedImg = readFileBounded(abs, MAX_IMAGE_BYTES);
        if (!boundedImg.ok) return refuse(path, "file grew past the attachment cap while reading", suffix);
        const buf = boundedImg.buf;
        const mime = sniffImageMime(buf);
        if (!mime) return refuse(path, "file contents aren't a png/jpeg/gif/webp image", suffix);
        return attach(mime, buf);
      }
      // Bounded at the image cap so a sniffed image under a text name
      // still attaches; text inlining has its own tighter caps below.
      const bounded = readFileBounded(abs, MAX_IMAGE_BYTES);
      if (!bounded.ok) {
        return refuseFile(path, `${size} bytes exceeds the ${MENTION_TEXT_MAX_BYTES}-byte mention inline cap; mention a #L range of a smaller file or ask the agent to GREP/READ it`, suffix);
      }
      const buf = bounded.buf;
      // A sniffed image under a non-image name attaches the same way.
      const sniffed = rangeM ? null : sniffImageMime(buf);
      if (sniffed) return attach(sniffed, buf);
      if (buf.byteLength > MENTION_TEXT_MAX_BYTES) {
        return refuseFile(path, `${buf.byteLength} bytes exceeds the ${MENTION_TEXT_MAX_BYTES}-byte mention inline cap; ask the agent to GREP/READ the part it needs`, suffix);
      }
      if (inlinedTextBytes + buf.byteLength > MENTION_TEXT_TOTAL_MAX_BYTES) {
        return refuseFile(path, `mention inline total would exceed the ${MENTION_TEXT_TOTAL_MAX_BYTES}-byte per-turn cap`, suffix);
      }
      inlinedTextBytes += buf.byteLength;
      // Binary guard: NUL bytes in the head = not text; never inline garbage.
      if (buf.subarray(0, 8192).includes(0)) {
        refused.push(`${path} — binary file not inlined (${size} B)`);
        return `[binary file not inlined: ${path} (${size} B)]${suffix}`;
      }
      const content = buf.toString("utf-8");
      if (!rangeM) return `\`\`\`${path}\n${content}\n\`\`\`${suffix}`;
      const start = Math.max(1, Number(rangeM[2]));
      const end = rangeM[3] ? Math.max(start, Number(rangeM[3])) : start;
      const lines = content.split("\n");
      const slice = lines.slice(start - 1, end).map((l, i) => `${start + i}|${l}`).join("\n");
      return `\`\`\`${path}#L${start}-${Math.min(end, lines.length)}\n${slice}\n\`\`\`${suffix}`;
    } catch {
      // safePath escape (../, symlink out) or unreadable: never read
      // outside the project, and never distinguish escape from missing
      // (no existence oracle for paths outside the project).
      if (imageish) return refuse(path, "file not found in this project", suffix);
      return full;
    }
  });
  return { text, images, attached, refused };
}

/**
 * Expand `@path` mentions in a prompt into the referenced file's content.
 * A mention like `@src/foo.ts` is replaced with a fenced block of that file;
 * image mentions become placeholders (use expandMentionsWithImages to also
 * get the payload images). Unresolvable mentions are left as-is.
 */
export function expandMentions(input: string, cwd: string): string {
  return expandMentionsWithImages(input, cwd).text;
}

export interface UploadedImages {
  images: ExpandedMentions["images"];
  /** Display names actually attached, in upload order. */
  attached: string[];
  /** Honest refusal notes ("name — reason"), in upload order. */
  refused: string[];
  /** Prompt placeholder lines (attached + refused), in upload order —
   *  the only trace history/transcripts keep; base64 never persists. */
  placeholders: string[];
}

/** Display name for an uploaded image: basename only (a client-supplied
 *  path is never echoed back or used as a path), control chars stripped,
 *  capped. Empty/hostile names become a plain fallback. */
function uploadedImageName(raw: unknown): string {
  const base = typeof raw === "string" ? raw.split(/[\\/]/).pop() ?? "" : "";
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
  return clean || "picture";
}

/**
 * Validate images uploaded from the Board composer picker / drag-drop /
 * paste (W1-M4 residual) through the SAME seam as @mention attach:
 * magic-byte sniff (client-declared mime and filename are never
 * trusted), svg/bmp refused, MAX_IMAGE_BYTES per image and
 * MAX_ATTACHED_IMAGES per turn shared with mentions (`alreadyAttached`
 * counts images the @mention expansion already took), identical bytes
 * attached twice refused as a double-attach. Every refusal is named;
 * nothing throws on hostile shapes. PROVISIONAL caps inherited from
 * the mention seam (director may retune both together).
 */
export function validateUploadedImages(raw: unknown, alreadyAttached = 0): UploadedImages {
  if (typeof alreadyAttached !== "number" || !Number.isFinite(alreadyAttached) || alreadyAttached < 0) alreadyAttached = MAX_ATTACHED_IMAGES;
  else alreadyAttached = Math.floor(alreadyAttached);
  const out: UploadedImages = { images: [], attached: [], refused: [], placeholders: [] };
  if (!Array.isArray(raw)) return out;
  const seen = new Set<string>();
  const refuse = (name: string, reason: string) => {
    out.refused.push(`${name} — ${reason}`);
    out.placeholders.push(`[image not attached: ${name} — ${reason}]`);
  };
  // Bound the walk itself: a hostile list cannot make validation
  // decode thousands of payloads (cap is 4 attached; a few refusals
  // of headroom so honest mistakes are still named).
  for (const entry of raw.slice(0, MAX_ATTACHED_IMAGES + 8)) {
    const e = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const name = uploadedImageName(e?.name);
    if (!e || typeof e.dataBase64 !== "string" || !e.dataBase64) {
      refuse(name, "no picture data arrived");
      continue;
    }
    if (/\.(svg|bmp)$/i.test(name)) {
      refuse(name, "svg/bmp aren't sent to vision models; convert to png/jpeg/webp");
      continue;
    }
    const data = e.dataBase64;
    // Strict base64, length-checked BEFORE decode so an oversize
    // payload is refused without allocating its decoded copy.
    const maxEncoded = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
    if (data.length > maxEncoded) {
      refuse(name, `over the ${MAX_IMAGE_BYTES / 1048576} MB attachment cap`);
      continue;
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) {
      refuse(name, "picture data was not readable");
      continue;
    }
    const buf = Buffer.from(data, "base64");
    if (buf.length === 0) {
      refuse(name, "the file is empty");
      continue;
    }
    if (buf.length > MAX_IMAGE_BYTES) {
      refuse(name, `${(buf.length / 1048576).toFixed(1)} MB exceeds the ${MAX_IMAGE_BYTES / 1048576} MB attachment cap`);
      continue;
    }
    const mime = sniffImageMime(buf);
    if (!mime) {
      refuse(name, "file contents aren't a png/jpeg/gif/webp image");
      continue;
    }
    if (seen.has(data)) {
      refuse(name, "already attached — the same picture twice");
      continue;
    }
    if (alreadyAttached + out.images.length >= MAX_ATTACHED_IMAGES) {
      refuse(name, `at most ${MAX_ATTACHED_IMAGES} images per turn`);
      continue;
    }
    seen.add(data);
    out.images.push({ mime, dataBase64: data });
    out.attached.push(name);
    out.placeholders.push(`[image attached: ${name} (${mime}, ${buf.length < 1024 ? `${buf.length} B` : `${(buf.length / 1024).toFixed(1)} KB`})]`);
  }
  if (raw.length > MAX_ATTACHED_IMAGES + 8) {
    refuse("extra pictures", `at most ${MAX_ATTACHED_IMAGES} images per turn`);
  }
  return out;
}

/** W1-m residual (2026-12-20): listDir materialised + lstat'd +
 *  joined EVERY entry of a directory into model context. Now a
 *  bounded scan (PROVISIONAL cap) with a named truncation line;
 *  an entry vanishing mid-scan lists as "?" instead of throwing. */
export const LIST_DIR_MAX_ENTRIES = 1000;

export function listDir(ctx: ToolContext, dir = "."): string {
  if (!ctxCwd(ctx) || !isStr(dir)) return UNREADABLE_CTX;
  const abs = safePath(ctx.cwd, dir);
  if (!existsSync(abs)) return `Error: not found: ${dir}`;
  const { names, truncated } = readDirNamesBounded(abs, LIST_DIR_MAX_ENTRIES);
  const lines = names.map((f) => {
    // lstat, not stat: a dangling symlink in the project root must list as
    // "l" — statSync follows the link and ENOENTs, killing the whole turn.
    try {
      const s = lstatSync(join(abs, f));
      return `${s.isDirectory() ? "d" : s.isSymbolicLink() ? "l" : "f"} ${f}`;
    } catch { return `? ${f}`; }
  });
  if (truncated) lines.push(`… (truncated at ${LIST_DIR_MAX_ENTRIES} entries — narrow the directory)`);
  return lines.join("\n");
}
