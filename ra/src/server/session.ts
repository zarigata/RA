import { readFileSync, writeFileSync, existsSync, readdirSync, unlinkSync, mkdirSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { sessionPath, RA_GLOBAL, type RaConfig } from "../../../anubis/src/config.ts";
import { redact } from "../../../anubis/src/redact.ts";

export interface Message {
  role: "user" | "assistant" | "system";
  content: string;
  ts: number;
}

export interface Session {
  id: string;
  cwd: string;
  messages: Message[];
  simpleMode: boolean;
  modelOverride?: string;
  created: number;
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
  return {
    id: typeof s.id === "string" && s.id ? s.id : cwd,
    cwd,
    messages,
    simpleMode: s.simpleMode === true,
    ...(typeof s.modelOverride === "string" ? { modelOverride: s.modelOverride } : {}),
    created,
  };
}

function freshSession(cwd: string): Session {
  return { id: cwd, cwd, messages: [], simpleMode: false, created: Date.now() };
}

export function loadSession(cwd: string): Session {
  const p = sessionPath(cwd);
  if (!existsSync(p)) return freshSession(cwd);
  try {
    const parsed = normalizeSession(JSON.parse(readFileSync(p, "utf-8")), cwd);
    if (parsed) return parsed;
    throw new Error("not a session object");
  } catch (e) {
    // Same tolerance as the cost ledger: back the corrupt file up
    // (never silently wipe), warn by name, start a fresh session.
    try { renameSync(p, `${p}.corrupt-${Date.now()}`); } catch { /* best effort */ }
    console.warn(`RA session: ${p} was corrupt (${String(e instanceof Error ? e.message : e).slice(0, 80)}) — backed up, starting a fresh session.`);
    return freshSession(cwd);
  }
}

export function saveSession(session: Session): void {
  const p = sessionPath(session.cwd);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(session, null, 2), "utf-8");
  renameSync(tmp, p);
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
  return out.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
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

export function formatSessions(sessions: Session[]): string {
  if (!sessions.length) return "RA sessions\n(no sessions)";
  const rows = sessions.map((s) => {
    const when = new Date(s.created ?? 0).toISOString().slice(0, 19).replace("T", " ");
    return `  ${s.id}  ${s.messages.length} msgs  ${when}  ${s.cwd}`;
  });
  return ["RA sessions", ...rows].join("\n");
}

/**
 * Export a session transcript as sanitized Markdown. Secrets are redacted
 * (vibeguard) so the transcript is safe to share.
 */
export function exportSession(session: Session): string {
  const lines: string[] = [
    "# RA Session Transcript",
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
