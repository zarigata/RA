// Store writer byte-cap symmetry, residual sweep (2026-12-26 loop
// 2316Z): loaders bound UTF-8 bytes but these writers checked
// body.length (UTF-16 units) against the byte cap, so multibyte
// content wrote files their own loaders refuse (gate state /
// proposal / checkpoint bricked; session index unloadable so every
// listing full-scans and rewrites it; tree event over its byte cap).
// Writers now measure bytes: pretty when bytes fit, compact when
// only that fits, else refuse leaving the prior file untouched.
// Temp files / fake fetch only; no paid lanes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  GATE_STATE_MAX_BYTES, PROPOSAL_MAX_BYTES, loadGateState, loadProposal,
  saveGateState, saveProposal, type Proposal,
} from "../src/harness/iterate.ts";
import {
  CHECKPOINT_MAX_BYTES, parseCheckpoint, readCheckpoint, writeCheckpoint,
  type LongHorizonCheckpoint,
} from "../src/long-horizon.ts";
import {
  SESSION_INDEX_FILE, SESSION_INDEX_MAX_BYTES, clearSessionSummaryCache,
  listSessionSummaries,
} from "../src/server/session.ts";
import { TREE_EVENT_MAX_BYTES, postTreeEvent } from "../src/tree-event.ts";

const cjk = (n: number) => "漢".repeat(n); // 1 UTF-16 unit, 3 UTF-8 bytes
let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ra-bytecap-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("writers honour the byte cap their loaders enforce", () => {
  test("gate state: multibyte reasons refuse by name, prior file untouched", () => {
    const path = join(dir, "gate.json");
    saveGateState({ version: 1, profiles: {} }, path);
    const before = readFileSync(path);
    const profiles: Record<string, never> = {};
    // ~1.6M chars (fits char check) but ~4.8MB bytes (over byte cap).
    for (let i = 0; i < 8; i++) {
      (profiles as Record<string, unknown>)[`p${i}`] = { verdict: "x", reason: cjk(200_000) };
    }
    expect(() => saveGateState({ version: 1, profiles } as never, path)).toThrow(/byte cap/);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(loadGateState(path).profiles).toEqual({});
    expect(statSync(path).size).toBeLessThanOrEqual(GATE_STATE_MAX_BYTES);
  });

  test("gate state: compact fallback keeps entries pretty would shed", () => {
    const path = join(dir, "gate.json");
    const profiles: Record<string, unknown> = {};
    for (let i = 0; i < 4000; i++) profiles[`p${i}`] = { verdict: "tuned", reason: "ok" };
    saveGateState({ version: 1, profiles } as never, path);
    expect(statSync(path).size).toBeLessThanOrEqual(GATE_STATE_MAX_BYTES);
    expect(Object.keys(loadGateState(path).profiles).length).toBe(4000);
  });

  test("proposal: multibyte notes refuse by name, prior file untouched", () => {
    const base = {
      id: "prop-x", profileId: "x", createdAt: "2026-12-26T00:00:00Z",
      status: "proposed", sourceRunId: "r", suite: "tb", scaffoldVersion: "1",
      live: false, model: "m", failureCounts: {}, totalFailures: 0,
      edits: [], notes: ["ok"], candidate: {}, baseProfileHash: "h",
      benchCommand: "b", gateCommand: "g",
    } as unknown as Proposal;
    saveProposal(base, dir);
    const path = join(dir, "prop-x.json");
    const before = readFileSync(path);
    const big = { ...base, notes: [cjk(1_600_000)] } as Proposal;
    expect(() => saveProposal(big, dir)).toThrow(/byte cap/);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(loadProposal("prop-x", dir).notes).toEqual(["ok"]);
    expect(statSync(path).size).toBeLessThanOrEqual(PROPOSAL_MAX_BYTES);
  });

  test("checkpoint: pipeline multibyte content never writes unloadable file", () => {
    const path = join(dir, "cp.json");
    const small = {
      version: 1, kind: "agent", role: "r", objective: "o", handoff: "h",
      caps: {}, totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 },
      continuations: 0, status: "resumable", updatedAt: "2026-12-26T00:00:00Z",
    } as unknown as LongHorizonCheckpoint;
    writeCheckpoint(path, small);
    const before = readFileSync(path);
    // 64 stages x 20k CJK: valid per-field, ~1.28M chars, ~3.84MB
    // content bytes + task 200k CJK -> over the 4 MiB byte cap.
    const big = {
      version: 1, kind: "pipeline", task: cjk(200_000),
      stages: Array.from({ length: 64 }, (_, i) => `s${i}`),
      completed: Array.from({ length: 64 }, (_, i) => ({
        stage: `s${i}`, model: "m", content: cjk(20_000),
        tokensIn: 0, tokensOut: 0, costUsd: 0,
      })),
      caps: {}, totals: { tokensIn: 0, tokensOut: 0, costUsd: 0, elapsedMs: 0 },
      status: "running", updatedAt: "2026-12-26T00:00:00Z",
    } as unknown as LongHorizonCheckpoint;
    expect(() => writeCheckpoint(path, big)).toThrow(/cap/);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(readCheckpoint(path).kind).toBe("agent");
    expect(statSync(path).size).toBeLessThanOrEqual(CHECKPOINT_MAX_BYTES);
  });

  test("parseCheckpoint measures bytes, not chars", () => {
    const text = JSON.stringify({ version: 1, kind: "agent", objective: cjk(1_500_000) });
    expect(text.length).toBeLessThan(CHECKPOINT_MAX_BYTES);
    expect(() => parseCheckpoint(text)).toThrow(/bytes exceeds/);
  });

  test("tree event: multibyte body over byte cap never sent", async () => {
    let sent = false;
    const fetchImpl = async () => { sent = true; return new Response("{}", { status: 200 }); };
    const ev = { id: "n1", note: cjk(30_000) }; // 30k chars, 90k bytes > 64KiB
    expect(await postTreeEvent(8080, ev, { fetchImpl })).toBe(false);
    expect(sent).toBe(false);
    const okEv = { id: "n1", note: cjk(20_000) }; // 60k bytes, under cap
    expect(await postTreeEvent(8080, okEv, { fetchImpl })).toBe(true);
    expect(sent).toBe(true);
    expect(TREE_EVENT_MAX_BYTES).toBe(65_536);
  });

  test("session index: multibyte cwds never write an unloadable index", () => {
    const cwd = `/${cjk(4000)}`;
    for (let i = 0; i < 3000; i++) {
      writeFileSync(join(dir, `s${i}.json`), JSON.stringify({
        id: `s${i}`, cwd, messages: [{ role: "user", content: "hi", ts: 1 }],
        simpleMode: false, created: 1000, updated: 2000,
      }));
    }
    clearSessionSummaryCache();
    expect(listSessionSummaries(dir).length).toBe(3000);
    const indexPath = join(dir, SESSION_INDEX_FILE);
    if (existsSync(indexPath)) {
      expect(statSync(indexPath).size).toBeLessThanOrEqual(SESSION_INDEX_MAX_BYTES);
    }
  });
});
