// W1-m: teams/board entry null/hostile bounds.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  TeamBoard, loadBoardData, listTeamBoards, formatBoard,
  TEAM_BOARD_CARDS_MAX, TEAM_BOARD_ID_MAX_CHARS, TEAM_BOARD_MISSION_MAX_CHARS,
  TEAM_BOARD_NOTE_MAX_CHARS, TEAM_MAIL_LIMIT_MAX,
} from "../src/teams/board.ts";
import { UsageError } from "../src/exit-codes.ts";

const junk = [null, undefined, 123, {}, [], true] as never[];
function dir(): string { return mkdtempSync(join(tmpdir(), "ra-tb-entry-")); }

describe("teams/board entry bounds", () => {
  test("ctor/load/list junk refuses by name, never cwd-relative; valid unchanged", () => {
    const d = dir();
    try {
      for (const j of junk) {
        expect(() => new TeamBoard(j, d)).toThrow(UsageError);
        expect(() => new TeamBoard("ok", j === undefined ? (123 as never) : j)).toThrow(UsageError);
      }
      expect(() => new TeamBoard("ok", "")).toThrow(UsageError);
      expect(() => new TeamBoard("x".repeat(100_000), d)).toThrow(/invalid team name/);
      try { new TeamBoard("x".repeat(100_000), d); } catch (e) { expect(String((e as Error).message).length).toBeLessThan(300); }
      expect(existsSync(join(process.cwd(), "ok"))).toBe(false);
      for (const j of junk) expect(() => loadBoardData(j, "x")).toThrow(UsageError);
      expect(() => loadBoardData("", "x")).toThrow(UsageError);
      expect(loadBoardData(join(d, "missing.json"), null as never).name).toBe("team");
      for (const j of [null, 123, {}, [], true, ""] as never[]) expect(() => listTeamBoards(j)).toThrow(UsageError);
      const b = new TeamBoard("crew", d);
      expect(b.board.name).toBe("crew");
      expect(listTeamBoards(d).map((r) => r.name)).toEqual(["crew"]);
      // Hostile scanMax fails closed by name (bounded-dir contract).
      expect(() => listTeamBoards(d, NaN)).toThrow(/more than 0 entries/);
      expect(() => listTeamBoards(d, Infinity)).toThrow(/more than 0 entries/);
      expect(listTeamBoards(d, 1e9)).toHaveLength(1);
      expect(() => listTeamBoards(d, -5)).toThrow(/more than 0 entries/); // fail-closed
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("begin/addCard junk + huge capped; card cap refuses new, restart still works", () => {
    const d = dir();
    try {
      const b = new TeamBoard("crew", d);
      for (const j of junk) expect(() => b.begin(j)).toThrow(UsageError);
      b.begin("m".repeat(5_000_000), "n".repeat(100_000));
      expect(b.board.mission.length).toBeLessThanOrEqual(TEAM_BOARD_MISSION_MAX_CHARS + 120);
      expect(b.board.mission).toContain("truncated in team board");
      for (const j of junk) expect(() => b.addCard(j, "t")).toThrow(UsageError);
      expect(() => b.addCard("", "t")).toThrow(UsageError);
      const c = b.addCard("a".repeat(1_000_000), null as never, 42 as never, NaN);
      expect(c.agent.length).toBe(TEAM_BOARD_ID_MAX_CHARS);
      expect(c.task).toBe("");
      expect(c.model).toBeUndefined();
      expect(c.layer).toBeUndefined();
      const c2 = b.addCard("scout", "t".repeat(1_000_000), "m".repeat(100_000), 1e308);
      expect(c2.task.length).toBeLessThanOrEqual(8_192 + 120);
      expect(c2.model!.length).toBe(TEAM_BOARD_ID_MAX_CHARS);
      expect(c2.layer).toBeLessThanOrEqual(10_000);
      // Preload a full board: new agent refused by name, existing restart ok.
      const full = join(d, "full"); mkdirSync(full, { recursive: true });
      writeFileSync(join(full, "board.json"), JSON.stringify({
        name: "full", mission: "", status: "active", createdAt: "c", updatedAt: "u",
        cards: Array.from({ length: TEAM_BOARD_CARDS_MAX }, (_, i) => ({ agent: `a${i}`, task: "t", status: "pending", updatedAt: "u" })),
      }));
      const fb = new TeamBoard("full", d);
      expect(fb.board.cards).toHaveLength(TEAM_BOARD_CARDS_MAX);
      expect(() => fb.addCard("newcomer", "t")).toThrow(/card cap/);
      expect(fb.addCard("a0", "t").status).toBe("running");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("complete/fail/finish/log/mail junk, getters, huge sanitised", () => {
    const d = dir();
    try {
      const b = new TeamBoard("crew", d);
      b.addCard("x", "t");
      b.completeCard("x", null as never);
      expect(b.board.cards[0].status).toBe("completed");
      b.addCard("y", "t");
      b.completeCard("y", { get note() { throw new Error("boom"); }, ms: -5, tokensIn: 1e308, lane: "l".repeat(100_000), model: 42 } as never);
      const y = b.board.cards.find((c) => c.agent === "y")!;
      expect(y.status).toBe("completed");
      expect(y.note).toBeUndefined();
      expect(y.ms).toBeUndefined();
      expect(y.tokensIn).toBeLessThanOrEqual(1e12);
      expect(y.lane!.length).toBe(TEAM_BOARD_ID_MAX_CHARS);
      b.addCard("z", "t");
      b.completeCard("z", { note: "n".repeat(3_000_000), ms: 1500 });
      expect(b.board.cards.find((c) => c.agent === "z")!.note!.length).toBeLessThanOrEqual(TEAM_BOARD_NOTE_MAX_CHARS + 120);
      b.addCard("f", "t");
      b.failCard("f", null as never);
      expect(b.board.cards.find((c) => c.agent === "f")!.status).toBe("failed");
      expect(() => b.finish("evil" as never)).toThrow(UsageError);
      expect(b.board.status).toBe("active");
      b.logMission(("x".repeat(2_000_000) + "\nFORGED") as never);
      const log = readFileSync(join(b.dir, "mission.log"), "utf8");
      expect(log).not.toContain("\nFORGED");
      expect(Math.max(...log.split("\n").map((l) => l.length))).toBeLessThan(2_200);
      b.postMail(null as never, undefined as never, null as never);
      b.postMail("f".repeat(1_000_000), "b", "hi");
      const mail = b.readMail();
      expect(mail[0].from).toBe("unknown");
      expect(mail[1].from.length).toBe(TEAM_BOARD_ID_MAX_CHARS);
      expect(mail[1].text).toBe("hi");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("readMail limit clamps; hostile mailbox entries capped", () => {
    const d = dir();
    try {
      const b = new TeamBoard("crew", d);
      for (let i = 0; i < 200; i++) b.postMail("a", "b", `m${i}`);
      expect(b.readMail(undefined, NaN)).toHaveLength(50);
      expect(b.readMail(undefined, -5)).toHaveLength(0);
      expect(b.readMail(undefined, 0)).toHaveLength(0);
      expect(b.readMail(undefined, 1e9).length).toBeLessThanOrEqual(TEAM_MAIL_LIMIT_MAX);
      expect(b.readMail("b", 3).map((m) => m.text)).toEqual(["m197", "m198", "m199"]);
      expect(b.readMail(123 as never, 3)).toHaveLength(3);
      // Hostile lines already on disk: fields capped on read.
      writeFileSync(join(b.dir, "mailbox.jsonl"),
        JSON.stringify({ ts: "t".repeat(100_000), from: "f".repeat(100_000), to: "b", text: "x".repeat(100_000) }) + "\n" +
        "null\n42\n" + JSON.stringify({ ts: "t", from: "a", to: "b", text: "ok" }) + "\n");
      const mail = b.readMail();
      expect(mail).toHaveLength(2);
      expect(mail[0].from.length).toBe(TEAM_BOARD_ID_MAX_CHARS);
      expect(mail[0].text.length).toBe(4_000);
      expect(mail[1].text).toBe("ok");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("hostile board file: fields/cards/numbers capped on load and list", () => {
    const d = dir();
    try {
      const h = join(d, "hostile"); mkdirSync(h, { recursive: true });
      writeFileSync(join(h, "board.json"), JSON.stringify({
        name: "h".repeat(10_000), mission: "M".repeat(500_000), status: "active",
        createdAt: "c".repeat(10_000), updatedAt: "u".repeat(10_000),
        cards: Array.from({ length: 5_000 }, (_, i) => ({
          agent: `a${i}`, task: "T".repeat(100), status: "pending", updatedAt: "u",
          note: "N".repeat(100), ms: -5, tokensIn: 1e308, layer: 1e308, lane: "l".repeat(1_000),
        })),
      }));
      const x = loadBoardData(join(h, "board.json"), "hostile");
      expect(x.name.length).toBe(TEAM_BOARD_ID_MAX_CHARS);
      expect(x.mission.length).toBeLessThanOrEqual(TEAM_BOARD_MISSION_MAX_CHARS + 120);
      expect(x.createdAt.length).toBe(TEAM_BOARD_ID_MAX_CHARS);
      expect(x.cards.length).toBe(TEAM_BOARD_CARDS_MAX);
      expect(x.cards[0].ms).toBeUndefined();
      expect(x.cards[0].tokensIn).toBeLessThanOrEqual(1e12);
      expect(x.cards[0].layer).toBeLessThanOrEqual(10_000);
      expect(x.cards[0].lane!.length).toBe(TEAM_BOARD_ID_MAX_CHARS);
      const row = listTeamBoards(d).find((r) => r.name === "hostile")!;
      expect(row.mission.length).toBeLessThanOrEqual(2_048 + 120);
      expect(row.updatedAt.length).toBe(TEAM_BOARD_ID_MAX_CHARS);
      expect(row.cards).toBe(5_000);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("formatBoard/pendingCards/flush survive null, getters, external mutation", () => {
    const d = dir();
    try {
      expect(formatBoard(null as never)).toContain("BOARD");
      expect(formatBoard({ get name() { throw new Error("boom"); } } as never)).toContain("BOARD");
      const out = formatBoard({ name: "n", mission: "", status: "active", createdAt: "", updatedAt: "u",
        cards: [null, { agent: "a", task: "t", status: "pending", updatedAt: "", layer: "x", ms: 1e308 }] } as never, NaN);
      expect(out).toContain("2 cards");
      const b = new TeamBoard("crew", d);
      b.addCard("x", "t");
      (b.board.cards as unknown[]).push(null, 42);
      expect(b.pendingCards().map((c) => c.agent)).toEqual(["x"]);
      (b.board.cards as unknown[]).splice(1);
      const before = statSync(join(b.dir, "board.json")).size;
      (b.board as { mission: string }).mission = "x".repeat(9_000_000);
      expect(() => b.finish("completed")).toThrow(/read cap|too large/);
      expect(statSync(join(b.dir, "board.json")).size).toBe(before);
      (b.board as { mission: string }).mission = "";
      (b.board as Record<string, unknown>).self = b.board;
      expect(() => b.finish("completed")).toThrow(/serialis|serializ/);
      delete (b.board as Record<string, unknown>).self;
      b.finish("completed");
      expect(b.board.status).toBe("completed");
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("cyclic/hostile flush refuses fast, file untouched; normal format unchanged", () => {
    const d = dir();
    try {
      const b = new TeamBoard("crew", d);
      b.addCard("x", "t");
      const p = join(b.dir, "board.json");
      const before = readFileSync(p, "utf8");
      // Normal boards keep the exact 2-space pretty format.
      expect(before).toBe(JSON.stringify(JSON.parse(before), null, 2));
      expect(before).toContain('\n  "name": "crew"');
      // Cyclic external mutation: indented stringify stalls seconds in
      // Bun before throwing; flush must refuse in well under that.
      (b.board as Record<string, unknown>).self = b.board;
      const t0 = performance.now();
      expect(() => b.finish("completed")).toThrow(/serialis/);
      expect(performance.now() - t0).toBeLessThan(2_000);
      expect(readFileSync(p, "utf8")).toBe(before);
      delete (b.board as Record<string, unknown>).self;
      // Hostile toJSON that turns cyclic on a second call must not stall
      // or corrupt: it runs once, against the compact pass only.
      let calls = 0;
      (b.board as Record<string, unknown>).toJSON = () => {
        calls++;
        if (calls > 1) { const o: Record<string, unknown> = {}; o.self = o; return o; }
        return { name: "crew", mission: "", status: "active", createdAt: "c", updatedAt: "u", cards: [] };
      };
      const t1 = performance.now();
      b.finish("completed");
      expect(performance.now() - t1).toBeLessThan(2_000);
      expect(calls).toBe(1);
      expect(JSON.parse(readFileSync(p, "utf8")).name).toBe("crew");
      delete (b.board as Record<string, unknown>).toJSON;
      // toJSON returning undefined refuses by name, file untouched.
      const mid = readFileSync(p, "utf8");
      (b.board as Record<string, unknown>).toJSON = () => undefined;
      expect(() => b.finish("completed")).toThrow(/serialis/);
      expect(readFileSync(p, "utf8")).toBe(mid);
      delete (b.board as Record<string, unknown>).toJSON;
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
