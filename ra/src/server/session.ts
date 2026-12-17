import { readFileSync, writeFileSync, existsSync, readdirSync, unlinkSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { sessionPath, RA_GLOBAL, type RaConfig } from "../../../anubis/src/config.ts";
import { redact } from "../../../anubis/src/redact.ts";
import { formatTable } from "../table.ts";
import { BRAND } from "../brand.ts";

export interface Message {
  role: "user" | "assistant" | "system";
  content: string;
  ts: number;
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

/**
 * Normalize a parsed session file into a safe Session, or null when
 * the shape is unusable. A truncated/hand-mangled session file must
 * degrade by name, never crash the daemon/TUI/export paths (W2).
 */
export function normalizeSession(raw: unknown, fallbackCwd: string): Session | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  const cwd = typeof s.cwd === "string" && s.cwd ? s.cwd : fallbackCwd;
  const messages: Message[] = [];
  if (Array.isArray(s.messages)) {
    for (const m of s.messages) {
      if (!m || typeof m !== "object") continue;
      const mm = m as Record<string, unknown>;
      if (typeof mm.content !== "string" || typeof mm.role !== "string" || !ROLES.has(mm.role)) continue;
      messages.push({
        role: mm.role as Message["role"],
        content: mm.content,
        ts: typeof mm.ts === "number" && Number.isFinite(mm.ts) ? mm.ts : 0,
      });
    }
  }
  const created = typeof s.created === "number" && Number.isFinite(s.created) && s.created > 0 ? s.created : Date.now();
  const checkpoints: SessionCheckpointMark[] = [];
  if (Array.isArray(s.checkpoints)) {
    for (const c of s.checkpoints) {
      if (!c || typeof c !== "object") continue;
      const cc = c as Record<string, unknown>;
      if (typeof cc.checkpointId !== "string" || typeof cc.messageIndex !== "number") continue;
      checkpoints.push({
        checkpointId: cc.checkpointId,
        messageIndex: cc.messageIndex,
        ts: typeof cc.ts === "number" ? cc.ts : 0,
        ...(typeof cc.label === "string" ? { label: cc.label } : {}),
      });
    }
  }
  const redoStack: SessionRedoEntry[] = [];
  if (Array.isArray(s.redoStack)) {
    for (const r of s.redoStack) {
      if (!r || typeof r !== "object") continue;
      const rr = r as Record<string, unknown>;
      if (typeof rr.checkpointId !== "string" || !Array.isArray(rr.messages)) continue;
      const msgs: Message[] = [];
      for (const m of rr.messages) {
        if (!m || typeof m !== "object") continue;
        const mm = m as Record<string, unknown>;
        if (typeof mm.content === "string" && typeof mm.role === "string" && ROLES.has(mm.role)) {
          msgs.push({ role: mm.role as Message["role"], content: mm.content, ts: typeof mm.ts === "number" ? mm.ts : 0 });
        }
      }
      redoStack.push({ messages: msgs, checkpointId: rr.checkpointId, ts: typeof rr.ts === "number" ? rr.ts : 0 });
    }
  }
  const inProgress = s.inProgress && typeof s.inProgress === "object" && typeof (s.inProgress as Record<string, unknown>).task === "string"
    ? { task: (s.inProgress as Record<string, unknown>).task as string, ts: typeof (s.inProgress as Record<string, unknown>).ts === "number" ? (s.inProgress as Record<string, unknown>).ts as number : 0 }
    : undefined;
  return {
    id: typeof s.id === "string" && s.id ? s.id : cwd,
    cwd,
    messages,
    simpleMode: s.simpleMode === true,
    ...(typeof s.modelOverride === "string" ? { modelOverride: s.modelOverride } : {}),
    created,
    ...(typeof s.updated === "number" ? { updated: s.updated } : {}),
    ...(typeof s.parentId === "string" ? { parentId: s.parentId } : {}),
    ...(s.effort === "low" || s.effort === "standard" || s.effort === "high" ? { effort: s.effort } : {}),
    ...(s.permissionMode === "ask" || s.permissionMode === "auto" || s.permissionMode === "read-only" || s.permissionMode === "plan" ? { permissionMode: s.permissionMode } : {}),
    ...(s.editReview === "review" || s.editReview === "auto" ? { editReview: s.editReview } : {}),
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
  if (session.id === session.cwd) return sessionPath(session.cwd);
  const safe = session.id.replace(/[^a-zA-Z0-9._-]/g, "_");
  return join(RA_GLOBAL, "sessions", `${safe}.json`);
}

function tryLoadFile(p: string, cwd: string): Session | null {
  try {
    return normalizeSession(JSON.parse(readFileSync(p, "utf-8")), cwd);
  } catch {
    return null;
  }
}

export function loadSession(cwd: string): Session {
  const p = sessionPath(cwd);
  if (!existsSync(p)) return freshSession(cwd);
  const parsed = tryLoadFile(p, cwd);
  if (parsed) return parsed;
  // P8 W1-B2: the .bak of the last good save recovers first; only a
  // store with no good copy falls back to corrupt-backup + fresh.
  const bak = tryLoadFile(`${p}.bak`, cwd);
  if (bak) {
    console.warn(`${BRAND.proseName} session: ${p} was corrupt — recovered the last good backup (${p}.bak).`);
    try { renameSync(p, `${p}.corrupt-${Date.now()}`); } catch { /* best effort */ }
    return bak;
  }
  try { renameSync(p, `${p}.corrupt-${Date.now()}`); } catch { /* best effort */ }
  console.warn(`${BRAND.proseName} session: ${p} was corrupt and no good backup exists — backed up, starting a fresh session.`);
  return freshSession(cwd);
}

export function saveSession(session: Session): void {
  const p = sessionFileFor(session);
  mkdirSync(dirname(p), { recursive: true });
  session.updated = Date.now();
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(session, null, 2), "utf-8");
  // Atomic save + backup (W1-B2): the previous good file becomes
  // .bak before the rename, so a crash mid-save never bricks the
  // session — loadSession recovers from .bak.
  if (existsSync(p)) {
    try { renameSync(p, `${p}.bak`); } catch { /* best effort */ }
  }
  renameSync(tmp, p);
  summaryCache.delete(p);
}

export function appendMessage(session: Session, role: Message["role"], content: string): void {
  session.messages.push({ role, content, ts: Date.now() });
  if (session.messages.length > 200) session.messages = session.messages.slice(-200);
  saveSession(session);
}

/** List all persisted sessions (across projects), newest first. */
export function listSessions(): Session[] {
  const dir = join(RA_GLOBAL, "sessions");
  if (!existsSync(dir)) return [];
  const out: Session[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const s = normalizeSession(JSON.parse(readFileSync(join(dir, f), "utf-8")), "");
      if (s && s.cwd) out.push(s);
    } catch {
      /* skip corrupt session files */
    }
  }
  return out.sort((a, b) => (b.updated ?? b.created ?? 0) - (a.updated ?? a.created ?? 0));
}

/**
 * Session-list pagination (P10.6c residual, 2026-12-17): the CLI list
 * surfaces dumped every session, so `--json` output grew past spawn
 * maxBuffer (ENOBUFS) on a large real store. Pagination bounds the
 * OUTPUT of one call; it does not bound the listing scan —
 * listSessions still reads/parses every session file (transcript
 * bodies included) before the window is cut, because ordering is by
 * in-file `updated ?? created` and no metadata sidecar/index exists.
 * A true metadata-only listing is a recorded residual, not claimed
 * here. Ordering is exactly listSessions order (newest first by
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
  const offset = req.offset ?? 0;
  if (!Number.isInteger(offset) || offset < 0 || offset > SESSION_PAGE_OFFSET_MAX) {
    throw new RangeError(`session page offset must be an integer 0..${SESSION_PAGE_OFFSET_MAX} (got ${String(req.offset)})`);
  }
  if (req.limit !== undefined && (!Number.isInteger(req.limit) || req.limit < 1 || req.limit > SESSION_PAGE_LIMIT_MAX)) {
    throw new RangeError(`session page limit must be an integer 1..${SESSION_PAGE_LIMIT_MAX} (got ${String(req.limit)})`);
  }
  const items = req.limit === undefined ? all.slice(offset) : all.slice(offset, offset + req.limit);
  return {
    items,
    total: all.length,
    offset,
    limit: req.limit ?? null,
    truncated: offset + items.length < all.length,
  };
}

/** Session-list preview length (first user words, redacted). */
export const SESSION_PREVIEW_CHARS = 120;

/** Redacted one-line preview: first user message, else first message. */
export function previewFromMessages(messages: Message[]): string {
  const first = messages.find((m) => m.role === "user") ?? messages[0];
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
  return {
    id: s.id,
    cwd: s.cwd,
    created: s.created,
    updated: s.updated ?? null,
    modelOverride: s.modelOverride ?? null,
    parentId: s.parentId ?? null,
    messageCount: s.messages.length,
    checkpointCount: (s.checkpoints ?? []).length,
    preview: previewFromMessages(s.messages),
  };
}

/** Bound on cached summaries (PROVISIONAL); oldest entries evict first. */
export const SESSION_SUMMARY_CACHE_MAX = 8192;

interface SummaryCacheEntry {
  mtimeMs: number;
  size: number;
  /** null = corrupt/unusable file at this version (skip, as listSessions does). */
  summary: SessionSummary | null;
}

const summaryCache = new Map<string, SummaryCacheEntry>();

/** Test/ops visibility: how many file versions the summary cache holds. */
export function sessionSummaryCacheSize(): number {
  return summaryCache.size;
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
): SessionSummary[] {
  const prefix = dir.endsWith("/") ? dir : `${dir}/`;
  if (!existsSync(dir)) {
    for (const key of summaryCache.keys()) if (key.startsWith(prefix)) summaryCache.delete(key);
    return [];
  }
  const seen = new Set<string>();
  const out: SessionSummary[] = [];
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    const path = join(dir, f);
    let st: { mtimeMs: number; size: number };
    try {
      st = statSync(path);
    } catch {
      summaryCache.delete(path);
      continue;
    }
    seen.add(path);
    const hit = summaryCache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      if (hit.summary) out.push({ ...hit.summary });
      continue;
    }
    let summary: SessionSummary | null = null;
    try {
      const s = normalizeSession(JSON.parse(readFileSync(path, "utf-8")), "");
      if (s && s.cwd) summary = summarizeSession(s);
    } catch {
      /* corrupt session file — skipped, same as listSessions */
    }
    // Cache only if the file held still while we read it; a mid-read
    // change means the stat no longer describes these bytes.
    try {
      const after = statSync(path);
      if (after.mtimeMs === st.mtimeMs && after.size === st.size) {
        summaryCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, summary });
      } else {
        summaryCache.delete(path);
      }
    } catch {
      summaryCache.delete(path);
    }
    if (summary) out.push({ ...summary });
  }
  for (const key of summaryCache.keys()) {
    if (key.startsWith(prefix) && !seen.has(key)) summaryCache.delete(key);
  }
  while (summaryCache.size > maxEntries) {
    const oldest = summaryCache.keys().next().value as string;
    summaryCache.delete(oldest);
  }
  return out.sort((a, b) => (b.updated ?? b.created ?? 0) - (a.updated ?? a.created ?? 0));
}

/** The most recently active session (--continue target). */
export function latestSession(): Session | null {
  return listSessions()[0] ?? null;
}

/**
 * Fork a session (P8 W1-B2): a new session carrying the source's
 * messages up to `atMessage` (default: all), independent from then
 * on — edits in the fork never touch the source.
 */
export function forkSession(source: Session, atMessage?: number): Session {
  const cut = atMessage === undefined ? source.messages.length : Math.max(0, Math.min(atMessage, source.messages.length));
  const fork: Session = {
    id: newSessionId(),
    cwd: source.cwd,
    messages: source.messages.slice(0, cut).map((m) => ({ ...m })),
    simpleMode: source.simpleMode,
    ...(source.modelOverride ? { modelOverride: source.modelOverride } : {}),
    ...(source.effort ? { effort: source.effort } : {}),
    ...(source.permissionMode ? { permissionMode: source.permissionMode } : {}),
    ...(source.editReview ? { editReview: source.editReview } : {}),
    created: Date.now(),
    parentId: source.id,
    checkpoints: (source.checkpoints ?? []).filter((c) => c.messageIndex <= cut).map((c) => ({ ...c })),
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
  const { snapshotFiles } = await import("./checkpoint.ts");
  const cp = snapshotFiles(session.cwd, files, label);
  const mark: SessionCheckpointMark = {
    checkpointId: cp.id,
    messageIndex: session.messages.length,
    ts: Date.now(),
    ...(label ? { label } : {}),
  };
  session.checkpoints = [...(session.checkpoints ?? []), mark];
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
  const { snapshotFiles, restoreCheckpoint, listCheckpoints } = await import("./checkpoint.ts");
  const target = Math.max(0, Math.min(messageIndex, session.messages.length));
  const marks = (session.checkpoints ?? []).filter((c) => c.messageIndex <= target);
  const mark = marks[marks.length - 1];
  if (!mark) {
    throw new Error(`rewind: no checkpoint at or before message ${target} in session ${session.id} (marks: ${(session.checkpoints ?? []).map((c) => c.messageIndex).join(", ") || "none"}). Next: run a turn first — marks are taken before each turn.`);
  }
  // Snapshot the pre-rewind state for redo: every file any mark knows.
  const knownFiles = new Set<string>();
  for (const cp of listCheckpoints(session.cwd)) {
    for (const f of cp.files) knownFiles.add(f);
    for (const f of (cp as { absent?: string[] }).absent ?? []) knownFiles.add(f);
  }
  const redoCp = snapshotFiles(session.cwd, [...knownFiles], `pre-rewind ${new Date().toISOString()}`);
  const removed = session.messages.slice(target);
  session.redoStack = [...(session.redoStack ?? []), { messages: removed.map((m) => ({ ...m })), checkpointId: redoCp.id, ts: Date.now() }];
  session.messages = session.messages.slice(0, target);
  const restored = restoreCheckpoint(session.cwd, mark.checkpointId);
  if (!restored) throw new Error(`rewind: checkpoint ${mark.checkpointId} is missing from the store — conversation truncated, files unchanged. Next: inspect with ra checkpoints.`);
  saveSession(session);
  return { restored: restored.restored, deleted: restored.deleted, messagesRemoved: removed.length, checkpointId: mark.checkpointId };
}

/** Redo the last rewind: restore its messages + file state. */
export async function redoSession(session: Session): Promise<{ restored: string[]; deleted: string[]; messagesRestored: number } | null> {
  const { restoreCheckpoint } = await import("./checkpoint.ts");
  const stack = session.redoStack ?? [];
  const entry = stack[stack.length - 1];
  if (!entry) return null;
  session.redoStack = stack.slice(0, -1);
  session.messages = [...session.messages, ...entry.messages.map((m) => ({ ...m }))];
  const restored = restoreCheckpoint(session.cwd, entry.checkpointId) ?? { restored: [], deleted: [] };
  saveSession(session);
  return { restored: restored.restored, deleted: restored.deleted, messagesRestored: entry.messages.length };
}

/**
 * Import a session from exported JSON (P8 W1-B2): validates through
 * the same normalizer as disk loads; an id collision gets a fresh
 * id (import never overwrites a live session).
 */
export function importSession(jsonText: string, fallbackCwd: string): Session {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText.replace(/^﻿/, ""));
  } catch (e) {
    throw new Error(`session import: invalid JSON (${e instanceof Error ? e.message : String(e)}). Next: import a session file written by ra session export --json.`);
  }
  const session = normalizeSession(parsed, fallbackCwd);
  if (!session) throw new Error("session import: not a session object (expected id/cwd/messages). Next: import a session file written by ra session export --json.");
  if (findSession(session.id)) session.id = newSessionId();
  if (session.id === session.cwd && findSession(session.id)) session.id = newSessionId();
  saveSession(session);
  return session;
}

/** Find a session by id. Returns the session or null. */
export function findSession(id: string): Session | null {
  const dir = join(RA_GLOBAL, "sessions");
  if (!existsSync(dir)) return null;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const s = normalizeSession(JSON.parse(readFileSync(join(dir, f), "utf-8")), "");
      if (s && s.id === id) return s;
    } catch {
      /* skip corrupt session files */
    }
  }
  return null;
}

/** Switch the "active" session by writing a pointer file. The TUI reads this on startup. */
export function switchSession(id: string): Session | null {
  const session = findSession(id);
  if (!session) return null;
  const pointerPath = join(RA_GLOBAL, "active-session.json");
  mkdirSync(RA_GLOBAL, { recursive: true });
  const tmp = `${pointerPath}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ id, cwd: session.cwd }, null, 2), "utf-8");
  renameSync(tmp, pointerPath);
  return session;
}

/** Read the active session pointer (if set). Returns the session or null. */
export function getActiveSession(): Session | null {
  const pointerPath = join(RA_GLOBAL, "active-session.json");
  if (!existsSync(pointerPath)) return null;
  try {
    const { id } = JSON.parse(readFileSync(pointerPath, "utf-8"));
    return findSession(id);
  } catch {
    return null;
  }
}

/** Delete a session by id. Returns true if a file was removed. */
export function deleteSession(id: string): boolean {
  const dir = join(RA_GLOBAL, "sessions");
  if (!existsSync(dir)) return false;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try {
      const s = normalizeSession(JSON.parse(readFileSync(join(dir, f), "utf-8")), "");
      if (s && s.id === id) {
        unlinkSync(join(dir, f));
        summaryCache.delete(join(dir, f));
        return true;
      }
    } catch {
      /* skip */
    }
  }
  return false;
}

/** One-line reattach summary for a session with prior messages. */
export function formatReattach(session: Session): string {
  const count = session.messages.length;
  if (!count) return "Reattached to session (0 messages).";
  const last = session.messages[count - 1]!;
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
  const footer = page && (page.truncated || page.offset > 0) && page.total > 0
    ? (() => {
        const limitPart = page.limit === null ? "" : ` --limit ${page.limit}`;
        if (!sessions.length) {
          return `\n  Showing 0 of ${page.total} sessions (offset ${page.offset} is past the end). Start over: ${page.command}${limitPart} --offset 0`;
        }
        const range = `${page.offset + 1}–${page.offset + sessions.length} of ${page.total} sessions`;
        return page.truncated
          ? `\n  Showing ${range}. Next page: ${page.command}${limitPart} --offset ${page.offset + sessions.length}`
          : `\n  Showing ${range}. Start over: ${page.command}${limitPart} --offset 0`;
      })()
    : "";
  if (!sessions.length) {
    return page && page.total > 0
      ? `${BRAND.proseName} sessions\n(no sessions in this window)${footer}`
      : `${BRAND.proseName} sessions\n(no sessions)`;
  }
  const rows = sessions.map((s) => [
    s.id,
    `${s.messages.length} msgs`,
    new Date(s.updated ?? s.created ?? 0).toISOString().slice(0, 19).replace("T", " "),
    s.cwd,
  ]);
  return `${BRAND.proseName} sessions\n${formatTable(["ID", "MSGS", "UPDATED", "CWD"], rows).split("\n").map((l) => `  ${l}`).join("\n")}${footer}`;
}

/**
 * Export a session transcript as sanitized Markdown. Secrets are redacted
 * (vibeguard) so the transcript is safe to share.
 */
export function exportSession(session: Session): string {
  const lines: string[] = [
    `# ${BRAND.proseName} Session Transcript`,
    "",
    `- **cwd:** \`${session.cwd}\``,
    `- **created:** ${new Date(session.created ?? 0).toISOString()}`,
    `- **messages:** ${session.messages.length}`,
    "",
  ];
  for (const m of session.messages) {
    const safe = redact(m.content).text;
    lines.push(`## ${m.role}`);
    lines.push("");
    lines.push(safe);
    lines.push("");
  }
  return lines.join("\n");
}
