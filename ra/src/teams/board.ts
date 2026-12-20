// teams/board.ts — persistent mixture/team state (ra.76, Cline-inspired).
// ~/.ra/teams/<name>/
//   board.json     — task cards with status/model/ms/note (resumable)
//   mailbox.jsonl  — coordinator ⇄ specialist messages (append-only)
//   mission.log    — human-readable activity log (append-only)

import { existsSync, mkdirSync, writeFileSync, appendFileSync, renameSync } from "node:fs";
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

const teamsRoot = (override?: string): string => override ?? join(homedir(), ".ra", "teams");

const now = (): string => new Date().toISOString();

const CARD_STATUSES = new Set(["pending", "running", "completed", "failed", "cancelled"]);
const BOARD_STATUSES = new Set(["active", "completed", "partial", "failed"]);

/**
 * Load a board file tolerantly (W2): a truncated board.json is
 * backed up (never silently wiped), warned by name, and replaced
 * with a fresh board; malformed cards are dropped, not crashed on.
 */
export function loadBoardData(path: string, name: string): TeamBoardData {
  const fresh = (): TeamBoardData => ({ name, mission: "", status: "active", createdAt: now(), updatedAt: now(), cards: [] });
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
        if (!c || typeof c !== "object") continue;
        const card = c as Record<string, unknown>;
        if (typeof card.agent !== "string" || typeof card.task !== "string" || typeof card.status !== "string" || !CARD_STATUSES.has(card.status)) continue;
        cards.push({
          agent: card.agent,
          task: card.task,
          status: card.status as CardStatus,
          updatedAt: typeof card.updatedAt === "string" ? card.updatedAt : now(),
          ...(typeof card.model === "string" ? { model: card.model } : {}),
          ...(typeof card.note === "string" ? { note: card.note } : {}),
          ...(typeof card.ms === "number" && Number.isFinite(card.ms) ? { ms: card.ms } : {}),
          ...(typeof card.layer === "number" && Number.isFinite(card.layer) ? { layer: card.layer } : {}),
          ...(typeof card.tokensIn === "number" && Number.isFinite(card.tokensIn) ? { tokensIn: card.tokensIn } : {}),
          ...(typeof card.tokensOut === "number" && Number.isFinite(card.tokensOut) ? { tokensOut: card.tokensOut } : {}),
          ...(card.tokensEstimated === true ? { tokensEstimated: true } : {}),
          ...(typeof card.lane === "string" ? { lane: card.lane } : {}),
        });
      }
    }
    return {
      name: typeof b.name === "string" && b.name ? b.name : name,
      mission: typeof b.mission === "string" ? b.mission : "",
      status: typeof b.status === "string" && BOARD_STATUSES.has(b.status) ? (b.status as TeamBoardData["status"]) : "active",
      createdAt: typeof b.createdAt === "string" ? b.createdAt : now(),
      updatedAt: typeof b.updatedAt === "string" ? b.updatedAt : now(),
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
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(name)) throw new UsageError(`invalid team name '${name}' (fix: 1-64 chars, starting alphanumeric, then letters/digits/-/_)`);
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
    mkdirSync(this.dir, { recursive: true });
    this.data.updatedAt = now();
    const p = join(this.dir, "board.json");
    const tmp = `${p}.tmp.${process.pid}`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, p);
  }

  /** Start (or restart) a mission; keeps completed cards for resume. */
  begin(mission: string, note = ""): void {
    this.data.mission = mission;
    this.data.status = "active";
    this.logMission(`mission start: ${mission}${note ? ` · ${note}` : ""}`);
    this.flush();
  }

  addCard(agent: string, task: string, model?: string, layer?: number): BoardCard {
    const existing = this.data.cards.find((c) => c.agent === agent && c.status !== "completed");
    if (existing) {
      existing.status = "running";
      existing.model = model ?? existing.model;
      existing.updatedAt = now();
      this.flush();
      return existing;
    }
    const card: BoardCard = { agent, task, model, layer, status: "running", updatedAt: now() };
    this.data.cards.push(card);
    this.flush();
    return card;
  }

  completeCard(agent: string, result: { model?: string; ms?: number; note?: string; tokensIn?: number; tokensOut?: number; tokensEstimated?: boolean; lane?: string }): void {
    const card = this.latest(agent);
    if (!card) return;
    card.status = "completed";
    card.model = result.model ?? card.model;
    card.ms = result.ms ?? card.ms;
    card.note = result.note ?? card.note;
    card.tokensIn = result.tokensIn ?? card.tokensIn;
    card.tokensOut = result.tokensOut ?? card.tokensOut;
    card.tokensEstimated = result.tokensEstimated ?? card.tokensEstimated;
    card.lane = result.lane ?? card.lane;
    card.updatedAt = now();
    this.flush();
  }

  failCard(agent: string, error: string): void {
    const card = this.latest(agent);
    if (!card) return;
    card.status = "failed";
    card.note = error.slice(0, 300);
    card.updatedAt = now();
    this.flush();
  }

  private latest(agent: string): BoardCard | undefined {
    return [...this.data.cards].reverse().find((c) => c.agent === agent && c.status === "running");
  }

  finish(status: TeamBoardData["status"], note = ""): void {
    this.data.status = status;
    this.logMission(`mission ${status}${note ? ` · ${note}` : ""}`);
    this.flush();
  }

  logMission(line: string): void {
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(join(this.dir, "mission.log"), `${now()} ${line}\n`);
  }

  postMail(from: string, to: string, text: string): void {
    mkdirSync(this.dir, { recursive: true });
    const msg: MailMessage = { ts: now(), from, to, text: text.slice(0, 4000) };
    appendFileSync(join(this.dir, "mailbox.jsonl"), `${JSON.stringify(msg)}\n`);
  }

  readMail(to?: string, limit = 50): MailMessage[] {
    const path = join(this.dir, "mailbox.jsonl");
    // W1-m: append-only log — read the newest tail only (parity with
    // the routing journal), never the whole history into memory.
    const tail = readTextFileTail(path, TEAM_MAILBOX_TAIL_BYTES);
    if (!tail.ok) return [];
    const all = tail.text.split("\n").filter(Boolean)
      .map((l) => { try { return JSON.parse(l) as MailMessage; } catch { return null; } })
      .filter((m): m is MailMessage => !!m && typeof m.ts === "string" && typeof m.from === "string" && typeof m.to === "string" && typeof m.text === "string");
    return (to ? all.filter((m) => m.to === to || m.to === "*") : all).slice(-limit);
  }

  /** Cards worth re-running on resume. */
  pendingCards(): BoardCard[] {
    return this.data.cards.filter((c) => c.status === "pending" || c.status === "failed" || c.status === "running");
  }
}

export function listTeamBoards(rootOverride?: string, scanMax: number = TEAM_BOARDS_DIR_SCAN_MAX): Array<{ name: string; status: string; mission: string; cards: number; updatedAt: string }> {
  const root = teamsRoot(rootOverride);
  if (!existsSync(root)) return [];
  return readDirEntriesOrRefuse(root, scanMax, () => new TeamBoardsDirTooLargeError(root, scanMax))
    .filter((d) => d.isDirectory())
    .map((d) => {
      try {
        const bounded = readJsonFileBounded(join(root, d.name, "board.json"), TEAM_BOARD_MAX_BYTES);
        if (!bounded.ok) throw new Error(bounded.reason);
        const b = bounded.value as TeamBoardData;
        return {
          name: d.name,
          status: typeof b.status === "string" ? b.status : "unknown",
          mission: typeof b.mission === "string" ? b.mission : "",
          cards: Array.isArray(b.cards) ? b.cards.length : 0,
          updatedAt: typeof b.updatedAt === "string" ? b.updatedAt : "",
        };
      } catch {
        return { name: d.name, status: "unknown", mission: "", cards: 0, updatedAt: "" };
      }
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Pure renderer for /board, `ra team status`, and the TUI overlay. */
export function formatBoard(board: TeamBoardData, mailCount = 0): string {
  const icon: Record<CardStatus, string> = { pending: "·", running: "◐", completed: "✓", failed: "✗", cancelled: "–" };
  const lines = [
    `BOARD ${board.name} · ${board.status} · ${board.cards.length} cards${mailCount ? ` · ${mailCount} mail` : ""}`,
    board.mission ? `mission: ${board.mission}` : "",
    "",
  ];
  for (const c of board.cards) {
    const meta = [c.layer ? `L${c.layer}` : "", c.model ?? "", c.ms ? `${(c.ms / 1000).toFixed(1)}s` : ""].filter(Boolean).join(" · ");
    lines.push(`  ${icon[c.status]} ${c.agent}${meta ? ` [${meta}]` : ""}`);
    if (c.note) lines.push(`      ${c.note.split("\n")[0].slice(0, 100)}`);
  }
  if (!board.cards.length) lines.push("  (no cards)");
  lines.push("", `updated ${board.updatedAt}`);
  return lines.filter((l) => l !== undefined).join("\n");
}
