import { writeFileSync, existsSync, unlinkSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { sessionPath, RA_GLOBAL, type RaConfig } from "../../../anubis/src/config.ts";
import { redact } from "../../../anubis/src/redact.ts";
import { formatTable } from "../table.ts";
import { BRAND } from "../brand.ts";
import { sanitizeModelAttribution } from "../model-attribution.ts";
import { sanitizeToolCalls } from "../run-events.ts";
import { readJsonFileBounded, readTextFileBounded, saneEpochMs } from "./bounded-json.ts";
import { safeGet } from "../../../anubis/src/truncate.ts";
import { scanDirBounded } from "./bounded-dir.ts";

export { sanitizeToolCalls, SESSION_TOOL_CALLS_MAX, SESSION_TOOL_OBSERVATION_MAX, SESSION_TOOL_FILES_MAX } from "../run-events.ts";

export { attributionFromModels, sanitizeModelAttribution } from "../model-attribution.ts";

/**
 * One tool call an assistant turn actually executed (P11.2 residual,
 * 2026-12-18): recorded so ATIF trajectory export carries tool
 * calls/observations, not messages only. Observation is the tool
 * result note, secret-redacted and capped at record time (P7:
 * secrets stripped before persistence, not just before export).
 * Absent on a message = none recorded (old sessions, chat-only
 * surfaces) — never invented at export.
 */
export interface SessionToolCall {
  tool: string;
  status: "done" | "error";
  /** Files this call mutated (edit/write verbs), when known. */
  files?: string[];
  /** Redacted, capped tool-result note. */
  observation?: string;
}

function copyMessage(m: Message): Message {
  const snap = snapshotMessage(m);
  return snap ?? { role: "system", content: "", ts: 0 };
}

export interface Message {
  role: "user" | "assistant" | "system";
  content: string;
  ts: number;
  /** Model that produced this message (assistant turns), stamped at
   *  append time so a mid-task /model switch never rewrites who wrote
   *  earlier turns (ROADMAP 798). Absent = unattributed (old sessions,
   *  surfaces with no model in hand) — never guessed. */
  model?: string;
  /** Tool calls executed during this turn (P11.2 residual). */
  toolCalls?: SessionToolCall[];
}

export interface SessionCheckpointMark {
  /** Checkpoint id in the checkpoint store (file state). */
  checkpointId: string;
  /** Conversation length at the mark (rewind target). */
  messageIndex: number;
  ts: number;
  label?: string;
}

export interface SessionRedoEntry {
  messages: Message[];
  checkpointId: string;
  ts: number;
}

export interface Session {
  id: string;
  cwd: string;
  messages: Message[];
  simpleMode: boolean;
  modelOverride?: string;
  created: number;
  /** P8 W1-B2: last-save timestamp (--continue picks the newest). */
  updated?: number;
  /** P8 W1-B2: fork lineage. */
  parentId?: string;
  /** P8 W1-B5: persisted reasoning-effort choice for this session. */
  effort?: "low" | "standard" | "high";
  /** P8 W1-B1: persisted permission mode for this session. */
  permissionMode?: "ask" | "auto" | "read-only" | "plan";
  /** P8 W1-B3: persisted edit-review choice for this session. */
  editReview?: "review" | "auto";
  /** P8 W1-B2: rewind marks (conversation + file state). */
  checkpoints?: SessionCheckpointMark[];
  /** P8 W1-B2: redo stack left by rewinds. */
  redoStack?: SessionRedoEntry[];
  /** P8 W1-M7: turn in flight when the process died (crash resume). */
  inProgress?: { task: string; ts: number };
}

const ROLES = new Set(["user", "assistant", "system"]);

/** Core hostile-shape bounds (W1-m residual, 2026-12-23;
 *  PROVISIONAL deny/default): session/replay delegate cores read
 *  fields directly, so throwing getters/proxy arrays crashed
 *  normalize/paginate/preview/summarize/fork/reattach/export raw,
 *  exportSession threw RangeError on NaN created, a huge id made a
 *  100k-char filename, normalize kept 100k+ messages unbounded
 *  (all proven live). Unreadable fields read as absent, invalid
 *  entries are dropped, scans are capped; normal sessions render/
 *  persist byte-identically. */
export const SESSION_CORE_SCAN_MAX = 4096;
export const SESSION_CORE_MESSAGES_MAX = 100_000;
function coreArr(v: unknown, cap = SESSION_CORE_SCAN_MAX): unknown[] {
  try { return Array.isArray(v) ? v.slice(0, cap) : []; } catch { return []; }
}
function coreLen(v: unknown): number {
  try {
    const n = Array.isArray(v) ? v.length : 0;
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch { return 0; }
}
function coreStr(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}
function coreText(v: unknown): string {
  try { return String(v); } catch { return typeof v; }
}
/** Plain-copy one message via safeGet; null = invalid/hostile entry. */
export function snapshotMessage(m: unknown): Message | null {
  if (!m || typeof m !== "object") return null;
  const role = safeGet(m, "role");
  const content = safeGet(m, "content");
  if (typeof content !== "string" || typeof role !== "string" || !ROLES.has(role)) return null;
  const model = sanitizeModelAttribution(safeGet(m, "model"));
  const toolCalls = sanitizeToolCalls(safeGet(m, "toolCalls"));
  return {
    role: role as Message["role"], content, ts: saneEpochMs(safeGet(m, "ts")) ?? 0,
    ...(model ? { model } : {}), ...(toolCalls.length ? { toolCalls } : {}),
  };
}
/** Snapshot a message list (invalid entries dropped, scan capped). */
export function snapshotSessionMessages(v: unknown, cap = SESSION_CORE_MESSAGES_MAX): Message[] {
  const out: Message[] = [];
  for (const m of coreArr(v, cap)) {
    const snap = snapshotMessage(m);
    if (snap) out.push(snap);
  }
  return out;
}

/** Checkpoint-mark / redo-entry snapshots (W1-m residual,
 *  2026-12-23): mark/rewind/redo read session.checkpoints,
 *  redoStack and messages directly, so null sessions, throwing
 *  getters and proxy stacks crashed raw and a NaN rewind target
 *  named itself in the refusal (all proven live). Plain rebuilds
 *  via safeGet, id/label capped, invalid entries dropped;
 *  normal marks/entries are identical. */
export const SESSION_MARK_ID_MAX_CHARS = 128;
export const SESSION_MARK_LABEL_MAX_CHARS = 512;
export function snapshotCheckpointMarks(v: unknown): SessionCheckpointMark[] {
  const out: SessionCheckpointMark[] = [];
  for (const c of coreArr(v)) {
    if (!c || typeof c !== "object") continue;
    const checkpointId = safeGet(c, "checkpointId");
    const messageIndex = safeGet(c, "messageIndex");
    if (typeof checkpointId !== "string" || checkpointId.length > SESSION_MARK_ID_MAX_CHARS
      || typeof messageIndex !== "number" || !Number.isFinite(messageIndex)) continue;
    const label = safeGet(c, "label");
    out.push({
      checkpointId, messageIndex, ts: saneEpochMs(safeGet(c, "ts")) ?? 0,
      ...(typeof label === "string" && label ? { label: label.slice(0, SESSION_MARK_LABEL_MAX_CHARS) } : {}),
    });
  }
  return out;
}
export function snapshotRedoStack(v: unknown): SessionRedoEntry[] {
  const out: SessionRedoEntry[] = [];
  for (const r of coreArr(v, 1024)) {
    if (!r || typeof r !== "object") continue;
    const checkpointId = safeGet(r, "checkpointId");
    const rawMsgs = safeGet(r, "messages");
    if (typeof checkpointId !== "string" || checkpointId.length > SESSION_MARK_ID_MAX_CHARS
      || !Array.isArray(rawMsgs)) continue;
    out.push({
      messages: snapshotSessionMessages(rawMsgs, SESSION_CORE_SCAN_MAX),
      checkpointId, ts: saneEpochMs(safeGet(r, "ts")) ?? 0,
    });
  }
  return out;
}

/**
 * Normalize a parsed session file into a safe Session, or null when
 * the shape is unusable. A truncated/hand-mangled session file must
 * degrade by name, never crash the daemon/TUI/export paths (W2).
 */
export function normalizeSession(raw: unknown, fallbackCwd: string): Session | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const cwdRaw = safeGet(raw, "cwd");
  const cwd = typeof cwdRaw === "string" && cwdRaw ? cwdRaw : coreStr(fallbackCwd);
  const messages = snapshotSessionMessages(safeGet(raw, "messages"));
  const created = saneEpochMs(safeGet(raw, "created")) || Date.now();
  const checkpoints = snapshotCheckpointMarks(safeGet(raw, "checkpoints"));
  const redoStack = snapshotRedoStack(safeGet(raw, "redoStack"));
  const ip = safeGet(raw, "inProgress");
  const ipTask = ip && typeof ip === "object" ? safeGet(ip, "task") : undefined;
  const inProgress = typeof ipTask === "string"
    ? { task: ipTask, ts: saneEpochMs(safeGet(ip, "ts")) ?? 0 }
    : undefined;
  const idRaw = safeGet(raw, "id");
  const modelOverride = safeGet(raw, "modelOverride");
  const parentId = safeGet(raw, "parentId");
  const effort = safeGet(raw, "effort");
  const permissionMode = safeGet(raw, "permissionMode");
  const editReview = safeGet(raw, "editReview");
  const updated = saneEpochMs(safeGet(raw, "updated"));
  return {
    id: typeof idRaw === "string" && idRaw ? idRaw : cwd,
    cwd,
    messages,
    simpleMode: safeGet(raw, "simpleMode") === true,
    ...(typeof modelOverride === "string" ? { modelOverride } : {}),
    created,
    ...(updated !== undefined ? { updated } : {}),
    ...(typeof parentId === "string" ? { parentId } : {}),
    ...(effort === "low" || effort === "standard" || effort === "high" ? { effort } : {}),
    ...(permissionMode === "ask" || permissionMode === "auto" || permissionMode === "read-only" || permissionMode === "plan" ? { permissionMode } : {}),
    ...(editReview === "review" || editReview === "auto" ? { editReview } : {}),
    ...(checkpoints.length ? { checkpoints } : {}),
    ...(redoStack.length ? { redoStack } : {}),
    ...(inProgress ? { inProgress } : {}),
  };
}

function freshSession(cwd: string): Session {
  return { id: cwd, cwd, messages: [], simpleMode: false, created: Date.now() };
}

export function newSessionId(): string {
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * The file a session persists to. The primary per-cwd session
 * (id === cwd, the pre-W1 shape) keeps the slug file; forked/imported
 * sessions (unique ids) get their own file so parallel sessions on
 * one project never overwrite each other.
 */
export function sessionFileFor(session: Pick<Session, "id" | "cwd">): string {
  const id = coreStr(safeGet(session, "id"));
  const cwd = coreStr(safeGet(session, "cwd"));
  if (id === cwd) return sessionPath(cwd);
  let safe = id.replace(/[^a-zA-Z0-9._-]/g, "_") || "session";
  if (safe.length > 200) {
    // Bound the filename (hostile 100k-char id proven live) while
    // keeping distinct long ids distinct via a stable hash suffix.
    let h = 0;
    for (let i = 0; i < safe.length; i++) h = (Math.imul(h, 31) + safe.charCodeAt(i)) >>> 0;
    safe = `${safe.slice(0, 180)}-${h.toString(16).padStart(8, "0")}`;
  }
  return join(RA_GLOBAL, "sessions", `${safe}.json`);
}

/**
 * Session-file size cap (W1-m residual, 2026-12-20): every session
 * read was unbounded readFileSync+JSON.parse, so one huge/hostile
 * file in the sessions dir could OOM the daemon/TUI/CLI scan that
 * touched it. 32 MiB PROVISIONAL, matching the remote session
 * payload cap (REMOTE_SESSION_MAX_BYTES) and the session index cap:
 * appendMessage keeps 200 messages, so a real session is orders of
 * magnitude smaller; past the cap the file is refused by name
 * (loadSession warns + backs it up like a corrupt file, scans skip
 * it like a corrupt file) instead of being read into memory.
 */
export const SESSION_FILE_MAX_BYTES = 32 * 1024 * 1024;

/** Active-session pointer cap: it holds one id + cwd. PROVISIONAL. */
export const SESSION_POINTER_MAX_BYTES = 64 * 1024;

function tryLoadFile(p: string, cwd: string): { session: Session | null; tooLarge: boolean } {
  const r = readJsonFileBounded(p, SESSION_FILE_MAX_BYTES);
  if (!r.ok) return { session: null, tooLarge: r.reason === "too_large" };
  return { session: normalizeSession(r.value, cwd), tooLarge: false };
}

/** Parse one session file under the size cap; null = skip/refuse. */
function parseSessionFile(p: string, cwd: string): Session | null {
  return tryLoadFile(p, cwd).session;
}

export function loadSession(cwd: string): Session {
  const p = sessionPath(cwd);
  if (!existsSync(p)) return freshSession(cwd);
  const main = tryLoadFile(p, cwd);
  if (main.session) return main.session;
  // P8 W1-B2: the .bak of the last good save recovers first; only a
  // store with no good copy falls back to corrupt-backup + fresh.
  const bak = tryLoadFile(`${p}.bak`, cwd).session;
  if (bak) {
    console.warn(`${BRAND.proseName} session: ${p} was ${main.tooLarge ? `too large to load (over the ${SESSION_FILE_MAX_BYTES}-byte cap)` : "corrupt"} — recovered the last good backup (${p}.bak).`);
    try { renameSync(p, `${p}.corrupt-${Date.now()}`); } catch { /* best effort */ }
    return bak;
  }
  try { renameSync(p, `${p}.corrupt-${Date.now()}`); } catch { /* best effort */ }
  console.warn(`${BRAND.proseName} session: ${p} was ${main.tooLarge ? `too large to load (over the ${SESSION_FILE_MAX_BYTES}-byte cap)` : "corrupt"} and no good backup exists — backed up, starting a fresh session.`);
  return freshSession(cwd);
}

export function saveSession(session: Session): void {
  if (!session || typeof session !== "object") return;
  const p = sessionFileFor(session);
  mkdirSync(dirname(p), { recursive: true });
  const now = Date.now();
  try { session.updated = now; } catch { /* hostile session object */ }
  // Plain rebuild (W1-m residual, 2026-12-23): JSON.stringify(session)
  // ran throwing getters raw and persisted unknown/hostile fields
  // (incl. __proto__ shapes) verbatim; normalize is the same shape
  // disk loads accept, so normal sessions persist identically.
  const plain = normalizeSession(session, coreStr(safeGet(session, "cwd")))
    ?? { id: coreStr(safeGet(session, "id")), cwd: coreStr(safeGet(session, "cwd")), messages: [], simpleMode: false, created: now };
  plain.updated = now;
  // Save/load cap symmetry (2026-12-26): load refuses files over
  // SESSION_FILE_MAX_BYTES, but save wrote them whole — one huge
  // message (or 200 large tool outputs) persisted a file its own
  // loader then rejected as too large, losing the whole session to
  // .bak/fresh on next load (proven live). Never write an
  // unloadable file: shed redo stack first, then oldest messages,
  // then truncate a lone oversize message with a named marker
  // (PROVISIONAL order; newest context is what resume needs).
  // Normal sessions serialise byte-identically.
  let body = JSON.stringify(plain, null, 2);
  if (Buffer.byteLength(body, "utf8") > SESSION_FILE_MAX_BYTES) {
    const shed: string[] = [];
    if (plain.redoStack?.length) { shed.push(`${plain.redoStack.length} redo entr${plain.redoStack.length === 1 ? "y" : "ies"}`); delete plain.redoStack; body = JSON.stringify(plain, null, 2); }
    let dropped = 0;
    while (Buffer.byteLength(body, "utf8") > SESSION_FILE_MAX_BYTES && plain.messages.length > 1) {
      const n = Math.max(1, Math.floor(plain.messages.length / 2));
      plain.messages.splice(0, n); dropped += n;
      body = JSON.stringify(plain, null, 2);
    }
    if (dropped) shed.push(`${dropped} oldest message${dropped === 1 ? "" : "s"}`);
    if (Buffer.byteLength(body, "utf8") > SESSION_FILE_MAX_BYTES && plain.messages.length === 1) {
      const marker = "\n[truncated by FeverBug: message exceeded the session-file size cap]";
      const m = plain.messages[0];
      // JSON escaping can expand content; shrink until it fits.
      let keep = Math.max(0, SESSION_FILE_MAX_BYTES - marker.length - 4096);
      for (;;) {
        m.content = m.content.slice(0, keep) + marker;
        body = JSON.stringify(plain, null, 2);
        if (Buffer.byteLength(body, "utf8") <= SESSION_FILE_MAX_BYTES || keep === 0) break;
        keep = Math.floor(keep / 2);
      }
      shed.push("oversize message truncated");
    }
    if (Buffer.byteLength(body, "utf8") > SESSION_FILE_MAX_BYTES) {
      // Hostile id/cwd/inProgress strings: cap them rather than
      // write a file load would refuse.
      plain.id = plain.id.slice(0, 512); plain.cwd = plain.cwd.slice(0, 4096);
      if (plain.inProgress) plain.inProgress.task = plain.inProgress.task.slice(0, 4096);
      delete plain.checkpoints; plain.messages = [];
      body = JSON.stringify(plain, null, 2);
      shed.push("hostile oversize fields capped");
    }
    console.warn(`${BRAND.proseName} session: saved session exceeded the ${SESSION_FILE_MAX_BYTES}-byte session-file cap — shed ${shed.join(", ")} so the file stays loadable.`);
  }
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, body, "utf-8");
  // Atomic save + backup (W1-B2): the previous good file becomes
  // .bak before the rename, so a crash mid-save never bricks the
  // session — loadSession recovers from .bak.
  if (existsSync(p)) {
    try { renameSync(p, `${p}.bak`); } catch { /* best effort */ }
  }
  renameSync(tmp, p);
  summaryCache.delete(p);
  indexDirtyPaths.add(p);
}

export function appendMessage(session: Session, role: Message["role"], content: string, opts?: { model?: string; toolCalls?: SessionToolCall[] }): void {
  if (!session || typeof session !== "object") return;
  const model = sanitizeModelAttribution(safeGet(opts, "model"));
  const toolCalls = sanitizeToolCalls(safeGet(opts, "toolCalls"));
  const msgs = snapshotSessionMessages(safeGet(session, "messages"), SESSION_CORE_SCAN_MAX);
  msgs.push({
    role: typeof role === "string" && ROLES.has(role) ? role : "user",
    content: coreStr(content), ts: Date.now(),
    ...(model ? { model } : {}), ...(toolCalls.length ? { toolCalls } : {}),
  });
  try { session.messages = msgs.length > 200 ? msgs.slice(-200) : msgs; } catch { return; }
  saveSession(session);
}


/** Session-store directory scan cap (W1-m residual, 2026-12-20):
 *  every store listing materialised the whole sessions dir before
 *  filtering (real store ~11,000 entries), so a hostile/accidental
 *  huge dir OOMs listings, find, and delete. Streaming scan,
 *  PROVISIONAL cap ~9x the real store. Completeness scans
 *  (list/summaries) refuse by name past the cap — a subset presented
 *  as the whole store would corrupt totals/pagination and prune
 *  unseen index entries. Exact-match scans (find/delete) stop at
 *  the match; truncated with no match refuses by name instead of a
 *  false "not found". */
export const SESSION_DIR_SCAN_MAX = 100_000;

export class SessionStoreTooLargeError extends Error {
  constructor(dir: string, cap: number) {
    super(`session store too large to scan completely: ${dir} has more than ${cap} entries; refusing a partial listing. Next: archive old sessions out of the store, or raise SESSION_DIR_SCAN_MAX.`);
    this.name = "SessionStoreTooLargeError";
  }
}

/** Stream the session dir; visit returns false to stop (match found).
 *  Throws SessionStoreTooLargeError when truncated without a stop. */
function scanSessionDir(dir: string, cap: number, visit: (f: string) => boolean | void): void {
  const r = scanDirBounded(dir, cap, (f) => visit(f));
  if (r.truncated && !r.stopped) throw new SessionStoreTooLargeError(dir, cap);
}

/** List all persisted sessions (across projects), newest first. */
export function listSessions(scanMax: number = SESSION_DIR_SCAN_MAX, dir: string = join(RA_GLOBAL, "sessions")): Session[] {
  if (!existsSync(dir)) return [];
  const out: Session[] = [];
  scanSessionDir(dir, scanMax, (f) => {
    if (!f.endsWith(".json")) return;
    const s = parseSessionFile(join(dir, f), "");
    if (s && s.cwd) out.push(s);
  });
  return out.sort((a, b) => (b.updated ?? b.created ?? 0) - (a.updated ?? a.created ?? 0));
}

/**
 * Session-list pagination (P10.6c residual, 2026-12-17): the CLI list
 * surfaces dumped every session, so `--json` output grew past spawn
 * maxBuffer (ENOBUFS) on a large real store. Pagination bounds the
 * OUTPUT of one call. The listing scan itself is bounded by the
 * persistent metadata index below (listSessionSummaries): a cold CLI
 * stats the store and reads bodies only for files whose index entry
 * does not validate. Ordering is exactly listSessions order (newest first by
 * `updated ?? created`); pagination never re-sorts.
 *
 * Caps are PROVISIONAL (director may retune): a single page is at
 * most SESSION_PAGE_LIMIT_MAX rows so one `--limit` call's JSON stays
 * well under a 1 MB spawn buffer; page further with `--offset`.
 * The default (no --limit) is unchanged: all sessions, `limit: null`.
 */
export const SESSION_PAGE_LIMIT_MAX = 1000;
export const SESSION_PAGE_OFFSET_MAX = 1_000_000;

export interface SessionPageRequest {
  /** Rows per page, 1..SESSION_PAGE_LIMIT_MAX; undefined = all. */
  limit?: number;
  /** Rows to skip from the newest end, 0..SESSION_PAGE_OFFSET_MAX. */
  offset?: number;
}

export interface SessionPage<T> {
  items: T[];
  /** Sessions in the store, before windowing. */
  total: number;
  offset: number;
  /** Requested page size, or null when unbounded (the default). */
  limit: number | null;
  /** True when rows remain after this window (offset+returned < total). */
  truncated: boolean;
}

/** Cut one page from an already-ordered list; refuses hostile windows. */
export function paginateSessions<T>(all: readonly T[], req: SessionPageRequest = {}): SessionPage<T> {
  const offsetRaw = safeGet(req, "offset");
  const limitRaw = safeGet(req, "limit");
  const offset = offsetRaw ?? 0;
  if (!Number.isInteger(offset) || (offset as number) < 0 || (offset as number) > SESSION_PAGE_OFFSET_MAX) {
    throw new RangeError(`session page offset must be an integer 0..${SESSION_PAGE_OFFSET_MAX} (got ${coreText(offsetRaw)})`);
  }
  if (limitRaw !== undefined && (!Number.isInteger(limitRaw) || (limitRaw as number) < 1 || (limitRaw as number) > SESSION_PAGE_LIMIT_MAX)) {
    throw new RangeError(`session page limit must be an integer 1..${SESSION_PAGE_LIMIT_MAX} (got ${coreText(limitRaw)})`);
  }
  const total = coreLen(all);
  let items: T[] = [];
  try {
    items = Array.isArray(all)
      ? (limitRaw === undefined ? all.slice(offset as number) : all.slice(offset as number, (offset as number) + (limitRaw as number)))
      : [];
  } catch { items = []; }
  return {
    items, total, offset: offset as number,
    limit: (limitRaw as number | undefined) ?? null,
    truncated: (offset as number) + items.length < total,
  };
}

/** Session-list preview length (first user words, redacted). */
export const SESSION_PREVIEW_CHARS = 120;

/** Redacted one-line preview: first user message, else first message. */
export function previewFromMessages(messages: Message[]): string {
  // Lazy scan: preview needs only the first user message — snapshotting
  // every message made listSessions over a large store time out.
  let first: Message | null = null;
  for (const raw of coreArr(messages, SESSION_CORE_SCAN_MAX)) {
    const snap = snapshotMessage(raw);
    if (!snap) continue;
    if (!first) first = snap;
    if (snap.role === "user") { first = snap; break; }
  }
  if (!first) return "";
  const flat = redact(first.content).text.replace(/\s+/g, " ").trim();
  if (flat.length <= SESSION_PREVIEW_CHARS) return flat;
  return `${flat.slice(0, SESSION_PREVIEW_CHARS - 1).trimEnd()}…`;
}

/**
 * Everything list surfaces (Board, daemon /sessions, remote list)
 * show about a session — no message bodies. Summaries are small, so
 * they can be cached and copied cheaply; full Session objects cannot
 * (measured 2026-12-14 on a 3,530-session store: listSessions warm
 * 153–183 ms, structuredClone of all sessions 122 ms, stat of all
 * files ~15 ms).
 */
export interface SessionSummary {
  id: string;
  cwd: string;
  created: number;
  updated: number | null;
  modelOverride: string | null;
  parentId: string | null;
  messageCount: number;
  checkpointCount: number;
  /** Redacted preview (previewFromMessages), computed once per file version. */
  preview: string;
}

export function summarizeSession(s: Session): SessionSummary {
  const created = safeGet(s, "created");
  const updated = safeGet(s, "updated");
  const modelOverride = safeGet(s, "modelOverride");
  const parentId = safeGet(s, "parentId");
  const messages = safeGet(s, "messages");
  return {
    id: coreStr(safeGet(s, "id")),
    cwd: coreStr(safeGet(s, "cwd")),
    created: typeof created === "number" && Number.isFinite(created) ? created : 0,
    updated: typeof updated === "number" && Number.isFinite(updated) ? updated : null,
    modelOverride: typeof modelOverride === "string" ? modelOverride : null,
    parentId: typeof parentId === "string" ? parentId : null,
    messageCount: coreLen(messages),
    checkpointCount: coreLen(safeGet(s, "checkpoints")),
    preview: previewFromMessages(messages as Message[]),
  };
}

/** Bound on cached summaries (PROVISIONAL); oldest entries evict first. */
export const SESSION_SUMMARY_CACHE_MAX = 8192;

interface SummaryCacheEntry {
  mtimeMs: number;
  size: number;
  ino: number;
  /** null = corrupt/unusable file at this version (skip, as listSessions does). */
  summary: SessionSummary | null;
}

const summaryCache = new Map<string, SummaryCacheEntry>();

/**
 * Persistent metadata index (P10.6c residual, 2026-12-17): pagination
 * bounded list OUTPUT, but a cold CLI still parsed every session
 * body before windowing because ordering/metadata live in-file and
 * the summary cache above is per-process. The index is a cache,
 * never source of truth: one additive file inside the sessions dir
 * whose name is NOT *.json, so older versions (and listSessions)
 * ignore it and no migration exists. Entries are keyed by basename
 * and validated against the live file's mtime+size+ino on every
 * listing (readdir+stat is always the truth: deleted/renamed files
 * cannot ghost, unseen entries are pruned). ino catches RA's
 * rename-saves and file replacement; a content hash was rejected
 * PROVISIONAL because reading every body defeats the purpose — the
 * residual bound is the same class as the summary cache (an
 * in-place rewrite preserving mtime, size AND ino is
 * indistinguishable; same-process saves/deletes mark the path dirty
 * below). The index lives in the same trust directory as the
 * sessions themselves; validation caps exist to refuse malformed /
 * hostile shapes (traversal keys, huge files, unbounded strings),
 * and any doubt falls back to parsing the session file itself and
 * self-heals the index on the way out. Writes are atomic
 * tmp+rename, last-writer-wins under concurrency, and an unwritable
 * store still lists (the index is an optimisation, never a gate).
 * RA_NO_SESSION_INDEX=1 disables read+write (ops escape hatch and
 * the equivalence-test lever). One honest freeze: a session with an
 * invalid `created` gets Date.now() from normalizeSession on every
 * full scan today; via the index that first-seen value is stable
 * instead of drifting per listing.
 */
export const SESSION_INDEX_FILE = ".ra-session-index";
/** PROVISIONAL caps: beyond these the index is ignored/rebuilt, never trusted. */
export const SESSION_INDEX_MAX_BYTES = 32 * 1024 * 1024;
export const SESSION_INDEX_MAX_ENTRIES = 100_000;
const SESSION_INDEX_FIELD_MAX = 4096;
const SESSION_INDEX_PREVIEW_MAX = 512;
const SESSION_INDEX_COUNT_MAX = 10_000_000;

/** Paths saved/deleted in this process: index entries for them are not trusted. */
const indexDirtyPaths = new Set<string>();

interface SessionIndexEntry {
  mtimeMs: number;
  size: number;
  ino: number;
  summary: SessionSummary | null;
}

function indexableSummary(s: SessionSummary): boolean {
  return s.id.length <= SESSION_INDEX_FIELD_MAX
    && s.cwd.length <= SESSION_INDEX_FIELD_MAX
    && (s.modelOverride === null || s.modelOverride.length <= SESSION_INDEX_FIELD_MAX)
    && (s.parentId === null || s.parentId.length <= SESSION_INDEX_FIELD_MAX)
    && s.preview.length <= SESSION_INDEX_PREVIEW_MAX;
}

function validIndexSummary(raw: unknown): SessionSummary | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const s = raw as Record<string, unknown>;
  const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
  const strOrNull = (v: unknown, max: number): v is string | null => v === null || str(v, max);
  const count = (v: unknown): v is number =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= SESSION_INDEX_COUNT_MAX;
  if (!str(s.id, SESSION_INDEX_FIELD_MAX) || !s.id) return undefined;
  if (!str(s.cwd, SESSION_INDEX_FIELD_MAX) || !s.cwd) return undefined;
  if (saneEpochMs(s.created) === undefined || s.created === 0) return undefined;
  if (!(s.updated === null || saneEpochMs(s.updated) !== undefined)) return undefined;
  if (!strOrNull(s.modelOverride, SESSION_INDEX_FIELD_MAX)) return undefined;
  if (!strOrNull(s.parentId, SESSION_INDEX_FIELD_MAX)) return undefined;
  if (!count(s.messageCount) || !count(s.checkpointCount)) return undefined;
  if (!str(s.preview, SESSION_INDEX_PREVIEW_MAX)) return undefined;
  return {
    id: s.id, cwd: s.cwd, created: s.created, updated: s.updated,
    modelOverride: s.modelOverride, parentId: s.parentId,
    messageCount: s.messageCount, checkpointCount: s.checkpointCount,
    preview: s.preview,
  };
}

/**
 * Load + validate the index. `heal` = a file exists but is unusable
 * (corrupt/truncated/huge/wrong version), so the caller rewrites it
 * from the full scan. Individual malformed entries are dropped
 * (their files get parsed); traversal/non-session keys never load.
 */
function loadSessionIndex(dir: string): { entries: Map<string, SessionIndexEntry>; heal: boolean } {
  const entries = new Map<string, SessionIndexEntry>();
  const path = join(dir, SESSION_INDEX_FILE);
  // fd-capped bounded read (W1-m): stat-then-whole-read let a fifo
  // index block the scan and a growing/lying-size file load whole.
  const read = readTextFileBounded(path, SESSION_INDEX_MAX_BYTES);
  if (!read.ok) return { entries, heal: read.reason !== "missing" || existsSync(path) };
  const raw = read.text;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { entries, heal: true };
    if (parsed.version !== 1) return { entries, heal: true };
    const rawEntries = parsed.entries;
    if (!rawEntries || typeof rawEntries !== "object" || Array.isArray(rawEntries)) return { entries, heal: true };
    const keys = Object.keys(rawEntries);
    if (keys.length > SESSION_INDEX_MAX_ENTRIES) return { entries: new Map(), heal: true };
    for (const key of keys) {
      // Basename-only session files: no separators, no dot-segments,
      // never the index itself. Anything else is refused, not joined.
      if (!key.endsWith(".json") || key.includes("/") || key.includes("\\")
        || key === ".json" || key.length > SESSION_INDEX_FIELD_MAX) continue;
      const e = (rawEntries as Record<string, unknown>)[key] as Record<string, unknown> | null;
      if (!e || typeof e !== "object" || Array.isArray(e)) continue;
      if (typeof e.mtimeMs !== "number" || !Number.isFinite(e.mtimeMs) || e.mtimeMs < 0) continue;
      if (typeof e.size !== "number" || !Number.isInteger(e.size) || e.size < 0) continue;
      if (typeof e.ino !== "number" || !Number.isInteger(e.ino) || e.ino < 0) continue;
      const summary = validIndexSummary(e.summary);
      if (summary === undefined) continue;
      entries.set(key, { mtimeMs: e.mtimeMs, size: e.size, ino: e.ino, summary });
    }
    return { entries, heal: false };
  } catch {
    return { entries: new Map(), heal: true };
  }
}

/** Atomic index write; every failure is swallowed (listing already succeeded). */
function writeSessionIndex(dir: string, entries: Map<string, SessionIndexEntry>): void {
  if (entries.size > SESSION_INDEX_MAX_ENTRIES) return;
  const path = join(dir, SESSION_INDEX_FILE);
  const tmp = `${path}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    const body = JSON.stringify({ version: 1, entries: Object.fromEntries(entries) });
    // Byte cap, not chars: multibyte cwd/preview wrote an index the
    // bounded loader refuses, so every listing full-scanned+rewrote.
    if (Buffer.byteLength(body, "utf8") > SESSION_INDEX_MAX_BYTES) return;
    writeFileSync(tmp, body, "utf-8");
    renameSync(tmp, path);
  } catch {
    try { unlinkSync(tmp); } catch { /* best effort */ }
  }
}

/** Test/ops visibility: how many file versions the summary cache holds. */
export function sessionSummaryCacheSize(): number {
  return summaryCache.size;
}

/** Test/ops: drop the in-memory cache (simulates a cold CLI; index stays). */
export function clearSessionSummaryCache(): void {
  summaryCache.clear();
  indexDirtyPaths.clear();
}

/**
 * Session summaries, newest first — the cached twin of listSessions
 * for hot list surfaces. Honesty rules: every call readdir+stats the
 * store, so changed (mtime or size), new, and deleted files are seen
 * on the next call; a file that changes mid-read is returned fresh
 * but not cached; corrupt files are skipped exactly as listSessions
 * skips them; returned summaries are copies, so caller mutation can
 * never poison the cache. The one inherent bound: a rewrite that
 * preserves both mtime and size is indistinguishable from no change
 * (same-process saves/deletes invalidate explicitly to cover that).
 */
export function listSessionSummaries(
  dir: string = join(RA_GLOBAL, "sessions"),
  maxEntries: number = SESSION_SUMMARY_CACHE_MAX,
  opts: { useIndex?: boolean; scanMax?: number } = {},
): SessionSummary[] {
  const prefix = dir.endsWith("/") ? dir : `${dir}/`;
  if (!existsSync(dir)) {
    for (const key of summaryCache.keys()) if (key.startsWith(prefix)) summaryCache.delete(key);
    return [];
  }
  const useIndex = opts.useIndex ?? process.env.RA_NO_SESSION_INDEX !== "1";
  const index = useIndex ? loadSessionIndex(dir) : { entries: new Map<string, SessionIndexEntry>(), heal: false };
  const nextIndex = new Map<string, SessionIndexEntry>();
  let indexChanged = index.heal;
  const seen = new Set<string>();
  const out: SessionSummary[] = [];
  // Throws SessionStoreTooLargeError past the scan cap BEFORE the
  // cache-prune/index-write below, so unseen entries are never
  // pruned from the persistent index by a partial scan.
  scanSessionDir(dir, opts.scanMax ?? SESSION_DIR_SCAN_MAX, (f) => {
    if (!f.endsWith(".json")) return;
    const path = join(dir, f);
    let st: { mtimeMs: number; size: number; ino: number; isFile: () => boolean };
    try {
      st = statSync(path);
    } catch {
      summaryCache.delete(path);
      return;
    }
    if (!st.isFile()) return; // dir/fifo named *.json: never read, never listed
    seen.add(path);
    const hit = summaryCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.ino === st.ino
      && !indexDirtyPaths.has(path)) {
      if (hit.summary) out.push({ ...hit.summary });
      if (useIndex && (hit.summary === null || indexableSummary(hit.summary))) {
        nextIndex.set(f, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, summary: hit.summary });
        const prev = index.entries.get(f);
        if (!prev || prev.mtimeMs !== st.mtimeMs || prev.size !== st.size || prev.ino !== st.ino
          || JSON.stringify(prev.summary) !== JSON.stringify(hit.summary)) indexChanged = true;
      }
      return;
    }
    // Cold path: a stat-validated index entry answers without
    // reading the session body at all.
    const indexed = useIndex && !indexDirtyPaths.has(path) ? index.entries.get(f) : undefined;
    if (indexed && indexed.mtimeMs === st.mtimeMs && indexed.size === st.size && indexed.ino === st.ino) {
      summaryCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, summary: indexed.summary });
      nextIndex.set(f, indexed);
      if (indexed.summary) out.push({ ...indexed.summary });
      return;
    }
    let summary: SessionSummary | null = null;
    const s = parseSessionFile(path, "");
    if (s && s.cwd) summary = summarizeSession(s);
    indexDirtyPaths.delete(path);
    // Cache/index only if the file held still while we read it; a
    // mid-read change means the stat no longer describes these bytes.
    try {
      const after = statSync(path);
      if (after.mtimeMs === st.mtimeMs && after.size === st.size && after.ino === st.ino) {
        summaryCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, summary });
        if (useIndex && (summary === null || indexableSummary(summary))) {
          nextIndex.set(f, { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, summary });
          indexChanged = true;
        }
      } else {
        summaryCache.delete(path);
        indexChanged = true; // entry (if any) no longer describes the file
      }
    } catch {
      summaryCache.delete(path);
      indexChanged = true;
    }
    if (summary) out.push({ ...summary });
  });
  for (const key of summaryCache.keys()) {
    if (key.startsWith(prefix) && !seen.has(key)) summaryCache.delete(key);
  }
  while (summaryCache.size > maxEntries) {
    const oldest = summaryCache.keys().next().value as string;
    summaryCache.delete(oldest);
  }
  if (useIndex) {
    // Pruned ghosts (deleted/renamed since the index was written)
    // also force a rewrite so they do not linger on disk.
    if (!indexChanged) {
      for (const key of index.entries.keys()) {
        if (!nextIndex.has(key)) { indexChanged = true; break; }
      }
    }
    if (indexChanged) writeSessionIndex(dir, nextIndex);
  }
  return out.sort((a, b) => (b.updated ?? b.created ?? 0) - (a.updated ?? a.created ?? 0));
}

/**
 * The most recently active session (--continue target). Deliberately
 * still a full scan: it returns the transcript itself, and a summary
 * cannot name its file exactly when duplicate ids exist in the store,
 * so summary->file loading could open the wrong duplicate.
 */
export function latestSession(): Session | null {
  return listSessions()[0] ?? null;
}

/**
 * Fork a session (P8 W1-B2): a new session carrying the source's
 * messages up to `atMessage` (default: all), independent from then
 * on — edits in the fork never touch the source.
 */
export function forkSession(source: Session, atMessage?: number): Session {
  const allMsgs = snapshotSessionMessages(safeGet(source, "messages"));
  const cut = typeof atMessage === "number" && Number.isFinite(atMessage)
    ? Math.max(0, Math.min(Math.floor(atMessage), allMsgs.length))
    : allMsgs.length;
  const modelOverride = safeGet(source, "modelOverride");
  const effort = safeGet(source, "effort");
  const permissionMode = safeGet(source, "permissionMode");
  const editReview = safeGet(source, "editReview");
  const checkpoints = snapshotCheckpointMarks(safeGet(source, "checkpoints"))
    .filter((c) => c.messageIndex <= cut);
  const fork: Session = {
    id: newSessionId(),
    cwd: coreStr(safeGet(source, "cwd")),
    messages: allMsgs.slice(0, cut),
    simpleMode: safeGet(source, "simpleMode") === true,
    ...(typeof modelOverride === "string" && modelOverride ? { modelOverride } : {}),
    ...(effort === "low" || effort === "standard" || effort === "high" ? { effort } : {}),
    ...(permissionMode === "ask" || permissionMode === "auto" || permissionMode === "read-only" || permissionMode === "plan" ? { permissionMode } : {}),
    ...(editReview === "review" || editReview === "auto" ? { editReview } : {}),
    created: Date.now(),
    parentId: coreStr(safeGet(source, "id")),
    checkpoints,
  };
  saveSession(fork);
  return fork;
}

/**
 * Mark a rewind point: snapshot the given files' current state and
 * bind it to the current conversation length. The TUI/runner calls
 * this before each turn with the files the run may touch (or the
 * checkpoint manifest's known files).
 */
export async function markCheckpoint(session: Session, files: string[], label?: string): Promise<SessionCheckpointMark> {
  if (!session || typeof session !== "object") {
    throw new Error("mark checkpoint: no session to mark. Next: open or start a session first.");
  }
  const { snapshotFiles } = await import("./checkpoint.ts");
  const safeLabel = typeof label === "string" && label
    ? label.slice(0, SESSION_MARK_LABEL_MAX_CHARS) : undefined;
  const cp = snapshotFiles(coreStr(safeGet(session, "cwd")), files, safeLabel);
  const mark: SessionCheckpointMark = {
    checkpointId: cp.id,
    messageIndex: coreLen(safeGet(session, "messages")),
    ts: Date.now(),
    ...(safeLabel ? { label: safeLabel } : {}),
  };
  try {
    session.checkpoints = [...snapshotCheckpointMarks(safeGet(session, "checkpoints")), mark];
  } catch { /* hostile session object: mark still returned, save below names it */ }
  saveSession(session);
  return mark;
}

export interface RewindResult {
  restored: string[];
  deleted: string[];
  messagesRemoved: number;
  checkpointId: string;
}

/**
 * Rewind to a conversation point (P8 W1-B2): files return to the
 * latest mark at or before `messageIndex`, later messages move to
 * the redo stack (with a fresh snapshot of the pre-rewind state),
 * so redo can restore both. No mark → named refusal, nothing moves.
 */
export async function rewindSession(session: Session, messageIndex: number): Promise<RewindResult> {
  if (!session || typeof session !== "object" || typeof messageIndex !== "number" || Number.isNaN(messageIndex)) {
    throw new Error("rewind: no session or no finite message index to rewind to. Next: pass a message number from ra sessions / replay.");
  }
  const { snapshotFiles, restoreCheckpoint, listCheckpoints } = await import("./checkpoint.ts");
  const cwd = coreStr(safeGet(session, "cwd"));
  const messages = snapshotSessionMessages(safeGet(session, "messages"));
  const target = Math.max(0, Math.min(messageIndex, messages.length));
  const allMarks = snapshotCheckpointMarks(safeGet(session, "checkpoints"));
  const marks = allMarks.filter((c) => c.messageIndex <= target);
  const mark = marks[marks.length - 1];
  if (!mark) {
    throw new Error(`rewind: no checkpoint at or before message ${target} in session ${coreStr(safeGet(session, "id"))} (marks: ${allMarks.map((c) => c.messageIndex).join(", ") || "none"}). Next: run a turn first — marks are taken before each turn.`);
  }
  // Snapshot the pre-rewind state for redo: every file any mark knows.
  const knownFiles = new Set<string>();
  for (const cp of listCheckpoints(cwd)) {
    for (const f of cp.files) knownFiles.add(f);
    for (const f of (cp as { absent?: string[] }).absent ?? []) knownFiles.add(f);
  }
  const redoCp = snapshotFiles(cwd, [...knownFiles], `pre-rewind ${new Date().toISOString()}`);
  const removed = messages.slice(target);
  try {
    session.redoStack = [...snapshotRedoStack(safeGet(session, "redoStack")), { messages: removed.map(copyMessage), checkpointId: redoCp.id, ts: Date.now() }];
    session.messages = messages.slice(0, target);
  } catch { /* hostile session object: restore below still runs */ }
  const restored = restoreCheckpoint(cwd, mark.checkpointId);
  if (!restored) throw new Error(`rewind: checkpoint ${mark.checkpointId} is missing from the store — conversation truncated, files unchanged. Next: inspect with ra checkpoints.`);
  saveSession(session);
  return { restored: restored.restored, deleted: restored.deleted, messagesRemoved: removed.length, checkpointId: mark.checkpointId };
}

/** Redo the last rewind: restore its messages + file state. */
export async function redoSession(session: Session): Promise<{ restored: string[]; deleted: string[]; messagesRestored: number } | null> {
  if (!session || typeof session !== "object") return null;
  const { restoreCheckpoint } = await import("./checkpoint.ts");
  // Snapshot drops hostile/invalid entries, so a wedged entry can
  // never block redo forever; the cleaned stack is written back.
  const stack = snapshotRedoStack(safeGet(session, "redoStack"));
  const entry = stack[stack.length - 1];
  if (!entry) {
    try { session.redoStack = stack; } catch { /* hostile session object */ }
    return null;
  }
  try {
    session.redoStack = stack.slice(0, -1);
    session.messages = [...snapshotSessionMessages(safeGet(session, "messages")), ...entry.messages.map(copyMessage)];
  } catch { /* hostile session object: restore below still runs */ }
  const restored = restoreCheckpoint(coreStr(safeGet(session, "cwd")), entry.checkpointId) ?? { restored: [], deleted: [] };
  saveSession(session);
  return { restored: restored.restored, deleted: restored.deleted, messagesRestored: entry.messages.length };
}

/**
 * Import a session from exported JSON (P8 W1-B2): validates through
 * the same normalizer as disk loads; an id collision gets a fresh
 * id (import never overwrites a live session).
 *
 * Cross-harness import (ROADMAP line 500): when the file is not an
 * RA export, a foreign harness transcript (Claude Code / Codex
 * JSONL) is parsed read-only with named field mapping — unknown
 * fields dropped by name in the report, original file untouched
 * (this path only ever sees text). `force` pins the foreign shape
 * (`ra session import --from claude-code|codex`).
 */
/** Import text bound (W1-m residual, 2026-12-23): non-string text
 *  crashed raw in replace/trim, and an unbounded import fed
 *  JSON.parse + a parse-error message embedding the input. Cap
 *  mirrors SESSION_FILE_MAX_BYTES; refusal is named. */
export const SESSION_IMPORT_MAX_CHARS = 32 * 1024 * 1024;
function importTextRefusal(jsonText: unknown): string | null {
  if (typeof jsonText !== "string") return "session import: no import text. Next: import a file written by ra session export --json, or a Claude Code / Codex transcript.";
  if (jsonText.length > SESSION_IMPORT_MAX_CHARS) return `session import: file too large (${jsonText.length} chars, cap ${SESSION_IMPORT_MAX_CHARS}). Next: import a session export under the cap.`;
  return null;
}

export async function importSessionWithReport(
  jsonText: string,
  fallbackCwd: string,
  force?: "claude-code" | "codex",
): Promise<{ session: Session; foreign: import("./foreign-session.ts").ForeignImportReport | null }> {
  const refusal = importTextRefusal(jsonText);
  if (refusal) throw new Error(refusal);
  fallbackCwd = coreStr(fallbackCwd);
  if (!force) {
    let parsed: unknown;
    let jsonOk = true;
    try {
      parsed = JSON.parse(jsonText.replace(/^﻿/, ""));
    } catch {
      jsonOk = false;
    }
    if (jsonOk) {
      const session = normalizeSession(parsed, fallbackCwd);
      // A JSON object with a messages array is an RA export even when
      // empty; anything else falls through to the foreign parser.
      if (session && isObjWithMessages(parsed)) {
        if (findSession(session.id)) session.id = newSessionId();
        if (session.id === session.cwd && findSession(session.id)) session.id = newSessionId();
        saveSession(session);
        return { session, foreign: null };
      }
    }
  }
  const { parseForeignSession } = await import("./foreign-session.ts");
  const foreign = parseForeignSession(jsonText, fallbackCwd, force);
  if (!foreign) {
    throw new Error(
      "session import: not an RA session export and not a recognized foreign transcript (Claude Code / Codex JSONL). " +
      "Next: import a file written by ra session export --json, or a Claude Code / Codex session transcript (pin the shape with --from claude-code|codex).",
    );
  }
  const session = foreign.session;
  if (findSession(session.id)) session.id = newSessionId();
  saveSession(session);
  return { session, foreign: foreign.report };
}

function isObjWithMessages(v: unknown): boolean {
  return !!v && typeof v === "object" && !Array.isArray(v) && Array.isArray((v as Record<string, unknown>).messages);
}

export function importSession(jsonText: string, fallbackCwd: string): Session {
  const refusal = importTextRefusal(jsonText);
  if (refusal) throw new Error(refusal);
  fallbackCwd = coreStr(fallbackCwd);
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText.replace(/^﻿/, ""));
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).slice(0, 200);
    throw new Error(`session import: invalid JSON (${why}). Next: import a session file written by ra session export --json, or use ra session import on a Claude Code / Codex transcript.`);
  }
  const session = normalizeSession(parsed, fallbackCwd);
  if (!session || !isObjWithMessages(parsed)) throw new Error("session import: not a session object (expected id/cwd/messages). Next: import a session file written by ra session export --json, or use ra session import on a Claude Code / Codex transcript.");
  if (findSession(session.id)) session.id = newSessionId();
  if (session.id === session.cwd && findSession(session.id)) session.id = newSessionId();
  saveSession(session);
  return session;
}

/** Find a session by id. Returns the session or null. */
export function findSession(id: string, scanMax: number = SESSION_DIR_SCAN_MAX, dir: string = join(RA_GLOBAL, "sessions")): Session | null {
  if (!existsSync(dir)) return null;
  let found: Session | null = null;
  scanSessionDir(dir, scanMax, (f) => {
    if (!f.endsWith(".json")) return;
    const s = parseSessionFile(join(dir, f), "");
    if (s && s.id === id) { found = s; return false; }
  });
  return found;
}

/** Switch the "active" session by writing a pointer file. The TUI reads this on startup. */
export function switchSession(id: string, scanMax: number = SESSION_DIR_SCAN_MAX, dir: string = join(RA_GLOBAL, "sessions")): Session | null {
  const session = findSession(id, scanMax, dir);
  if (!session) return null;
  // Pointer lives beside the sessions dir (default: RA_GLOBAL, as before).
  const pointerPath = join(dirname(dir), "active-session.json");
  mkdirSync(dirname(dir), { recursive: true });
  const tmp = `${pointerPath}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ id, cwd: session.cwd }, null, 2), "utf-8");
  renameSync(tmp, pointerPath);
  return session;
}

/** Read the active session pointer (if set). Returns the session or null. */
export function getActiveSession(scanMax: number = SESSION_DIR_SCAN_MAX, dir: string = join(RA_GLOBAL, "sessions")): Session | null {
  const pointerPath = join(dirname(dir), "active-session.json");
  if (!existsSync(pointerPath)) return null;
  const r = readJsonFileBounded(pointerPath, SESSION_POINTER_MAX_BYTES);
  if (!r.ok || !r.value || typeof r.value !== "object") return null;
  const { id } = r.value as { id?: unknown };
  return typeof id === "string" ? findSession(id, scanMax, dir) : null;
}

/** Delete a session by id. Returns true if a file was removed. */
export function deleteSession(id: string, scanMax: number = SESSION_DIR_SCAN_MAX, dir: string = join(RA_GLOBAL, "sessions")): boolean {
  if (!existsSync(dir)) return false;
  let deleted = false;
  scanSessionDir(dir, scanMax, (f) => {
    if (!f.endsWith(".json")) return;
    try {
      const s = parseSessionFile(join(dir, f), "");
      if (s && s.id === id) {
        unlinkSync(join(dir, f));
        summaryCache.delete(join(dir, f));
        indexDirtyPaths.add(join(dir, f));
        deleted = true;
        return false;
      }
    } catch {
      /* skip */
    }
  });
  return deleted;
}

/** One-line reattach summary for a session with prior messages. */
export function formatReattach(session: Session): string {
  const rawMsgs = safeGet(session, "messages");
  const count = coreLen(rawMsgs);
  if (!count) return "Reattached to session (0 messages).";
  let last: Message | null = null;
  try { last = snapshotMessage((rawMsgs as unknown[])[count - 1]); } catch { last = null; }
  if (!last) return `Reattached to session (${count} message${count === 1 ? "" : "s"}).`;
  const preview = last.content.slice(0, 120) + (last.content.length > 120 ? "…" : "");
  return `Reattached to session (${count} message${count === 1 ? "" : "s"}). Last: [${last.role}] ${preview}`;
}

/**
 * Text session list. Without `page` the output is the historical
 * all-sessions table, byte for byte. With a page that does not cover
 * the whole store (truncated, or offset past the newest rows), a
 * footer names the window, the total, and the exact next command —
 * a windowed list must never read as the whole store.
 */
export function formatSessions(
  sessions: Session[],
  page?: Pick<SessionPage<Session>, "total" | "offset" | "limit" | "truncated"> & { command: string },
): string {
  return formatSessionSummaries(coreArr(sessions, SESSION_CORE_MESSAGES_MAX).map((x) => summarizeSession(x as Session)), page);
}

/**
 * W1-m render bounds (PROVISIONAL, 2026-12-21): id/cwd were rendered
 * whole and the /sessions command path is unpaged — one hostile/
 * legacy 1M-char id rendered 12,000,472 chars (formatTable pads
 * every row to the widest cell), index-max 4,096-char fields
 * rendered 4,142,242 chars at the 1,000-row page max, and 20,000
 * normal unpaged rows rendered 1,160,060 chars (index allows
 * 100,000 entries). Identifier cap 512 / prose cap 2,048 mirror the
 * journal render caps; row cap mirrors SESSION_PAGE_LIMIT_MAX so
 * paged CLI output is untouched. Truncation/omission named, normal
 * lists byte-identical, already-marked cells un-re-truncated.
 */
export const SESSION_RENDER_ID_MAX_CHARS = 512;
export const SESSION_RENDER_CWD_MAX_CHARS = 2_048;
export const SESSION_RENDER_ROWS_MAX = SESSION_PAGE_LIMIT_MAX;
const SESSION_RENDER_TRUNCATED_RE = /… \[(?:id|cwd) truncated in session render: \d+ chars exceeds the \d+-char cap\]$/;
function boundSessionRenderCell(text: string, cap: number, label: "id" | "cwd"): string {
  if (typeof text !== "string") return String(text ?? "");
  if (text.length <= cap || SESSION_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, cap)}… [${label} truncated in session render: ${text.length} chars exceeds the ${cap}-char cap]`;
}

/**
 * The same text list from metadata summaries (the indexed CLI path):
 * byte-identical to formatSessions for the same store, without
 * holding transcript bodies.
 */
export function formatSessionSummaries(
  sessions: SessionSummary[],
  page?: Pick<SessionPage<SessionSummary>, "total" | "offset" | "limit" | "truncated"> & { command: string },
): string {
  const allRows = coreArr(sessions, SESSION_CORE_MESSAGES_MAX).map((raw) => {
    const mc = safeGet(raw, "messageCount");
    return {
      id: coreStr(safeGet(raw, "id")), cwd: coreStr(safeGet(raw, "cwd")),
      created: saneEpochMs(safeGet(raw, "created")) ?? 0,
      updated: saneEpochMs(safeGet(raw, "updated")) ?? null,
      messageCount: typeof mc === "number" && Number.isFinite(mc) && mc > 0 ? Math.floor(mc) : 0,
    };
  });
  const totalRows = coreLen(sessions);
  const pageTotal = safeGet(page, "total");
  const pageOffset = safeGet(page, "offset");
  const pageLimit = safeGet(page, "limit");
  page = page && typeof page === "object" ? {
    total: typeof pageTotal === "number" && Number.isFinite(pageTotal) && pageTotal > 0 ? Math.floor(pageTotal) : 0,
    offset: typeof pageOffset === "number" && Number.isFinite(pageOffset) && pageOffset > 0 ? Math.floor(pageOffset) : 0,
    limit: typeof pageLimit === "number" && Number.isFinite(pageLimit) ? pageLimit : null,
    truncated: safeGet(page, "truncated") === true,
    command: coreStr(safeGet(page, "command")),
  } : undefined;
  const shown = allRows.slice(0, SESSION_RENDER_ROWS_MAX);
  const omitted = totalRows - shown.length;
  const footer = page && (page.truncated || page.offset > 0 || omitted > 0) && page.total > 0
    ? (() => {
        const limitPart = page.limit === null ? "" : ` --limit ${page.limit}`;
        if (!allRows.length) {
          return `\n  Showing 0 of ${page.total} sessions (offset ${page.offset} is past the end). Start over: ${page.command}${limitPart} --offset 0`;
        }
        const range = `${page.offset + 1}–${page.offset + shown.length} of ${page.total} sessions`;
        return page.truncated || omitted > 0
          ? `\n  Showing ${range}. Next page: ${page.command}${limitPart} --offset ${page.offset + shown.length}`
          : `\n  Showing ${range}. Start over: ${page.command}${limitPart} --offset 0`;
      })()
    : omitted > 0
      ? `\n  Showing ${shown.length} of ${totalRows} sessions (${omitted} more omitted in session render: exceeds the ${SESSION_RENDER_ROWS_MAX}-row cap; page with ra sessions --limit/--offset).`
      : "";
  if (!allRows.length) {
    return page && page.total > 0
      ? `${BRAND.proseName} sessions\n(no sessions in this window)${footer}`
      : `${BRAND.proseName} sessions\n(no sessions)`;
  }
  const rows = shown.map((s) => [
    boundSessionRenderCell(s.id, SESSION_RENDER_ID_MAX_CHARS, "id"),
    `${s.messageCount} msgs`,
    new Date(s.updated ?? s.created ?? 0).toISOString().slice(0, 19).replace("T", " "),
    boundSessionRenderCell(s.cwd, SESSION_RENDER_CWD_MAX_CHARS, "cwd"),
  ]);
  return `${BRAND.proseName} sessions\n${formatTable(["ID", "MSGS", "UPDATED", "CWD"], rows).split("\n").map((l) => `  ${l}`).join("\n")}${footer}`;
}

/**
 * Export a session transcript as sanitized Markdown. Secrets are redacted
 * (vibeguard) so the transcript is safe to share.
 */
export function exportSession(session: Session): string {
  const rawMsgs = safeGet(session, "messages");
  const total = coreLen(rawMsgs);
  const msgs = snapshotSessionMessages(rawMsgs);
  const lines: string[] = [
    `# ${BRAND.proseName} Session Transcript`,
    "",
    `- **cwd:** \`${coreStr(safeGet(session, "cwd"))}\``,
    `- **created:** ${new Date(saneEpochMs(safeGet(session, "created")) ?? 0).toISOString()}`,
    `- **messages:** ${total}`,
    "",
  ];
  if (msgs.length < total) {
    lines.push(`> [export shows ${msgs.length} of ${total} messages: invalid entries dropped or scan cap reached]`, "");
  }
  for (const m of msgs) {
    const safe = redact(m.content).text;
    lines.push(m.model ? `## ${m.role} (${m.model})` : `## ${m.role}`);
    lines.push("");
    lines.push(safe);
    lines.push("");
    const toolCalls = sanitizeToolCalls(m.toolCalls);
    if (toolCalls.length) {
      lines.push("Tool calls:");
      for (const t of toolCalls) {
        const files = t.files?.length ? ` (${t.files.map((f) => redact(f).text).join(", ")})` : "";
        lines.push(`- ${t.tool} [${t.status}]${files}`);
        if (t.observation) lines.push(`  - observation: ${t.observation.replace(/\s+/g, " ").slice(0, 500)}`);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}
