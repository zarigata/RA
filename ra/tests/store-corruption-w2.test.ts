// tests/store-corruption-w2.test.ts — W2 reliability sweep: store
// corruption pins.
//
// Malformed/truncated/wrong-shape stores and read-only dirs must
// degrade BY NAME: back up or name the file, keep valid data, never
// crash, never silently wipe earned state. Each case failed on the
// pre-sweep code (unguarded JSON.parse, formatter crashes on
// wrong-shape records, NaN pacing math, raw ENOENT stacks).

import { describe, expect, test, afterAll } from "bun:test";
import { makeTmpTracker } from "./helpers/tmp-dirs.ts";
const tmpTracker = makeTmpTracker();
afterAll(() => tmpTracker.cleanup());
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSession, normalizeSession, formatReattach, exportSession } from "../src/server/session.ts";
import { sessionPath, loadRaConfig, ConfigError } from "../../anubis/src/config.ts";
import { isLastRunShape, normalizeLastRun, formatLastRun } from "../../anubis/src/last-run.ts";
import { loadUsageJson, sessionUsage, formatSessionUsage } from "../../anubis/src/cost.ts";
import { LaneLedger } from "../src/usage-lanes.ts";
import { ExperienceStore, ExperienceError, isExperienceRecordShape } from "../src/experience-store.ts";
import { loadBoardData, TeamBoard } from "../src/teams/board.ts";
import { loadEvalStatusStore } from "../src/bench/status.ts";
import { readProviderHealthRecords, latestProviderHealth } from "../src/provider-health.ts";
import { RoutingJournal, formatJournalRecord } from "../src/routing-journal.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");
const STACK_RE = /^\s+at\s+\S+.*:\d+:\d+/m;

function tmp(prefix: string): string {
  return tmpTracker.dir(prefix);
}

function runCli(home: string, cwd: string, ...argv: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf-8",
    timeout: 30_000,
    cwd,
    env: { ...process.env, HOME: home, FEVERDREAM_TOKEN: "" },
  });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
}

describe("session store corruption", () => {
  test("truncated session file: backed up, fresh session, no crash", () => {
    const cwd = tmp("ra-w2-sess-");
    const p = sessionPath(cwd);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, '{"id":"x","messages":[{"role":"user","content":"hel');
    const s = loadSession(cwd);
    expect(s.messages).toEqual([]);
    expect(s.cwd).toBe(cwd);
    const backups = readdirSync(join(p, "..")).filter((f) => f.includes(".corrupt-"));
    expect(backups.length).toBeGreaterThan(0);
    rmSync(p, { force: true });
  });

  test("wrong-shape session: malformed messages dropped, valid kept", () => {
    const s = normalizeSession(
      {
        id: 42,
        cwd: "/tmp/x",
        messages: [
          { role: "user", content: "keep me", ts: 5 },
          { role: "bogus", content: "drop" },
          { role: "assistant", content: 123 },
          "garbage",
          { role: "assistant", content: "keep too", ts: "NaN-ish" },
        ],
        created: "yesterday",
      },
      "/tmp/x",
    );
    expect(s).not.toBeNull();
    expect(s!.messages.map((m) => m.content)).toEqual(["keep me", "keep too"]);
    expect(s!.messages[1]!.ts).toBe(0);
    expect(formatReattach(s!)).toContain("keep too");
    expect(exportSession(s!)).toContain("keep me");
    expect(normalizeSession("nope", "/tmp/x")).toBeNull();
    expect(normalizeSession([1, 2], "/tmp/x")).toBeNull();
  });

  test("formatReattach on an empty session does not crash", () => {
    expect(formatReattach({ id: "x", cwd: "/tmp/x", messages: [], simpleMode: false, created: 1 })).toContain("0 messages");
  });
});

describe("last-run / history shape validation", () => {
  test("wrong-shape records are rejected, valid ones normalized", () => {
    expect(isLastRunShape({ task: 1, stages: [], models: [], filesWritten: [], at: 1 })).toBe(false);
    expect(isLastRunShape({ task: "t", stages: "x", models: [], filesWritten: [], at: 1 })).toBe(false);
    expect(isLastRunShape({ task: "t", stages: [], models: [], filesWritten: [], at: 1e20 })).toBe(false); // Date-unsafe
    expect(isLastRunShape(null)).toBe(false);
    const good = { task: "t", stages: ["thoth"], models: ["m"], filesWritten: ["a.ts"], at: 1700000000000, timings: [{ stage: "thoth", model: "m", host: "local", ms: 5 }, { bogus: true }], ms: "fast" };
    expect(isLastRunShape(good)).toBe(true);
    const norm = normalizeLastRun(good as never);
    expect(norm.timings).toHaveLength(1);
    expect(norm.ms).toBeUndefined();
    expect(formatLastRun(norm)).toContain("task: t");
  });

  test("CLI: corrupt last-run + history degrade by name, exit codes hold", () => {
    const home = tmp("ra-w2-home-");
    const cwd = tmp("ra-w2-cwd-");
    mkdirSync(join(home, ".ra"), { recursive: true });
    writeFileSync(join(home, ".ra", "last-run.json"), '{"task": 42, "stages": "nope"}');
    writeFileSync(join(home, ".ra", "history.jsonl"), '{"task":42}\nnot json\n{"task":"ok","stages":[],"models":[],"filesWritten":[],"at":1700000000000}\n');
    const last = runCli(home, cwd, "last");
    expect(last.code).toBe(1); // not-found state, not a crash
    expect(last.out).not.toMatch(STACK_RE);
    const history = runCli(home, cwd, "history");
    expect(history.code).toBe(0);
    expect(history.out).toContain("ok");
    expect(history.out).not.toMatch(STACK_RE);
    const status = runCli(home, cwd, "status");
    expect(status.code).toBe(0);
    expect(status.out).not.toMatch(STACK_RE);
  });
});

describe("cost + lane ledgers", () => {
  test("usage entries with wrong-typed counters normalize to numbers", () => {
    const dir = tmp("ra-w2-cost-");
    const p = join(dir, "usage.json");
    writeFileSync(p, JSON.stringify({ "m1": { inputTokens: "500", outputTokens: null }, "m2": { inputTokens: 10, outputTokens: 5, profile: "p" }, "m3": "junk" }));
    const usage = loadUsageJson(p);
    expect(usage["m1"]).toEqual({ model: "m1", inputTokens: 0, outputTokens: 0 });
    expect(usage["m2"]!.inputTokens).toBe(10);
    expect(usage["m3"]!.inputTokens).toBe(0);
  });

  test("sessionUsage survives wrong-shape stores", () => {
    const rows = sessionUsage({ s1: null, s2: { m: { model: "m", inputTokens: "x", outputTokens: 3 } } } as never);
    expect(rows).toHaveLength(1);
    expect(formatSessionUsage(rows)).toContain("TOTAL");
  });

  test("CLI: corrupt session-usage degrades, cost --session exits 0", () => {
    const home = tmp("ra-w2-home-");
    const cwd = tmp("ra-w2-cwd-");
    mkdirSync(join(home, ".ra"), { recursive: true });
    writeFileSync(join(home, ".ra", "session-usage.json"), '{"s1": null, "s2": {"m": {"inputTokens": "x"}}}');
    const r = runCli(home, cwd, "cost", "--session");
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(STACK_RE);
    expect(r.out).not.toContain("NaN");
  });

  test("lane ledger: malformed window resets by name, other lanes preserved", () => {
    const dir = tmp("ra-w2-lanes-");
    const p = join(dir, "usage-lanes.json");
    const now = 1700000000000;
    writeFileSync(p, JSON.stringify({
      version: 1,
      lanes: {
        leverage: { windowStart: now, tokensIn: "lots", tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0, requests: 0, updatedAt: now },
        volume: { windowStart: now, tokensIn: 100, tokensOut: 50, estimatedTokensIn: 0, estimatedTokensOut: 0, requests: 2, updatedAt: now },
        local: { windowStart: now, tokensIn: 0, tokensOut: 0, estimatedTokensIn: 0, estimatedTokensOut: 0, requests: 0, updatedAt: now },
      },
    }));
    const ledger = new LaneLedger(p, undefined, () => now);
    expect(ledger.state("leverage", now).usedTokens).toBe(0); // reset
    expect(ledger.state("volume", now).usedTokens).toBe(150); // preserved
    expect(Number.isFinite(ledger.state("leverage", now).fraction)).toBe(true);
  });

  test("lane ledger: truncated file backs up and starts fresh", () => {
    const dir = tmp("ra-w2-lanes-");
    const p = join(dir, "usage-lanes.json");
    writeFileSync(p, '{"version":1,"lanes":{"lever');
    const ledger = new LaneLedger(p);
    expect(ledger.state("local").usedTokens).toBe(0);
    expect(readdirSync(dir).some((f) => f.includes(".corrupt-"))).toBe(true);
  });
});

describe("experience store corruption", () => {
  const validRecord = {
    id: "exp-1", version: 1, memoryClass: "verified-solution", problemCategory: "parser",
    description: "d", technology: [], rootCause: "r", failedStrategies: [], successfulStrategy: "s",
    verifiedSolution: "v", testProcedure: "t", constraints: [], modelUsed: "m",
    timestamp: "2026-12-08T00:00:00.000Z", evidenceRefs: ["test:1"], confidence: 0.9,
    projectScope: "ra", reusability: "global",
    provenance: { source: "test", taskSummary: "t", model: "m" },
    reinforcements: 0, contradictions: [], status: "active",
  };

  test("malformed record lines are skipped + counted; valid records load", () => {
    const dir = tmp("ra-w2-exp-");
    const p = join(dir, "experience.jsonl");
    writeFileSync(p, [
      JSON.stringify({ type: "record", record: validRecord }),
      JSON.stringify({ type: "record", record: { version: 1 } }), // missing everything
      JSON.stringify({ type: "record", record: { ...validRecord, id: "exp-2", confidence: "high" } }),
      '{"type":"record","record":{"version":1,"id":"exp-3"', // truncated
      JSON.stringify({ type: "mystery", id: "exp-1" }),
      JSON.stringify({ type: "reinforce", id: "exp-1", at: "2026-12-08T01:00:00.000Z" }),
    ].join("\n") + "\n");
    const store = new ExperienceStore(p);
    const records = store.load();
    expect(records.map((r) => r.id)).toEqual(["exp-1"]);
    expect(records[0]!.reinforcements).toBe(1);
    expect(store.skippedLines).toBe(4);
    expect(isExperienceRecordShape(validRecord)).toBe(true);
    expect(isExperienceRecordShape({ version: 1 })).toBe(false);
  });

  test("write to an unwritable path fails by name (ExperienceError)", () => {
    const dir = tmp("ra-w2-exp-");
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "file, not a dir");
    const store = new ExperienceStore(join(blocker, "experience.jsonl"));
    expect(() =>
      store.recordVerified({
        problemCategory: "p", description: "d", rootCause: "r", successfulStrategy: "s",
        verifiedSolution: "v", testProcedure: "t", modelUsed: "m", evidenceRefs: ["e"],
        verification: { testsPassed: true, method: "test", detail: "ok" },
        provenance: { source: "test", taskSummary: "t", model: "m" },
      }),
    ).toThrow(ExperienceError);
  });
});

describe("config corruption", () => {
  test("BOM-prefixed ra.json loads (Windows editors write BOMs)", () => {
    const dir = tmp("ra-w2-cfg-");
    writeFileSync(join(dir, "ra.json"), "\uFEFF" + JSON.stringify({ model: "m", small_model: "s" }));
    expect(loadRaConfig(dir).model).toBe("m");
  });

  test("ra.json as a directory: named unreadable ConfigError, exit-3 class", () => {
    const dir = tmp("ra-w2-cfg-");
    mkdirSync(join(dir, "ra.json"));
    expect(() => loadRaConfig(dir)).toThrow(ConfigError);
    expect(() => loadRaConfig(dir)).toThrow(/unreadable/);
  });

  test("CLI: malformed ra.json → status exits 3 with one clean line", () => {
    const home = tmp("ra-w2-home-");
    const cwd = tmp("ra-w2-cwd-");
    const cfgDir = tmp("ra-w2-cfg-");
    writeFileSync(join(cfgDir, "ra.json"), "{not json");
    const r = spawnSync(process.execPath, [CLI, "status"], {
      encoding: "utf-8", timeout: 30_000, cwd,
      env: { ...process.env, HOME: home, RA_CONFIG: join(cfgDir, "ra.json") },
    });
    expect(r.status).toBe(3);
    expect(`${r.stdout}\n${r.stderr}`).toContain("FeverBug configuration invalid");
    expect(`${r.stdout}\n${r.stderr}`).not.toMatch(STACK_RE);
  });
});

describe("team board / eval status / health / journal corruption", () => {
  test("truncated board.json: backed up, fresh board, cards normalized", () => {
    const dir = tmp("ra-w2-board-");
    const p = join(dir, "board.json");
    writeFileSync(p, '{"name":"t","cards":[{"agent":"a"');
    const data = loadBoardData(p, "t");
    expect(data.cards).toEqual([]);
    expect(readdirSync(dir).some((f) => f.includes(".corrupt-"))).toBe(true);

    writeFileSync(p, JSON.stringify({
      name: "t", mission: "m", status: "bogus", createdAt: "x", updatedAt: "y",
      cards: [
        { agent: "a", task: "do", status: "pending", updatedAt: "z" },
        { agent: "b", task: "bad", status: "exploded" },
        "junk",
      ],
    }));
    const data2 = loadBoardData(p, "t");
    expect(data2.status).toBe("active");
    expect(data2.cards.map((c) => c.agent)).toEqual(["a"]);
    const board = new TeamBoard("w2team", dir);
    expect(board.pendingCards()).toHaveLength(0);
  });

  test("corrupt eval-status store: named config error, never a raw SyntaxError", () => {
    const dir = tmp("ra-w2-status-");
    const p = join(dir, "eval-status.json");
    writeFileSync(p, "{tuned:");
    expect(() => loadEvalStatusStore(p)).toThrow(/FeverBug configuration invalid/);
    expect(() => loadEvalStatusStore(p)).toThrow(/re-earn tuned labels/);
    writeFileSync(p, JSON.stringify({ version: 2, tuned: {} }));
    expect(() => loadEvalStatusStore(p)).toThrow(/unsupported shape/);
    expect(loadEvalStatusStore(join(dir, "missing.json"))).toEqual({ version: 1, tuned: {} });
  });

  test("provider health: malformed records skipped, latest never crashes", () => {
    const dir = tmp("ra-w2-health-");
    const p = join(dir, "provider-health.jsonl");
    writeFileSync(p, [
      JSON.stringify({ provider: "feverdream", model: "m1", ok: true, at: "2026-12-08T00:00:00.000Z" }),
      JSON.stringify({ ok: true, at: "2026-12-08T00:00:00.000Z" }), // no provider
      JSON.stringify({ provider: "x", at: "not-a-date" }),
      "garbage",
    ].join("\n") + "\n");
    expect(readProviderHealthRecords(p)).toHaveLength(1);
    const latest = latestProviderHealth(p, { now: Date.parse("2026-12-08T01:00:00.000Z") });
    expect(latest).toHaveLength(1);
    expect(latest[0]!.provider).toBe("feverdream");
  });

  test("routing journal: wrong-shape records skipped; formatter never throws", () => {
    const dir = tmp("ra-w2-journal-");
    const p = join(dir, "routing-journal.jsonl");
    const journal = new RoutingJournal(p);
    writeFileSync(p, [
      JSON.stringify({ id: "rj-1", at: "2026-12-08T00:00:00.000Z", kind: "route", taskSummary: "t", level: "horus", model: "m", reason: "r", candidates: [{ model: "m", level: "horus", score: "high" }], memory: { experienceId: "e", score: "x", applied: true }, tribunal: { verdict: "pass", builderModel: "b", roles: [{ role: "qa", status: "pass", findings: "oops" }] } }),
      JSON.stringify({ id: "rj-2", kind: "route" }), // incomplete
      JSON.stringify({ id: "rj-3", at: "x", kind: "bogus-kind", taskSummary: "t", level: "horus", model: null, reason: "r" }),
    ].join("\n") + "\n");
    const records = journal.read();
    expect(records.map((r) => r.id)).toEqual(["rj-1"]);
    const text = formatJournalRecord(records[0]!);
    expect(text).toContain("score=unmeasured");
    expect(text).toContain("tribunal: PASS");
  });

  test("read-only HOME: CLI status still answers (dirs degrade by name)", () => {
    const home = tmp("ra-w2-rohome-");
    const cwd = tmp("ra-w2-cwd-");
    // ~/.ra as a regular file: mkdir under it fails with ENOTDIR.
    writeFileSync(join(home, ".ra"), "not a dir");
    const r = runCli(home, cwd, "status");
    expect(r.out).not.toMatch(STACK_RE);
    expect(r.out).toContain("FeverBug status");
    expect(existsSync(join(home, ".ra"))).toBe(true);
  });
});
