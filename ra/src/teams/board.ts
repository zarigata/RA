// teams/board.ts — persistent mixture/team state (ra.76, Cline-inspired).
// ~/.ra/teams/<name>/
//   board.json     — task cards with status/model/ms/note (resumable)
//   mailbox.jsonl  — coordinator ⇄ specialist messages (append-only)
//   mission.log    — human-readable activity log (append-only)

import { existsSync, mkdirSync, writeFileSync, appendFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { readDirEntriesOrRefuse } from "../server/bounded-dir.ts";
import { readJsonFileBounded, readTextFileTail } from "../server/bounded-json.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { UsageError } from "../exit-codes.ts";
import { BRAND } from "../brand.ts";

export type CardStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export interface BoardCard {
  agent: string;
  task: string;
  model?: string;
  layer?: number;
  status: CardStatus;
  ms?: number;
  note?: string;
  /** Provider-reported tokens for the card's run (P5.6). */
  tokensIn?: number;
  tokensOut?: number;
  /** True when the token counts are chars/4 estimates, not provider usage. */
  tokensEstimated?: boolean;
  /** Feverdream lane the card ran on (leverage | volume). */
  lane?: string;
  updatedAt: string;
}

export interface TeamBoardData {
  name: string;
  mission: string;
  status: "active" | "completed" | "partial" | "failed";
  createdAt: string;
  updatedAt: string;
  cards: BoardCard[];
}

export interface MailMessage {
  ts: string;
  from: string;
  to: string;
  text: string;
}

/** PROVISIONAL caps for team store reads (W1-m residual). */
export const TEAM_BOARD_MAX_BYTES = 8 * 1024 * 1024;
export const TEAM_MAILBOX_TAIL_BYTES = 4 * 1024 * 1024;
/** Append-store compaction caps (2026-12-26, PROVISIONAL):
 *  mailbox.jsonl / mission.log appended forever while readMail
 *  only sees the newest TEAM_MAILBOX_TAIL_BYTES and mission.log
 *  has no reader at all. Over cap the next append rewrites to
 *  the reader-visible tail window (mission: newest
 *  TEAM_MISSION_LOG_TAIL_BYTES) plus the new line, atomically;
 *  any failure falls back to the plain append. */
export const TEAM_MAILBOX_COMPACT_BYTES = 8 * 1024 * 1024;
export const TEAM_MISSION_LOG_TAIL_BYTES = 1 * 1024 * 1024;
export const TEAM_MISSION_LOG_COMPACT_BYTES = 4 * 1024 * 1024;
/** PROVISIONAL scan cap (W1-m residual): real ~/.ra/teams is ~4
 *  entries. A truncated subset would present a partial team list
 *  as the whole store — refuse by name instead. */
export const TEAM_BOARDS_DIR_SCAN_MAX = 4096;
export class TeamBoardsDirTooLargeError extends Error {
  constructor(dir: string, cap: number) {
    super(`teams directory ${dir} has more than ${cap} entries — too many to scan completely for team boards; trim it or raise the cap deliberately`);
    this.name = "TeamBoardsDirTooLargeError";
  }
}

/** PROVISIONAL entry bounds (W1-m teams/board, 2026-12-23):
 *  identifier 512 / mission 32Ki / task 8Ki / note 2Ki / cards
 *  4096 / mail limit 1000 mirror prior W1-m render+store caps.
 *  Junk refuses by name or deny-to-default; never raw-throws,
 *  never coerces junk into a path, never stores unbounded. */
export const TEAM_BOARD_ID_MAX_CHARS = 512;
export const TEAM_BOARD_MISSION_MAX_CHARS = 32_768;
export const TEAM_BOARD_TASK_MAX_CHARS = 8_192;
export const TEAM_BOARD_NOTE_MAX_CHARS = 2_048;
export const TEAM_BOARD_CARDS_MAX = 4_096;
export const TEAM_MAIL_LIMIT_MAX = 1_000;
const TEAM_BOARD_MS_MAX = 31_536_000_000;
const TEAM_BOARD_TOKENS_MAX = 1e12;
const TEAM_BOARD_LAYER_MAX = 10_000;
const TEAM_MAIL_LINES_MAX = 10_000;

function capStored(text: string, cap: number, label: string): string {
  if (text.length <= cap) return text;
  return `${text.slice(0, cap)}\u2026 [${label} truncated in team board: ${text.length} chars exceeds the ${cap}-char cap]`;
}
function capId(v: unknown): string | undefined {
  return typeof v === "string" && v ? v.slice(0, TEAM_BOARD_ID_MAX_CHARS) : undefined;
}
function capNum(v: unknown, max: number): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : undefined;
}
function safeGet(o: unknown, key: string): unknown {
  try { return o && typeof o === "object" ? (o as Record<string, unknown>)[key] : undefined; }
  catch { return undefined; }
}
function safeText(v: unknown, fallback: string): string {
  if (typeof v === "string") return v;
  if (v == null) return fallback;
  try { return String(v); } catch { return fallback; }
}
function validRoot(override?: string): string {
  if (override === undefined) return join(homedir(), ".ra", "teams");
  if (typeof override !== "string" || !override) {
    throw new UsageError("invalid teams root (fix: pass a non-empty directory path, or omit it for the default store)");
  }
  return override;
}

const teamsRoot = (override?: string): string => validRoot(override);

const now = (): string => new Date().toISOString();

const CARD_STATUSES = new Set(["pending", "running", "completed", "failed", "cancelled"]);
const BOARD_STATUSES = new Set(["active", "completed", "partial", "failed"]);

/**
 * Load a board file tolerantly (W2): a truncated board.json is
 * backed up (never silently wiped), warned by name, and replaced
 * with a fresh board; malformed cards are dropped, not crashed on.
 */
export function loadBoardData(path: string, name: string): TeamBoardData {
  if (typeof path !== "string" || !path) throw new UsageError("invalid team board path (fix: pass a non-empty board.json path)");
  const safeName = capId(name) ?? "team";
  const fresh = (): TeamBoardData => ({ name: safeName, mission: "", status: "active", createdAt: now(), updatedAt: now(), cards: [] });
  // W1-m: stat-first cap. Oversize is NOT corruption — the board may
  // be valid resumable state, so refuse by name and leave the file
  // untouched (no rename, no fresh-board overwrite on next flush).
  const bounded = readJsonFileBounded(path, TEAM_BOARD_MAX_BYTES);
  if (!bounded.ok && bounded.reason === "too_large") {
    throw new Error(`team board ${path} is ${bounded.size} bytes, over the ${TEAM_BOARD_MAX_BYTES}-byte read cap — left untouched; trim or archive it, then retry`);
  }
  try {
    if (!bounded.ok) throw new Error(`board ${bounded.reason}`);
    const parsed: unknown = bounded.value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a board object");
    const b = parsed as Record<string, unknown>;
    const cards: BoardCard[] = [];
    if (Array.isArray(b.cards)) {
      for (const c of b.cards) {
        if (cards.length >= TEAM_BOARD_CARDS_MAX) break;
        if (!c || typeof c !== "object") continue;
        const card = c as Record<string, unknown>;
        if (typeof card.agent !== "string" || !card.agent || typeof card.task !== "string" || typeof card.status !== "string" || !CARD_STATUSES.has(card.status)) continue;
        const model = capId(card.model); const lane = capId(card.lane);
        const ms = capNum(card.ms, TEAM_BOARD_MS_MAX);
        const layer = capNum(card.layer, TEAM_BOARD_LAYER_MAX);
        const tokensIn = capNum(card.tokensIn, TEAM_BOARD_TOKENS_MAX);
        const tokensOut = capNum(card.tokensOut, TEAM_BOARD_TOKENS_MAX);
        cards.push({
          agent: card.agent.slice(0, TEAM_BOARD_ID_MAX_CHARS),
          task: capStored(card.task, TEAM_BOARD_TASK_MAX_CHARS, "task"),
          status: card.status as CardStatus,
          updatedAt: capId(card.updatedAt) ?? now(),
          ...(model ? { model } : {}),
          ...(typeof card.note === "string" ? { note: capStored(card.note, TEAM_BOARD_NOTE_MAX_CHARS, "note") } : {}),
          ...(ms !== undefined ? { ms } : {}),
          ...(layer !== undefined ? { layer } : {}),
          ...(tokensIn !== undefined ? { tokensIn } : {}),
          ...(tokensOut !== undefined ? { tokensOut } : {}),
          ...(card.tokensEstimated === true ? { tokensEstimated: true } : {}),
          ...(lane ? { lane } : {}),
        });
      }
    }
    return {
      name: capId(b.name) ?? safeName,
      mission: typeof b.mission === "string" ? capStored(b.mission, TEAM_BOARD_MISSION_MAX_CHARS, "mission") : "",
      status: typeof b.status === "string" && BOARD_STATUSES.has(b.status) ? (b.status as TeamBoardData["status"]) : "active",
      createdAt: capId(b.createdAt) ?? now(),
      updatedAt: capId(b.updatedAt) ?? now(),
      cards,
    };
  } catch (e) {
    try { renameSync(path, `${path}.corrupt-${Date.now()}`); } catch { /* best effort */ }
    console.warn(`${BRAND.proseName} team board: ${path} was corrupt (${String(e instanceof Error ? e.message : e).slice(0, 80)}) — backed up, starting a fresh board.`);
    return fresh();
  }
}

export class TeamBoard {
  readonly dir: string;
  private data: TeamBoardData;

  constructor(name: string, rootOverride?: string) {
    if (typeof name !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name)) throw new UsageError(`invalid team name '${safeText(name, "").slice(0, 80)}' (fix: 1-64 chars, starting alphanumeric, then letters/digits/-/_)`);
    this.dir = join(teamsRoot(rootOverride), name);
    const path = join(this.dir, "board.json");
    if (existsSync(path)) {
      this.data = loadBoardData(path, name);
    } else {
      this.data = { name, mission: "", status: "active", createdAt: now(), updatedAt: now(), cards: [] };
      this.flush();
    }
  }

  get board(): Readonly<TeamBoardData> { return this.data; }

  private flush(): void {
    this.data.updatedAt = now();
    let body: string;
    try {
      // Compact first, pretty-print the parsed plain copy: Bun's
      // indented stringify stalls ~6-11 s before throwing on a cyclic
      // graph (externally mutated board state), while compact throws
      // in ms. Parsing also means hostile toJSON/getters run exactly
      // once and cannot turn cyclic on a second pass. Normal boards
      // serialise byte-identically (key order/number repr preserved).
      const compact = JSON.stringify(this.data);
      if (typeof compact !== "string") throw new Error("unserialisable board state");
      body = JSON.stringify(JSON.parse(compact), null, 2);
    }
    catch { throw new Error(`team board ${this.dir} could not be serialised (circular or hostile state) — left untouched`); }
    // Never write a board the bounded loader would refuse to read back.
    if (Buffer.byteLength(body) > TEAM_BOARD_MAX_BYTES) {
      throw new Error(`team board ${this.dir} serialises over the ${TEAM_BOARD_MAX_BYTES}-byte read cap (too large) — left untouched; trim cards/notes, then retry`);
    }
    mkdirSync(this.dir, { recursive: true });
    const p = join(this.dir, "board.json");
    const tmp = `${p}.tmp.${process.pid}`;
    writeFileSync(tmp, body);
    renameSync(tmp, p);
  }

  /** Start (or restart) a mission; keeps completed cards for resume. */
  begin(mission: string, note = ""): void {
    if (typeof mission !== "string") throw new UsageError("invalid mission (fix: pass the mission as text)");
    this.data.mission = capStored(mission, TEAM_BOARD_MISSION_MAX_CHARS, "mission");
    this.data.status = "active";
    const safeNote = typeof note === "string" ? note.slice(0, TEAM_BOARD_NOTE_MAX_CHARS) : "";
    this.logMission(`mission start: ${this.data.mission}${safeNote ? ` \u00b7 ${safeNote}` : ""}`);
    this.flush();
  }

  addCard(agent: string, task: string, model?: string, layer?: number): BoardCard {
    const safeAgent = capId(agent);
    if (!safeAgent) throw new UsageError("invalid card agent (fix: pass a non-empty agent id)");
    const safeModel = capId(model);
    const existing = this.data.cards.find((c) => !!c && typeof c === "object" && c.agent === safeAgent && c.status !== "completed");
    if (existing) {
      existing.status = "running";
      existing.model = safeModel ?? existing.model;
      existing.updatedAt = now();
      this.flush();
      return existing;
    }
    if (this.data.cards.length >= TEAM_BOARD_CARDS_MAX) {
      throw new UsageError(`team board card cap reached (${TEAM_BOARD_CARDS_MAX} cards) — archive this board or start a new team`);
    }
    const card: BoardCard = {
      agent: safeAgent,
      task: typeof task === "string" ? capStored(task, TEAM_BOARD_TASK_MAX_CHARS, "task") : "",
      ...(safeModel ? { model: safeModel } : {}),
      ...(capNum(layer, TEAM_BOARD_LAYER_MAX) !== undefined ? { layer: capNum(layer, TEAM_BOARD_LAYER_MAX) } : {}),
      status: "running", updatedAt: now(),
    };
    this.data.cards.push(card);
    this.flush();
    return card;
  }

  completeCard(agent: string, result: { model?: string; ms?: number; note?: string; tokensIn?: number; tokensOut?: number; tokensEstimated?: boolean; lane?: string }): void {
    const card = this.latest(agent);
    if (!card) return;
    card.status = "completed";
    card.model = capId(safeGet(result, "model")) ?? card.model;
    card.ms = capNum(safeGet(result, "ms"), TEAM_BOARD_MS_MAX) ?? card.ms;
    const note = safeGet(result, "note");
    if (typeof note === "string") card.note = capStored(note, TEAM_BOARD_NOTE_MAX_CHARS, "note");
    card.tokensIn = capNum(safeGet(result, "tokensIn"), TEAM_BOARD_TOKENS_MAX) ?? card.tokensIn;
    card.tokensOut = capNum(safeGet(result, "tokensOut"), TEAM_BOARD_TOKENS_MAX) ?? card.tokensOut;
    const estimated = safeGet(result, "tokensEstimated");
    if (typeof estimated === "boolean") card.tokensEstimated = estimated;
    card.lane = capId(safeGet(result, "lane")) ?? card.lane;
    card.updatedAt = now();
    this.flush();
  }

  failCard(agent: string, error: string): void {
    const card = this.latest(agent);
    if (!card) return;
    card.status = "failed";
    card.note = safeText(error, "unknown error").slice(0, 300);
    card.updatedAt = now();
    this.flush();
  }

  private latest(agent: string): BoardCard | undefined {
    const safeAgent = capId(agent);
    if (!safeAgent) return undefined;
    return [...this.data.cards].reverse().find((c) => !!c && typeof c === "object" && c.agent === safeAgent && c.status === "running");
  }

  finish(status: TeamBoardData["status"], note = ""): void {
    if (typeof status !== "string" || !BOARD_STATUSES.has(status)) {
      throw new UsageError(`invalid board status '${safeText(status, "").slice(0, 80)}' (fix: active, completed, partial, or failed)`);
    }
    this.data.status = status;
    const safeNote = typeof note === "string" ? note.slice(0, TEAM_BOARD_NOTE_MAX_CHARS) : "";
    this.logMission(`mission ${status}${safeNote ? ` \u00b7 ${safeNote}` : ""}`);
    this.flush();
  }

  /** Append with over-cap tail compaction (see caps above). */
  private appendBounded(file: string, line: string, compactBytes: number, tailBytes: number): void {
    const path = join(this.dir, file);
    try {
      if (statSync(path).size > compactBytes) {
        const tail = readTextFileTail(path, tailBytes);
        if (tail.ok) {
          const kept = tail.text && !tail.text.endsWith("\n") ? tail.text + "\n" : tail.text;
          const tmp = `${path}.tmp-${process.pid}`;
          try { writeFileSync(tmp, kept + line, "utf-8"); renameSync(tmp, path); }
          catch (e) { try { unlinkSync(tmp); } catch { /* best effort */ } throw e; }
          return;
        }
      }
    } catch { /* compaction is housekeeping; plain append below */ }
    appendFileSync(path, line);
  }

  logMission(line: string): void {
    mkdirSync(this.dir, { recursive: true });
    const safeLine = safeText(line, "").replace(/[\r\n]+/g, " ").slice(0, TEAM_BOARD_NOTE_MAX_CHARS);
    this.appendBounded("mission.log", `${now()} ${safeLine}\n`, TEAM_MISSION_LOG_COMPACT_BYTES, TEAM_MISSION_LOG_TAIL_BYTES);
  }

  postMail(from: string, to: string, text: string): void {
    mkdirSync(this.dir, { recursive: true });
    const msg: MailMessage = {
      ts: now(),
      from: capId(from) ?? "unknown",
      to: capId(to) ?? "unknown",
      text: typeof text === "string" ? text.slice(0, 4000) : "",
    };
    this.appendBounded("mailbox.jsonl", `${JSON.stringify(msg)}\n`, TEAM_MAILBOX_COMPACT_BYTES, TEAM_MAILBOX_TAIL_BYTES);
  }

  readMail(to?: string, limit = 50): MailMessage[] {
    const path = join(this.dir, "mailbox.jsonl");
    // W1-m: append-only log — read the newest tail only (parity with
    // the routing journal), never the whole history into memory.
    const tail = readTextFileTail(path, TEAM_MAILBOX_TAIL_BYTES);
    if (!tail.ok) return [];
    const lines = tail.text.split("\n").filter(Boolean).slice(-TEAM_MAIL_LINES_MAX);
    const all: MailMessage[] = [];
    for (const l of lines) {
      let m: unknown;
      try { m = JSON.parse(l); } catch { continue; }
      if (!m || typeof m !== "object") continue;
      const rec = m as Record<string, unknown>;
      if (typeof rec.ts !== "string" || typeof rec.from !== "string" || typeof rec.to !== "string" || typeof rec.text !== "string") continue;
      all.push({
        ts: rec.ts.slice(0, TEAM_BOARD_ID_MAX_CHARS),
        from: rec.from.slice(0, TEAM_BOARD_ID_MAX_CHARS),
        to: rec.to.slice(0, TEAM_BOARD_ID_MAX_CHARS),
        text: rec.text.slice(0, 4000),
      });
    }
    const safeLimit = typeof limit === "number" && Number.isFinite(limit)
      ? Math.max(0, Math.min(TEAM_MAIL_LIMIT_MAX, Math.floor(limit))) : 50;
    if (safeLimit === 0) return [];
    const safeTo = typeof to === "string" && to ? to.slice(0, TEAM_BOARD_ID_MAX_CHARS) : undefined;
    return (safeTo ? all.filter((m) => m.to === safeTo || m.to === "*") : all).slice(-safeLimit);
  }

  /** Cards worth re-running on resume. */
  pendingCards(): BoardCard[] {
    return this.data.cards.filter((c) => !!c && typeof c === "object" && (c.status === "pending" || c.status === "failed" || c.status === "running"));
  }
}

export function listTeamBoards(rootOverride?: string, scanMax: number = TEAM_BOARDS_DIR_SCAN_MAX): Array<{ name: string; status: string; mission: string; cards: number; updatedAt: string }> {
  const root = teamsRoot(rootOverride);
  if (!existsSync(root)) return [];
  // Invalid cap fails closed (bounded-dir contract): NaN/Infinity/
  // negative scan nothing and refuse by name, never unbounded.
  const safeScanMax = typeof scanMax === "number" && Number.isFinite(scanMax)
    ? Math.max(0, Math.min(TEAM_BOARDS_DIR_SCAN_MAX, Math.floor(scanMax))) : 0;
  return readDirEntriesOrRefuse(root, safeScanMax, () => new TeamBoardsDirTooLargeError(root, safeScanMax))
    .filter((d) => d.isDirectory())
    .map((d) => {
      try {
        const bounded = readJsonFileBounded(join(root, d.name, "board.json"), TEAM_BOARD_MAX_BYTES);
        if (!bounded.ok) throw new Error(bounded.reason);
        const b = bounded.value as TeamBoardData;
        return {
          name: d.name.slice(0, TEAM_BOARD_ID_MAX_CHARS),
          status: capId(b.status) ?? "unknown",
          mission: typeof b.mission === "string" ? capStored(b.mission, 2_048, "mission") : "",
          cards: Array.isArray(b.cards) ? b.cards.length : 0,
          updatedAt: capId(b.updatedAt) ?? "",
        };
      } catch {
        return { name: d.name, status: "unknown", mission: "", cards: 0, updatedAt: "" };
      }
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** W1-m render bounds (PROVISIONAL, 2026-12-21): name/mission/
 * agent/model rendered whole from an 8 MiB-capped board file —
 * hostile board rendered 10,601,948 chars. Identifier cap 512 /
 * prose cap 2,048 / row cap 1,000 mirror prior render caps;
 * truncation/omission named, normal boards byte-identical,
 * already-marked cells un-re-truncated. Note was already capped. */
export const BOARD_RENDER_ID_MAX_CHARS = 512;
export const BOARD_RENDER_MISSION_MAX_CHARS = 2_048;
export const BOARD_RENDER_ROWS_MAX = 1_000;
const BOARD_RENDER_TRUNCATED_RE = /… \[(?:name|status|mission|agent|model|updatedAt) truncated in board render: \d+ chars exceeds the \d+-char cap\]$/;
function boundBoardRenderCell(text: string, cap: number, label: string): string {
  if (typeof text !== "string") return String(text ?? "");
  if (text.length <= cap || BOARD_RENDER_TRUNCATED_RE.test(text)) return text;
  return `${text.slice(0, cap)}… [${label} truncated in board render: ${text.length} chars exceeds the ${cap}-char cap]`;
}

/** Pure renderer for /board, `ra team status`, and the TUI overlay. */
export function formatBoard(board: TeamBoardData, mailCount = 0): string {
  const icon: Record<CardStatus, string> = { pending: "·", running: "◐", completed: "✓", failed: "✗", cancelled: "–" };
  const rawCards = safeGet(board, "cards");
  const cards = (Array.isArray(rawCards) ? rawCards : []) as BoardCard[];
  const name = safeGet(board, "name"); const status = safeGet(board, "status");
  const mission = safeGet(board, "mission"); const updatedAt = safeGet(board, "updatedAt");
  const safeMail = typeof mailCount === "number" && Number.isFinite(mailCount) && mailCount > 0 ? Math.floor(mailCount) : 0;
  const lines = [
    `BOARD ${boundBoardRenderCell(name as string, BOARD_RENDER_ID_MAX_CHARS, "name")} · ${boundBoardRenderCell(status as string, BOARD_RENDER_ID_MAX_CHARS, "status")} · ${cards.length} cards${safeMail ? ` · ${safeMail} mail` : ""}`,
    typeof mission === "string" && mission ? `mission: ${boundBoardRenderCell(mission, BOARD_RENDER_MISSION_MAX_CHARS, "mission")}` : "",
    "",
  ];
  const shown = cards.slice(0, BOARD_RENDER_ROWS_MAX);
  for (const raw of shown) {
    const c = (raw && typeof raw === "object" ? raw : {}) as BoardCard;
    const layer = capNum(safeGet(c, "layer"), TEAM_BOARD_LAYER_MAX);
    const model = safeGet(c, "model"); const ms = safeGet(c, "ms");
    const agent = safeGet(c, "agent"); const cardStatus = safeGet(c, "status"); const note = safeGet(c, "note");
    const meta = [layer ? `L${layer}` : "", typeof model === "string" && model ? boundBoardRenderCell(model, BOARD_RENDER_ID_MAX_CHARS, "model") : "", typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? `${(Math.min(ms, TEAM_BOARD_MS_MAX) / 1000).toFixed(1)}s` : ""].filter(Boolean).join(" · ");
    lines.push(`  ${icon[cardStatus as CardStatus] ?? "·"} ${boundBoardRenderCell(agent as string, BOARD_RENDER_ID_MAX_CHARS, "agent")}${meta ? ` [${meta}]` : ""}`);
    if (typeof note === "string" && note) lines.push(`      ${note.split("\n")[0].slice(0, 100)}`);
  }
  if (!cards.length) lines.push("  (no cards)");
  if (cards.length > shown.length) lines.push(`  Showing ${shown.length} of ${cards.length} cards (${cards.length - shown.length} more omitted in board render: exceeds the ${BOARD_RENDER_ROWS_MAX}-row cap).`);
  lines.push("", `updated ${boundBoardRenderCell(updatedAt as string, BOARD_RENDER_ID_MAX_CHARS, "updatedAt")}`);
  return lines.filter((l) => l !== undefined).join("\n");
}
