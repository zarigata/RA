// tests/experience-steer-lane-read-bounds.test.ts — W1-m residual
// (2026-12-20): experience-store / steer / usage-lanes whole-file
// reads + provider-health fifo safety. Verdict real: the append-only
// experience store was read whole on retrieval paths, the steer
// mailbox whole between agent turns, and the lane ledger whole on
// the routing path (oversize fell into corrupt-rename + fresh,
// destroying accounting); provider-health was tail-capped but a
// fifo at its path blocked. Now stat-first caps (PROVISIONAL),
// truncation/refusal named, oversize files never overwritten,
// normal sizes unchanged.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync,
  openSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ExperienceStore, EXPERIENCE_READ_CAP_BYTES } from "../src/experience-store.ts";
import { drainSteer, sendSteer, STEER_READ_CAP_BYTES } from "../src/steer.ts";
import { LaneLedger, LANE_LEDGER_MAX_BYTES } from "../src/usage-lanes.ts";
import { readProviderHealthRecords, PROVIDER_HEALTH_READ_CAP_BYTES } from "../src/provider-health.ts";

function dir(): string { return mkdtempSync(join(tmpdir(), "ra-store-bounds-")); }
function sparse(path: string, bytes: number): void {
  const fd = openSync(path, "w"); truncateSync(path, bytes); closeSync(fd);
}
function mkfifo(path: string): boolean {
  if (process.platform === "win32") return false;
  return spawnSync("mkfifo", [path]).status === 0;
}
const recordLine = (id: string) => JSON.stringify({
  type: "record",
  record: {
    id, version: 1, memoryClass: "verified-solution", problemCategory: "x",
    description: "d", technology: [], rootCause: "r", failedStrategies: [],
    successfulStrategy: "s", verifiedSolution: "v", testProcedure: "t",
    constraints: [], modelUsed: "m", timestamp: "2026-12-20T00:00:00Z",
    evidenceRefs: [], confidence: 0.9, projectScope: "", reusability: "global",
    provenance: { source: "test", taskSummary: "t", model: "m" },
    reinforcements: 0, contradictions: [], status: "active",
  },
}) + "\n";

describe("experience/steer/lane read bounds (W1-m residual)", () => {
  test("caps exported (PROVISIONAL values)", () => {
    expect(EXPERIENCE_READ_CAP_BYTES).toBe(32 * 1024 * 1024); // 50k-record scale pin (~21 MB) must fit
    expect(STEER_READ_CAP_BYTES).toBe(1024 * 1024);
    expect(LANE_LEDGER_MAX_BYTES).toBe(1024 * 1024);
    expect(PROVIDER_HEALTH_READ_CAP_BYTES).toBe(1024 * 1024);
  });

  test("experience: oversize loads newest tail, truncated named, file untouched; fifo empty", () => {
    const d = dir();
    try {
      const p = join(d, "experience.jsonl");
      sparse(p, EXPERIENCE_READ_CAP_BYTES + 4096);
      appendFileSync(p, "\n" + recordLine("exp-tail"));
      const before = statSync(p).size;
      const store = new ExperienceStore(p);
      const recs = store.load();
      expect(store.loadTruncated).toBe(true);
      expect(recs.map((r) => r.id)).toEqual(["exp-tail"]);
      expect(statSync(p).size).toBe(before);
      const p2 = join(d, "small.jsonl");
      writeFileSync(p2, recordLine("exp-small"));
      const s2 = new ExperienceStore(p2);
      expect(s2.load().map((r) => r.id)).toEqual(["exp-small"]);
      expect(s2.loadTruncated).toBe(false);
      const fifo = join(d, "fifo.jsonl");
      if (mkfifo(fifo)) expect(new ExperienceStore(fifo).load()).toEqual([]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("steer: oversize drains newest tail only; fifo drains empty; normal unchanged", () => {
    const key = `bounds-${Date.now()}`;
    const p = join(homedir(), ".ra", "steer", `${key}.jsonl`);
    mkdirSync(join(homedir(), ".ra", "steer"), { recursive: true });
    sparse(p, STEER_READ_CAP_BYTES + 4096);
    appendFileSync(p, "\n" + JSON.stringify({ text: "newest note", from: "user", ts: 1 }) + "\n");
    expect(drainSteer(key)).toEqual(["newest note"]);
    expect(drainSteer(key)).toEqual([]);
    sendSteer(key, "normal note");
    expect(drainSteer(key)).toEqual(["normal note"]);
    const fkey = `bounds-fifo-${Date.now()}`;
    const fp = join(homedir(), ".ra", "steer", `${fkey}.jsonl`);
    if (mkfifo(fp)) { expect(drainSteer(fkey)).toEqual([]); rmSync(fp, { force: true }); }
  });

  test("usage-lanes: oversize ledger preserved (no rename, no overwrite); normal round-trips", () => {
    const d = dir();
    try {
      const p = join(d, "usage-lanes.json");
      sparse(p, LANE_LEDGER_MAX_BYTES + 4096);
      const ledger = new LaneLedger(p);
      ledger.record("some-model", { tokensIn: 10, tokensOut: 5, estimated: false });
      expect(statSync(p).size).toBe(LANE_LEDGER_MAX_BYTES + 4096);
      expect(readdirSync(d).filter((f) => f.includes(".corrupt-"))).toEqual([]);
      const p2 = join(d, "small.json");
      const l2 = new LaneLedger(p2);
      l2.record("some-model", { tokensIn: 10, tokensOut: 5, estimated: false });
      expect(existsSync(p2)).toBe(true);
      expect(new LaneLedger(p2).states()).toBeTruthy();
      const fifo = join(d, "fifo.json");
      if (mkfifo(fifo)) expect(new LaneLedger(fifo).states()).toBeTruthy();
    } finally { rmSync(d, { recursive: true, force: true }); }
  });

  test("provider-health: fifo empty (no block); oversize tail latest wins", () => {
    const d = dir();
    try {
      const fifo = join(d, "fifo.jsonl");
      if (mkfifo(fifo)) expect(readProviderHealthRecords(fifo)).toEqual([]);
      const p = join(d, "health.jsonl");
      sparse(p, PROVIDER_HEALTH_READ_CAP_BYTES + 4096);
      appendFileSync(p, "\n" + JSON.stringify({ provider: "p1", at: "2026-12-20T00:00:00Z", ok: true, source: "manual" }) + "\n");
      expect(readProviderHealthRecords(p).map((r) => r.provider)).toEqual(["p1"]);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});
